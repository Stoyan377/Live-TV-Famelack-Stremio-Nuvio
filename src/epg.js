/**
 * EPG service: Open-EPG country guides matched to Famelack channels.
 *
 * Guides are large XMLTV files (Bulgaria ~8 MB raw, the United States
 * ~330 MB), so they are loaded on demand for the countries a request needs,
 * parsed as a stream, reduced to the programmes of channels Famelack lists,
 * and cached in memory and on disk (gzip-compressed JSON, keyed by Famelack
 * channel id). HTTP revalidation uses ETag / Last-Modified; a stale copy is
 * served when Open-EPG cannot be reached, and failed downloads are not
 * retried before EPG_RETRY_MS has passed.
 *
 * Guide requests wait at most `waitMs` for downloads; parsing continues in
 * the background so the next request finds the guide ready.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createGunzip, gunzip, gzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { cleanName } from './text.js';
import { EPG_SOURCE_URL, epgGuideForCode } from './epg-guides.js';
import { createGuideMatcher, parseXmltvStream } from './xmltv.js';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const DEFAULT_EPG_BASE_URL = 'https://www.open-epg.com/';
export const EPG_CACHE_VERSION = 1;
const USER_AGENT = 'FamelackTVAddon/1.0';
const CACHE_FILE_PATTERN = /^[a-z0-9_-]+$/i;
const KEEP_PAST_MS = DAY_MS; // drop programmes that ended more than a day ago
const MAX_VIDEOS_PER_REQUEST = 400;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** UTC midnight (ms) of the day containing `ms`. */
export function utcDayStart(ms = Date.now()) {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/**
 * Parse a Stremio/Nuvio guide date ("YYYY-MM-DD") to UTC midnight in ms.
 * Returns null for missing, malformed or impossible dates (e.g. 2026-02-30).
 */
export function parseGuideDate(value) {
  const raw = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return ms;
}

/** ISO time for a programme start, used as the stable part of a video id. */
function isoTimestamp(ms) {
  return new Date(ms).toISOString();
}

function programmeVideo(channel, tuple) {
  const [start, end, title, desc, genres, thumbnail] = tuple;
  const startIso = isoTimestamp(start);
  const video = {
    id: `${channel.id}:epg:${startIso}`,
    title: (typeof title === 'string' && title) || channel.name,
    released: startIso,
    startTime: startIso,
    endTime: isoTimestamp(end)
  };
  if (typeof desc === 'string' && desc) video.overview = desc;
  const genreLabels = Array.isArray(genres) ? genres.filter((item) => typeof item === 'string' && item) : [];
  if (genreLabels.length > 0) video.genres = genreLabels;
  if (typeof thumbnail === 'string' && thumbnail) video.thumbnail = thumbnail;
  return video;
}

/** Turn a web ReadableStream into Node Buffers, gunzipping when the body is gzip. */
async function openGuideStream(response) {
  if (!response.body) throw new Error('empty response body');
  const reader = response.body.getReader();
  const chunks = {
    async *[Symbol.asyncIterator]() {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          if (value !== undefined) yield value;
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // already released
        }
      }
    }
  };
  const iterator = chunks[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) throw new Error('empty response body');
  const head = Buffer.isBuffer(first.value) ? first.value : Buffer.from(first.value);
  const body = Readable.from((async function* () {
    yield head;
    for (;;) {
      const next = await iterator.next();
      if (next.done) return;
      yield next.value;
    }
  })());
  if (!(head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b)) return body;
  const gunzip = createGunzip();
  body.on('error', (error) => gunzip.destroy(error));
  gunzip.on('close', () => body.destroy());
  return body.pipe(gunzip);
}

export class EpgService {
  constructor({
    baseUrl = DEFAULT_EPG_BASE_URL,
    cacheDir = null,
    ttlMs = 12 * HOUR_MS,
    timeoutMs = 120_000,
    waitMs = 20_000,
    retryMs = 5 * 60_000,
    maxConcurrent = 3,
    fetchImpl = globalThis.fetch,
    logger = null,
    now = () => Date.now()
  } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('EpgService needs a fetch implementation');
    const normalizedBase = String(baseUrl || DEFAULT_EPG_BASE_URL);
    this.baseUrl = normalizedBase.endsWith('/') ? normalizedBase : `${normalizedBase}/`;
    this.cacheDir = cacheDir || null;
    this.ttlMs = ttlMs;
    this.timeoutMs = timeoutMs;
    this.waitMs = waitMs;
    this.retryMs = retryMs;
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.now = now;

    this.entries = new Map();
    this.active = 0;
    this.waiters = [];
    this.pendingWrites = new Set();
    this.diskWriteDisabled = false;
  }

  urlFor(file) {
    return new URL(`files/${encodeURIComponent(file)}.xml.gz`, this.baseUrl).toString();
  }

  #state(file) {
    let state = this.entries.get(file);
    if (!state) {
      state = {
        file,
        status: 'idle', // idle | loading | ready | stale | error
        channels: null,
        fetches: 0,
        fetchedAt: 0,
        expiresAt: 0,
        retryAt: 0,
        etag: '',
        lastModified: '',
        programmeCount: 0,
        channelCount: 0,
        error: null,
        pending: null,
        diskChecked: false
      };
      this.entries.set(file, state);
    }
    return state;
  }

  #guideState(countryCode) {
    const guide = epgGuideForCode(countryCode);
    if (!guide) return null;
    const state = this.entries.get(guide.file);
    if (!state || !state.channels) return null;
    return state;
  }

  async #acquire() {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }
    await new Promise((resolve) => this.waiters.push(resolve));
  }

  #release() {
    const next = this.waiters.shift();
    if (next) next();
    else this.active -= 1;
  }

  /**
   * Start (or reuse) loading guides for the given Famelack country codes and
   * return the pending promises. Never throws; failed loads are recorded on
   * the entry state and retried after retryMs.
   */
  startCountries(codes, snapshot) {
    const promises = [];
    const seen = new Set();
    const now = this.now();
    for (const rawCode of codes || []) {
      const code = String(rawCode ?? '').trim().toUpperCase();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      const guide = epgGuideForCode(code);
      if (!guide) continue;
      const state = this.#state(guide.file);
      // Fresh enough, or a stale/error copy is still inside its retry window.
      if (state.channels && now < state.expiresAt) continue;
      if (!state.channels && state.status === 'error' && now < state.retryAt) continue;
      if (state.pending) {
        promises.push(state.pending);
        continue;
      }
      const channels = snapshot?.byCountry?.get(code) || [];
      if (channels.length === 0) continue; // nothing Famelack lists for this country
      const promise = this.#load(guide, channels, state)
        .catch((error) => {
          this.logger?.warn?.(`[epg] ${guide.file}: ${error.message}`);
        })
        .finally(() => {
          if (state.pending === promise) state.pending = null;
        });
      state.pending = promise;
      promises.push(promise);
    }
    return promises;
  }

  /**
   * Make sure guides for `codes` are loaded, waiting at most `waitMs` for the
   * downloads that are still running. Whatever finishes later stays in the
   * cache for the next request.
   */
  async ensureCountries(codes, snapshot, { waitMs = this.waitMs } = {}) {
    const promises = this.startCountries(codes, snapshot);
    if (promises.length === 0) return;
    if (!Number.isFinite(waitMs)) {
      await Promise.allSettled(promises);
      return;
    }
    let timer = null;
    try {
      await Promise.race([
        Promise.allSettled(promises),
        new Promise((resolve) => {
          timer = setTimeout(resolve, Math.max(0, waitMs));
          if (typeof timer.unref === 'function') timer.unref();
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #load(guide, channels, state) {
    const started = this.now();
    state.status = 'loading';
    await this.#loadDisk(guide, state);

    if (state.channels && state.fetchedAt + this.ttlMs > this.now()) {
      state.status = 'ready';
      state.expiresAt = state.fetchedAt + this.ttlMs;
      return;
    }

    const conditional = state.channels
      ? { etag: state.etag, lastModified: state.lastModified }
      : null;

    await this.#acquire();
    let result;
    try {
      result = await this.#download(guide, channels, conditional);
    } catch (error) {
      const now = this.now();
      const retryAt = now + this.retryMs;
      state.error = error.message;
      state.retryAt = retryAt;
      if (state.channels) {
        // Keep serving the stale guide and try again after the retry delay.
        state.status = 'stale';
        state.expiresAt = retryAt;
        this.logger?.warn?.(`[epg] ${guide.file}: refresh failed (${error.message}); serving cached guide`);
      } else {
        state.status = 'error';
        state.expiresAt = 0;
        this.logger?.warn?.(`[epg] ${guide.file}: download failed (${error.message})`);
      }
      return;
    } finally {
      this.#release();
    }

    const now = this.now();
    if (result.notModified) {
      if (!state.channels) {
        state.status = 'error';
        state.error = 'server answered 304 Not Modified without a cached guide';
        state.retryAt = now + this.retryMs;
        return;
      }
      state.fetches += 1;
      state.fetchedAt = now;
      state.expiresAt = now + this.ttlMs;
      state.etag = result.etag || state.etag;
      state.lastModified = result.lastModified || state.lastModified;
      this.logger?.debug?.(`[epg] ${guide.file}: not modified, cached guide is current`);
    } else {
      state.fetches += 1;
      state.channels = result.channels;
      state.channelCount = result.channelCount;
      state.programmeCount = result.programmeCount;
      state.fetchedAt = now;
      state.expiresAt = now + this.ttlMs;
      state.etag = result.etag;
      state.lastModified = result.lastModified;
      this.logger?.debug?.(`[epg] ${guide.file}: ${result.channelCount} guide channels, ${result.programmeCount} programmes for ${result.matchedChannels} Famelack channels (${Date.now() - started}ms)`);
    }
    state.status = 'ready';
    state.error = null;
    state.retryAt = 0;
    this.#writeDisk(guide.file, state);
  }

  async #download(guide, channels, conditional) {
    const url = this.urlFor(guide.file);
    const headers = {
      accept: 'application/gzip, application/x-gzip, application/xml, text/xml, */*',
      'user-agent': USER_AGENT
    };
    if (conditional?.etag) headers['if-none-match'] = conditional.etag;
    if (conditional?.lastModified) headers['if-modified-since'] = conditional.lastModified;

    const response = await this.fetchImpl(url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (response.status === 304) {
      return {
        notModified: true,
        etag: response.headers.get('etag') || conditional?.etag || '',
        lastModified: response.headers.get('last-modified') || conditional?.lastModified || ''
      };
    }
    if (!response.ok) {
      // Drain the body so the connection can be reused.
      await response.arrayBuffer().catch(() => {});
      throw new Error(`HTTP ${response.status} from ${url}`);
    }
    const parsed = await this.#parseGuide(response, channels);
    return {
      notModified: false,
      channels: parsed.channels,
      channelCount: parsed.channelCount,
      matchedChannels: parsed.matchedChannels,
      programmeCount: parsed.programmeCount,
      etag: response.headers.get('etag') || '',
      lastModified: response.headers.get('last-modified') || ''
    };
  }

  async #parseGuide(response, channels) {
    const stream = await openGuideStream(response);
    const matcher = createGuideMatcher(channels);
    const programmes = new Map(); // nanoId -> tuple[]
    const cutoff = this.now() - KEEP_PAST_MS;
    let boundOnce = false;

    try {
      const counts = await parseXmltvStream(stream, {
        onChannel(channel) {
          matcher.addGuideChannel(channel);
        },
        onProgramme(programme) {
          if (!programme.channel) return;
          if (!boundOnce) {
            matcher.bind();
            boundOnce = true;
          }
          const nanoIds = matcher.binding.get(programme.channel);
          if (!nanoIds || nanoIds.length === 0) return;
          const { start, stop } = programme;
          if (!Number.isFinite(start) || !Number.isFinite(stop) || stop <= start) return;
          if (stop < cutoff) return;
          const title = cleanName(programme.title, 200);
          const description = cleanName(programme.description, 1200);
          const categories = [];
          for (const category of programme.categories) {
            const label = cleanName(category, 60);
            if (label && !categories.includes(label) && categories.length < 4) categories.push(label);
          }
          const icon = /^https?:\/\//i.test(programme.icon) ? programme.icon : (matcher.iconFor(programme.channel) || '');
          const tuple = [start, stop, title, description, categories.length > 0 ? categories : null, icon || ''];
          for (const nanoId of nanoIds) {
            let list = programmes.get(nanoId);
            if (!list) {
              list = [];
              programmes.set(nanoId, list);
            }
            list.push(tuple);
          }
        }
      });

      const result = {};
      let programmeCount = 0;
      for (const [nanoId, list] of programmes) {
        list.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
        const unique = [];
        for (const item of list) {
          // Two guide entries starting at the same minute: keep the longer one.
          const previous = unique[unique.length - 1];
          if (previous && previous[0] === item[0]) continue;
          unique.push(item);
        }
        if (unique.length > 0) {
          result[nanoId] = unique;
          programmeCount += unique.length;
        }
      }
      return {
        channels: result,
        channelCount: counts.channelCount,
        matchedChannels: Object.keys(result).length,
        programmeCount
      };
    } finally {
      stream.destroy?.();
    }
  }

  async #loadDisk(guide, state) {
    if (state.diskChecked) return;
    state.diskChecked = true;
    if (!this.cacheDir) return;
    const record = await this.#readDisk(guide.file);
    if (!record) return;
    state.channels = record.channels;
    state.fetchedAt = record.fetchedAt;
    state.expiresAt = record.fetchedAt + this.ttlMs;
    state.etag = record.etag || '';
    state.lastModified = record.lastModified || '';
    state.channelCount = record.channelCount || 0;
    state.programmeCount = record.programmeCount || 0;
    state.status = 'ready';
    this.logger?.debug?.(`[epg] ${guide.file}: loaded ${Object.keys(record.channels).length} channels from disk cache`);
  }

  diskPath(file) {
    return path.join(this.cacheDir, `${file}.json.gz`);
  }

  async #readDisk(file) {
    if (!CACHE_FILE_PATTERN.test(file)) return null;
    let raw;
    try {
      raw = await fs.readFile(this.diskPath(file));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.logger?.debug?.(`[epg] ${file}: ignoring unreadable disk cache (${error.code || error.message})`);
      }
      return null;
    }
    try {
      const text = (await gunzipAsync(raw)).toString('utf8');
      const parsed = JSON.parse(text);
      if (!isPlainObject(parsed) || !Number.isFinite(parsed.fetchedAt) || !isPlainObject(parsed.channels)) return null;
      const channels = {};
      for (const [nanoId, list] of Object.entries(parsed.channels)) {
        if (!Array.isArray(list) || list.length === 0) continue;
        const tuples = [];
        for (const item of list) {
          if (!Array.isArray(item) || !Number.isFinite(item[0]) || !Number.isFinite(item[1]) || item[1] <= item[0]) continue;
          tuples.push([
            item[0],
            item[1],
            typeof item[2] === 'string' ? item[2] : '',
            typeof item[3] === 'string' ? item[3] : '',
            Array.isArray(item[4]) ? item[4].filter((value) => typeof value === 'string') : null,
            typeof item[5] === 'string' ? item[5] : ''
          ]);
        }
        if (tuples.length > 0) channels[nanoId] = tuples;
      }
      return {
        fetchedAt: parsed.fetchedAt,
        etag: typeof parsed.etag === 'string' ? parsed.etag : '',
        lastModified: typeof parsed.lastModified === 'string' ? parsed.lastModified : '',
        channelCount: Number.isFinite(parsed.channelCount) ? parsed.channelCount : 0,
        programmeCount: Number.isFinite(parsed.programmeCount) ? parsed.programmeCount : 0,
        channels
      };
    } catch (error) {
      this.logger?.debug?.(`[epg] ${file}: ignoring corrupt disk cache (${error.message})`);
      return null;
    }
  }

  #writeDisk(file, state) {
    if (!this.cacheDir || this.diskWriteDisabled || !state.channels) return;
    const record = {
      version: EPG_CACHE_VERSION,
      file,
      fetchedAt: state.fetchedAt,
      etag: state.etag || '',
      lastModified: state.lastModified || '',
      channelCount: state.channelCount || 0,
      programmeCount: state.programmeCount || 0,
      channels: state.channels
    };
    const target = this.diskPath(file);
    const temp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const write = (async () => {
      const compressed = await gzipAsync(Buffer.from(JSON.stringify(record), 'utf8'), { level: 6 });
      await fs.mkdir(this.cacheDir, { recursive: true });
      await fs.writeFile(temp, compressed);
      await fs.rename(temp, target);
    })().catch((error) => {
      fs.rm(temp, { force: true }).catch(() => {});
      if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'ENOTDIR', 'EEXIST', 'ENAMETOOLONG'].includes(error.code)) {
        this.diskWriteDisabled = true;
        this.logger?.warn?.(`[epg] disk cache disabled (${error.code})`);
      } else {
        this.logger?.debug?.(`[epg] ${file}: disk cache write failed (${error.message})`);
      }
    });
    this.pendingWrites.add(write);
    write.finally(() => this.pendingWrites.delete(write));
  }

  /** Wait for disk cache writes started by finished downloads (used by tests and shutdown). */
  async flush() {
    await Promise.allSettled([...this.pendingWrites]);
  }

  /** Programmes of a channel overlapping [from, to), sorted by start time. */
  videosForChannel(channel, { from, to, limit = MAX_VIDEOS_PER_REQUEST } = {}) {
    const state = this.#guideState(channel?.country);
    if (!state) return [];
    const list = Object.prototype.hasOwnProperty.call(state.channels, channel.nanoId) ? state.channels[channel.nanoId] : null;
    if (!list || list.length === 0) return [];
    const videos = [];
    for (const tuple of list) {
      const start = tuple[0];
      const end = tuple[1];
      if (start >= to) break;
      if (end <= from) continue;
      videos.push(programmeVideo(channel, tuple));
      if (videos.length >= limit) break;
    }
    return videos;
  }

  /** Programmes overlapping the UTC day starting at `dayStartMs` (00:00 UTC). */
  videosForDay(channel, dayStartMs) {
    return this.videosForChannel(channel, { from: dayStartMs, to: dayStartMs + DAY_MS });
  }

  /** "On now / coming up" window for the meta endpoint: 2 h back, 26 h ahead. */
  videosNear(channel, nowMs = this.now()) {
    return this.videosForChannel(channel, { from: nowMs - 2 * HOUR_MS, to: nowMs + 26 * HOUR_MS });
  }

  stats() {
    let guidesLoaded = 0;
    let guidesFailed = 0;
    let guidesLoading = 0;
    let programmes = 0;
    let lastUpdatedAt = 0;
    for (const state of this.entries.values()) {
      if (state.pending) guidesLoading += 1;
      if (state.status === 'error') guidesFailed += 1;
      if (!state.channels) continue;
      guidesLoaded += 1;
      programmes += state.programmeCount || 0;
      if (state.fetchedAt > lastUpdatedAt) lastUpdatedAt = state.fetchedAt;
    }
    return {
      enabled: true,
      source: EPG_SOURCE_URL,
      guidesLoaded,
      guidesLoading,
      guidesFailed,
      programmes,
      lastUpdatedAt: lastUpdatedAt > 0 ? new Date(lastUpdatedAt).toISOString() : null
    };
  }
}
