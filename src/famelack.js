/**
 * Famelack data client.
 *
 * Famelack publishes its TV directory as static JSON files:
 *   categories/all.json            every channel
 *   categories/{category}.json     channels in one category
 *   countries_metadata.json        ISO 3166-1 alpha-2 code -> country info
 *   languages_metadata.json        ISO 639-2 code -> language info
 *
 * JsonCache fetches those files with an in-memory TTL cache, coalesced
 * refreshes, stale-on-error fallback and an optional on-disk cache that
 * survives restarts. FamelackDirectory turns the raw JSON into the normalized
 * channel index the addon serves from.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanName, normalizeSearch } from './text.js';
import { CATEGORY_DEFINITIONS } from './categories.js';

const NANOID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function acceptsAnything() {
  return true;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isChannelArray(value) {
  return Array.isArray(value) && value.length > 0 && isPlainObject(value[0]);
}

function isValid(validate, data) {
  try {
    return validate(data) === true;
  } catch {
    return false;
  }
}

export class JsonCache {
  constructor({
    dataRoot,
    cacheDir = null,
    fetchImpl = globalThis.fetch,
    fetchTimeoutMs = 20_000,
    defaultTtlMs = 30 * 60 * 1000,
    retryMs = 60 * 1000,
    userAgent = 'FamelackTVAddon/1.0',
    logger = null,
    now = () => Date.now(),
    fetchAttempts = 2,
    retryDelayMs = 400
  } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('JsonCache needs a fetch implementation');
    this.dataRoot = String(dataRoot).endsWith('/') ? String(dataRoot) : `${dataRoot}/`;
    this.cacheDir = cacheDir || null;
    this.fetchImpl = fetchImpl;
    this.fetchTimeoutMs = fetchTimeoutMs;
    this.defaultTtlMs = defaultTtlMs;
    this.retryMs = retryMs;
    this.userAgent = userAgent;
    this.logger = logger;
    this.now = now;
    this.fetchAttempts = Math.max(1, fetchAttempts);
    this.retryDelayMs = retryDelayMs;

    this.memory = new Map();
    this.pending = new Map();
    this.diskEntries = new Map();
    this.diskWriteDisabled = false;
  }

  urlFor(name) {
    return new URL(name, this.dataRoot).toString();
  }

  diskPath(name) {
    return path.join(this.cacheDir, name.replace(/[^a-zA-Z0-9.]+/g, '_'));
  }

  /** The in-memory entry for a file, if it has been loaded. */
  peek(name) {
    return this.memory.get(name) ?? null;
  }

  invalidate(name) {
    if (name === undefined) this.memory.clear();
    else this.memory.delete(name);
  }

  /**
   * Resolve the parsed JSON for `name`, refreshing it when its TTL has passed.
   * `validate` returning false marks the payload unusable; when a refresh
   * fails, the last good copy (memory, then disk) is served instead.
   */
  async get(name, { ttlMs = this.defaultTtlMs, validate = acceptsAnything } = {}) {
    const memory = this.memory.get(name);
    if (memory && this.now() < memory.expiresAt) return memory.data;

    const inFlight = this.pending.get(name);
    if (inFlight) return inFlight;

    const promise = this.#load(name, ttlMs, validate).finally(() => {
      if (this.pending.get(name) === promise) this.pending.delete(name);
    });
    this.pending.set(name, promise);
    return promise;
  }

  async #load(name, ttlMs, validate) {
    const started = Date.now();
    const memory = this.memory.get(name) ?? null;
    const disk = await this.#readDisk(name);

    if (!memory && disk && disk.fetchedAt + ttlMs > this.now() && isValid(validate, disk.data)) {
      this.memory.set(name, { data: disk.data, fetchedAt: disk.fetchedAt, expiresAt: disk.fetchedAt + ttlMs });
      this.logger?.debug?.(`[cache] ${name}: loaded from disk cache`);
      return disk.data;
    }

    try {
      const data = await this.#fetchJson(name);
      if (!isValid(validate, data)) {
        const error = new Error('unexpected response shape');
        error.retryable = false;
        throw error;
      }
      const fetchedAt = this.now();
      const entry = { data, fetchedAt, expiresAt: fetchedAt + ttlMs };
      this.memory.set(name, entry);
      this.#writeDisk(name, entry);
      this.logger?.debug?.(`[cache] ${name}: fetched in ${Date.now() - started}ms`);
      return data;
    } catch (error) {
      this.logger?.warn?.(`[cache] ${name}: refresh failed (${error.message})`);
      const stale = memory && isValid(validate, memory.data)
        ? memory
        : (disk && isValid(validate, disk.data) ? disk : null);
      if (stale) {
        // Keep serving the old copy and retry the origin after a short pause.
        this.memory.set(name, { data: stale.data, fetchedAt: stale.fetchedAt, expiresAt: this.now() + this.retryMs });
        this.logger?.warn?.(`[cache] ${name}: serving stale copy from ${new Date(stale.fetchedAt).toISOString()}`);
        return stale.data;
      }
      const wrapped = new Error(`Could not load Famelack data "${name}": ${error.message}`);
      wrapped.code = 'FAMELACK_UNAVAILABLE';
      wrapped.cause = error;
      throw wrapped;
    }
  }

  async #fetchJson(name) {
    const url = this.urlFor(name);
    let lastError;
    for (let attempt = 1; attempt <= this.fetchAttempts; attempt += 1) {
      try {
        const response = await this.fetchImpl(url, {
          headers: { accept: 'application/json', 'user-agent': this.userAgent },
          redirect: 'follow',
          signal: AbortSignal.timeout(this.fetchTimeoutMs)
        });
        if (!response.ok) {
          const error = new Error(`HTTP ${response.status} from ${url}`);
          error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
          throw error;
        }
        const text = await response.text();
        try {
          return JSON.parse(text);
        } catch (parseError) {
          const error = new Error(`invalid JSON from ${url}: ${parseError.message}`);
          error.retryable = false;
          throw error;
        }
      } catch (error) {
        lastError = error;
        const retryable = error.retryable !== false;
        if (!retryable || attempt >= this.fetchAttempts) break;
        await delay(this.retryDelayMs * attempt);
      }
    }
    throw lastError;
  }

  async #readDisk(name) {
    if (!this.cacheDir) return null;
    if (this.diskEntries.has(name)) return this.diskEntries.get(name);
    let entry = null;
    try {
      const text = await fs.readFile(this.diskPath(name), 'utf8');
      const parsed = JSON.parse(text);
      if (isPlainObject(parsed) && Number.isFinite(parsed.fetchedAt) && 'data' in parsed) {
        entry = { data: parsed.data, fetchedAt: parsed.fetchedAt };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.logger?.debug?.(`[cache] ${name}: ignoring unreadable disk cache (${error.code || error.message})`);
      }
    }
    this.diskEntries.set(name, entry);
    return entry;
  }

  #writeDisk(name, entry) {
    if (!this.cacheDir || this.diskWriteDisabled) return;
    const target = this.diskPath(name);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.mkdir(this.cacheDir, { recursive: true })
      .then(() => fs.writeFile(temp, JSON.stringify(entry)))
      .then(() => fs.rename(temp, target))
      .then(() => {
        this.diskEntries.set(name, { data: entry.data, fetchedAt: entry.fetchedAt });
      })
      .catch((error) => {
        fs.rm(temp, { force: true }).catch(() => {});
        if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'ENOTDIR', 'EEXIST', 'ENAMETOOLONG'].includes(error.code)) {
          this.diskWriteDisabled = true;
          this.logger?.warn?.(`[cache] disk cache disabled (${error.code})`);
        } else {
          this.logger?.debug?.(`[cache] ${name}: disk cache write failed (${error.message})`);
        }
      });
  }
}

/** Pull playable HLS URLs out of a Famelack `sources.streams` array. */
export function extractStreamUrls(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const urls = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const raw = item.trim();
    if (!raw) continue;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    const href = parsed.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    urls.push(href);
  }
  return urls;
}

/** Pull 11-character YouTube video IDs out of Famelack `sources.youtube` entries. */
export function extractYouTubeIds(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const ids = [];
  const patterns = [
    /\/embed\/([A-Za-z0-9_-]{11})(?:[?&#/]|$)/,
    /[?&]v=([A-Za-z0-9_-]{11})(?:[&#]|$)/,
    /youtu\.be\/([A-Za-z0-9_-]{11})(?:[?&#/]|$)/,
    /\/(?:live|shorts)\/([A-Za-z0-9_-]{11})(?:[?&#/]|$)/
  ];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const raw = item.trim();
    if (!raw) continue;
    let id = YOUTUBE_ID_PATTERN.test(raw) ? raw : null;
    if (!id) {
      for (const pattern of patterns) {
        const match = pattern.exec(raw);
        if (match) {
          id = match[1];
          break;
        }
      }
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * Convert one raw Famelack channel into the addon's internal shape.
 * Returns null when the raw entry cannot be addressed by id.
 */
export function normalizeChannel(raw, { countryNames = new Map(), languageNames = new Map() } = {}) {
  if (!isPlainObject(raw)) return null;
  const nanoId = typeof raw.nanoid === 'string' ? raw.nanoid.trim() : '';
  if (!NANOID_PATTERN.test(nanoId)) return null;

  const name = cleanName(raw.name) || `Channel ${nanoId}`;
  const country = typeof raw.country === 'string' ? raw.country.trim().toUpperCase() : '';
  const countryName = countryNames.get(country) || country || 'Unknown';
  const sources = isPlainObject(raw.sources) ? raw.sources : {};
  const streams = extractStreamUrls(sources.streams);
  const youtubeIds = extractYouTubeIds(sources.youtube);

  const languageCodes = [];
  const languages = [];
  if (Array.isArray(raw.languages)) {
    for (const item of raw.languages) {
      const code = typeof item === 'string' ? item.trim().toLowerCase() : '';
      if (!/^[a-z]{2,3}$/.test(code) || languageCodes.includes(code)) continue;
      languageCodes.push(code);
      languages.push(languageNames.get(code) || code.toUpperCase());
    }
  }

  return {
    id: `famelack:${nanoId}`,
    nanoId,
    name,
    searchName: normalizeSearch(name),
    country,
    countryName,
    languageCodes,
    languages,
    geoBlocked: raw.isGeoBlocked === true,
    streams,
    youtubeIds
  };
}

function buildSnapshot({ all, countries, languages }) {
  const countryNames = new Map();
  if (isPlainObject(countries)) {
    for (const [code, info] of Object.entries(countries)) {
      const name = isPlainObject(info) && typeof info.country === 'string' ? cleanName(info.country) : '';
      if (!name) continue;
      countryNames.set(code.trim().toUpperCase(), name);
    }
  }

  const languageNames = new Map();
  if (isPlainObject(languages)) {
    for (const [code, info] of Object.entries(languages)) {
      const name = isPlainObject(info) && typeof info.name === 'string' ? cleanName(info.name) : '';
      if (name) languageNames.set(code.trim().toLowerCase(), name);
    }
  }

  const channels = [];
  const byNano = new Map();
  const byCountry = new Map();
  let hlsChannels = 0;
  let youtubeOnlyChannels = 0;
  let geoBlockedChannels = 0;
  let hlsStreams = 0;

  for (const raw of all) {
    const channel = normalizeChannel(raw, { countryNames, languageNames });
    if (!channel || byNano.has(channel.nanoId)) continue;
    channels.push(channel);
    byNano.set(channel.nanoId, channel);
    if (channel.country) {
      let list = byCountry.get(channel.country);
      if (!list) {
        list = [];
        byCountry.set(channel.country, list);
      }
      list.push(channel);
    }
    if (channel.streams.length > 0) {
      hlsChannels += 1;
      hlsStreams += channel.streams.length;
    } else if (channel.youtubeIds.length > 0) {
      youtubeOnlyChannels += 1;
    }
    if (channel.geoBlocked) geoBlockedChannels += 1;
  }

  // Countries ordered by channel count (most first) then name, for lookups and stats.
  const countryList = [...byCountry.entries()]
    .map(([code, list]) => ({ code, name: list[0].countryName, count: list.length }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'en'));

  return {
    channels,
    byNano,
    byCountry,
    countryNames,
    languageNames,
    countryList,
    stats: {
      channels: channels.length,
      hlsChannels,
      hlsStreams,
      youtubeOnlyChannels,
      geoBlockedChannels,
      countries: byCountry.size,
      categories: CATEGORY_DEFINITIONS.length
    }
  };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export class FamelackDirectory {
  constructor({ cache, cacheTtlMs = cache.defaultTtlMs, metadataTtlMs = 12 * 60 * 60 * 1000, logger = null }) {
    if (!cache) throw new TypeError('FamelackDirectory needs a JsonCache');
    this.cache = cache;
    this.cacheTtlMs = cacheTtlMs;
    this.metadataTtlMs = metadataTtlMs;
    this.logger = logger;

    this.snapshot = null;
    this.snapshotPromise = null;
    this.categoryCache = new Map();
    this.genreLabels = null;
    this.genreLabelsPromise = null;
  }

  /** The normalized directory index. Rebuilt whenever the underlying data refreshes. */
  async getSnapshot() {
    const [all, countries, languages] = await Promise.all([
      this.cache.get('categories/all.json', { ttlMs: this.cacheTtlMs, validate: isChannelArray }),
      this.cache.get('countries_metadata.json', { ttlMs: this.metadataTtlMs, validate: isPlainObject }),
      this.cache.get('languages_metadata.json', { ttlMs: this.metadataTtlMs, validate: isPlainObject })
    ]);
    const stamp = [
      this.cache.peek('categories/all.json')?.fetchedAt ?? 0,
      this.cache.peek('countries_metadata.json')?.fetchedAt ?? 0,
      this.cache.peek('languages_metadata.json')?.fetchedAt ?? 0
    ].join(':');
    if (this.snapshot && this.snapshot.stamp === stamp) return this.snapshot;
    if (this.snapshotPromise) {
      const pending = await this.snapshotPromise;
      if (pending.stamp === stamp) return pending;
    }

    const promise = Promise.resolve().then(() => {
      const started = Date.now();
      const built = buildSnapshot({ all, countries, languages });
      built.stamp = stamp;
      this.snapshot = built;
      this.logger?.debug?.(`[famelack] index built: ${built.stats.channels} channels in ${Date.now() - started}ms`);
      return built;
    });
    this.snapshotPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.snapshotPromise === promise) this.snapshotPromise = null;
    }
  }

  /**
   * Channels in one Famelack category, in the order of the category file.
   * Throws when the category file cannot be loaded (no stale copy either).
   */
  async getCategory(categoryId, snapshot = null) {
    const snap = snapshot ?? await this.getSnapshot();
    const name = `categories/${categoryId}.json`;
    const raw = await this.cache.get(name, { ttlMs: this.cacheTtlMs, validate: isChannelArray });
    const fetchedAt = this.cache.peek(name)?.fetchedAt ?? 0;
    const cached = this.categoryCache.get(categoryId);
    if (cached && cached.fetchedAt === fetchedAt && cached.stamp === snap.stamp) return cached.members;

    const members = [];
    const seen = new Set();
    for (const item of raw) {
      const nanoId = isPlainObject(item) && typeof item.nanoid === 'string' ? item.nanoid : '';
      if (!nanoId || seen.has(nanoId)) continue;
      const channel = snap.byNano.get(nanoId);
      if (!channel) continue;
      seen.add(nanoId);
      members.push(channel);
    }
    this.categoryCache.set(categoryId, { members, fetchedAt, stamp: snap.stamp });
    return members;
  }

  /**
   * Map of nanoId -> category labels (in manifest order, primary first) for
   * every channel that appears in at least one category file. Category files
   * that fail to load are skipped rather than failing the whole map.
   */
  async getGenreLabels(snapshot = null) {
    const snap = snapshot ?? await this.getSnapshot();
    if (this.genreLabels && this.genreLabels.stamp === snap.stamp) return this.genreLabels.map;
    if (this.genreLabelsPromise) return this.genreLabelsPromise;

    const promise = (async () => {
      const loaded = await mapLimit(CATEGORY_DEFINITIONS, 6, async (definition) => {
        try {
          return { definition, members: await this.getCategory(definition.id, snap) };
        } catch (error) {
          this.logger?.warn?.(`[famelack] category "${definition.id}" unavailable: ${error.message}`);
          return null;
        }
      });
      const map = new Map();
      for (const entry of loaded) {
        if (!entry) continue;
        for (const channel of entry.members) {
          const labels = map.get(channel.nanoId);
          if (!labels) map.set(channel.nanoId, [entry.definition.label]);
          else if (labels.length < 4) labels.push(entry.definition.label);
        }
      }
      this.genreLabels = { stamp: snap.stamp, map };
      return map;
    })();
    this.genreLabelsPromise = promise;
    try {
      await promise;
    } finally {
      if (this.genreLabelsPromise === promise) this.genreLabelsPromise = null;
    }
    // The directory may have refreshed while the category files were loading;
    // if so, build the map again for the snapshot the caller asked about.
    if (this.genreLabels && this.genreLabels.stamp === snap.stamp) return this.genreLabels.map;
    return this.getGenreLabels(snap);
  }
}
