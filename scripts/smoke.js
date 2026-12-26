#!/usr/bin/env node
/**
 * End-to-end smoke test against the real Famelack directory.
 *
 *   npm run smoke
 *     Starts the addon in-process on a random loopback port and checks every
 *     major route, the generated poster, the Bulgarian TV guide catalog when
 *     EPG is enabled, and (when an upstream responds) an HLS master > variant
 *     > segment chain through the relay.
 *
 *   SMOKE_URL=https://my-addon.example.com npm run smoke
 *     Runs the same read-only checks against an already deployed instance.
 *
 * Environment:
 *   SMOKE_URL          base URL of a running addon (optional)
 *   SMOKE_TIMEOUT_MS   per-request timeout, default 15000
 *   SMOKE_RELAY_PROBES how many HLS channels to try for the relay check, default 4
 *   SMOKE_LOG_LEVEL    in-process server log level, default warn
 */
import net from 'node:net';
import { loadConfig, createLogger } from '../src/config.js';
import { startServer } from '../src/app.js';

/** Ask the OS for a free loopback port (PORT=0 is clamped to 1 by the config loader). */
async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const supplied = String(process.env.SMOKE_URL || '').trim().replace(/\/+$/, '');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS) > 0 ? Number(process.env.SMOKE_TIMEOUT_MS) : 15_000;
const relayProbes = Number(process.env.SMOKE_RELAY_PROBES) > 0 ? Number(process.env.SMOKE_RELAY_PROBES) : 4;
const SKIP = Symbol('skip');

let passed = 0;
let failed = 0;
let skipped = 0;
const failures = [];

function skipResult(reason) {
  return { [SKIP]: true, reason };
}

async function check(name, fn) {
  const number = passed + failed + skipped + 1;
  const started = Date.now();
  try {
    const note = await fn();
    if (note && note[SKIP]) {
      skipped += 1;
      console.log(`skip ${number} - ${name}: ${note.reason}`);
      return;
    }
    passed += 1;
    console.log(`ok ${number} - ${name}${note ? ` (${note})` : ''} [${Date.now() - started}ms]`);
  } catch (error) {
    failed += 1;
    failures.push({ name, error });
    console.log(`not ok ${number} - ${name}: ${error.message}`);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function request(url, init = {}, requestTimeoutMs = timeoutMs) {
  return fetch(url, {
    ...init,
    headers: { 'user-agent': 'FamelackTVAddon-Smoke/1.0', ...(init.headers || {}) },
    signal: AbortSignal.timeout(requestTimeoutMs)
  });
}

async function getJson(url, requestTimeoutMs = timeoutMs) {
  const res = await request(url, {}, requestTimeoutMs);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { res, body, text };
}

async function tryPlaylist(url) {
  const res = await request(url);
  const text = await res.text();
  return { res, text };
}

async function main() {
  let app = null;
  let base = supplied;
  if (!base) {
    const env = { ...process.env, PORT: String(await freePort()), HOST: '127.0.0.1', PUBLIC_URL: '', LOG_LEVEL: process.env.SMOKE_LOG_LEVEL || 'warn' };
    const config = loadConfig(env);
    app = await startServer(config, { logger: createLogger(config.logLevel) });
    const { port } = app.server.address();
    base = `http://127.0.0.1:${port}`;
    console.log(`# started local addon at ${base}`);
    await app.warmup();
  } else {
    console.log(`# testing ${base}`);
  }

  try {
    const state = {};

    await check('health', async () => {
      const { res, body } = await getJson(`${base}/health`);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(body && body.status === 'ok', `status is ${body && body.status}`);
      expect(body.channels > 0, 'no channels indexed');
      expect(body.hlsStreams > 0, 'no HLS streams indexed');
      expect(body.epg && typeof body.epg === 'object', 'EPG stats missing from /health');
      state.health = body;
      const epgNote = body.epg.enabled
        ? `EPG on (${body.epg.guidesLoaded} guide(s), ${body.epg.programmes} programmes)`
        : 'EPG off';
      return `${body.channels} channels, ${body.hlsStreams} HLS sources, ${body.countries} countries, relay ${body.relay.enabled ? 'on' : 'off'}, ${epgNote}`;
    });

    await check('manifest', async () => {
      const { res, body } = await getJson(`${base}/manifest.json`);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(body.id === 'unofficial.famelack.livetv', `unexpected id ${body.id}`);
      expect(Array.isArray(body.resources) && body.resources.includes('stream'), 'stream resource missing');
      expect(body.catalogs.length === 3, `expected 3 catalogs, got ${body.catalogs.length}`);
      const [bulgaria, live, countries] = body.catalogs;
      expect(
        bulgaria.id === 'famelack-bulgaria' && bulgaria.name === 'Bulgarian TV',
        `first catalog is ${bulgaria.id} (${bulgaria.name})`
      );
      expect(
        live.id === 'famelack-live' && countries.id === 'famelack-countries',
        'catalog ids or order differ'
      );
      expect(!('genres' in bulgaria), 'Bulgarian TV should be a flat list without genre groups');
      expect(bulgaria.extra.some((extra) => extra.name === 'limit' && !('options' in extra)), 'option-less limit extra missing');
      expect(bulgaria.extra.some((extra) => extra.name === 'search'), 'search extra missing on Bulgarian TV');
      expect(live.extra[0] && live.extra[0].name === 'genre' && live.extra[0].options.length > 0, 'Live TV genre options missing');
      expect(countries.extra[0] && countries.extra[0].name === 'genre' && countries.extra[0].options.length > 0, 'country options missing');
      expect(/^https?:\/\//.test(body.logo), `bad logo URL ${body.logo}`);
      state.manifest = body;
      state.epgOn = Boolean(body.behaviorHints && body.behaviorHints.epgProvider);
      if (state.epgOn) {
        for (const catalog of body.catalogs) {
          expect(Array.isArray(catalog.extraSupported) && catalog.extraSupported.includes('date'), `${catalog.id} lacks the date extra`);
          expect(catalog.extra.some((extra) => extra.name === 'date'), `${catalog.id} lacks the date extra entry`);
        }
      }
      return `v${body.version}, EPG ${state.epgOn ? 'on' : 'off'}, ${live.extra[0].options.length} category options, ${countries.extra[0].options.length} country options`;
    });

    await check('catalog: Bulgarian TV first page', async () => {
      const { res, body } = await getJson(`${base}/catalog/tv/famelack-bulgaria/limit=2000.json`);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(Array.isArray(body.metas) && body.metas.length > 0, 'no Bulgarian channels returned');
      expect(!('metasDetailed' in body), 'plain catalog returned metasDetailed');
      expect(body.metas.every((meta) => meta.type === 'tv' && meta.releaseInfo === 'LIVE'), 'unexpected meta shape');
      expect(body.metas.every((meta) => /^https?:\/\//.test(meta.poster)), 'poster is not an absolute URL');
      const ids = new Set(body.metas.map((meta) => meta.id));
      expect(ids.size === body.metas.length, 'duplicate channel ids in the page');
      return `${body.metas.length} Bulgarian channels`;
    });

    await check('catalog: first page (limit=2000) and paging', async () => {
      const first = await getJson(`${base}/catalog/tv/famelack-live/limit=2000.json`);
      expect(first.res.status === 200, `expected 200, got ${first.res.status}`);
      expect(Array.isArray(first.body.metas) && first.body.metas.length > 0, 'no metas returned');
      expect(first.body.metas.length <= 2000, `page larger than 2000: ${first.body.metas.length}`);
      const allIds = new Set(first.body.metas.map((meta) => meta.id));
      expect(allIds.size === first.body.metas.length, 'duplicate channel ids in the page');
      expect(first.body.metas.every((meta) => meta.type === 'tv' && meta.releaseInfo === 'LIVE'), 'unexpected meta shape');
      expect(first.body.metas.every((meta) => /^https?:\/\//.test(meta.poster)), 'poster is not an absolute URL');

      const paged = await getJson(`${base}/catalog/tv/famelack-live/skip=10&limit=5.json`);
      expect(paged.res.status === 200, `paged request returned ${paged.res.status}`);
      const expected = first.body.metas.slice(10, 15).map((meta) => meta.id);
      const actual = paged.body.metas.map((meta) => meta.id);
      expect(JSON.stringify(actual) === JSON.stringify(expected), 'skip/limit page does not match the same slice of the full page');

      state.all = first.body.metas;
      state.allIds = allIds;
      return `${first.body.metas.length} channels on the first page`;
    });

    await check('catalog: genre filter', async () => {
      const options = state.manifest.catalogs[1].extra[0].options;
      state.genre = options.includes('News') ? 'News' : options[0];
      const { res, body } = await getJson(`${base}/catalog/tv/famelack-live/genre=${encodeURIComponent(state.genre)}&limit=50.json`);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(Array.isArray(body.metas) && body.metas.length > 0, `no channels for genre ${state.genre}`);
      expect(body.metas.every((meta) => meta.genres.includes(state.genre)), `some results are not labelled ${state.genre}`);
      expect(body.metas.every((meta) => state.allIds.has(meta.id)), 'genre result is not part of the full directory');
      return `${body.metas.length} shown for "${state.genre}"`;
    });

    await check('catalog: search', async () => {
      const target = state.all[0];
      const { res, body } = await getJson(`${base}/catalog/tv/famelack-live/search=${encodeURIComponent(target.name)}&limit=2000.json`);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(body.metas.some((meta) => meta.id === target.id), `searching "${target.name}" did not return ${target.id}`);
      const empty = await getJson(`${base}/catalog/tv/famelack-live/search=zzzz-no-such-channel-zzzz.json`);
      expect(empty.body.metas.length === 0, 'nonsense search returned results');
      return `${body.metas.length} hits for "${target.name}"`;
    });

    await check('catalog: country filter', async () => {
      const country = state.manifest.catalogs[2].extra[0].options[0];
      const { res, body } = await getJson(`${base}/catalog/tv/famelack-countries/genre=${encodeURIComponent(country)}&limit=50.json`);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(body.metas.length > 0, `no channels for country ${country}`);
      expect(body.metas.every((meta) => meta.genres[0] === country), `results are not all from ${country}`);
      return `${body.metas.length} shown for ${country}`;
    });

    await check('EPG guide: Bulgarian TV dated catalog and programme playback', async () => {
      if (!state.epgOn) return skipResult('EPG is disabled on this server');
      const day = new Date().toISOString().slice(0, 10);
      // The server waits up to EPG_WAIT_MS (20 s) for a guide download before answering.
      const guideTimeoutMs = Math.max(timeoutMs, 30_000);
      const { res, body } = await getJson(`${base}/catalog/tv/famelack-bulgaria/date=${day}&limit=100.json`, guideTimeoutMs);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(body && body.cacheMaxAge === 300, `cacheMaxAge is ${body && body.cacheMaxAge}`);
      expect(Array.isArray(body.metasDetailed) && body.metasDetailed.length > 0, 'no metasDetailed rows');
      expect(!('metas' in body), 'guide response returned metas instead of metasDetailed');

      const rows = body.metasDetailed;
      let programmeCount = 0;
      for (const meta of rows) {
        expect(meta.type === 'tv' && meta.releaseInfo === 'LIVE', `unexpected row shape for ${meta.id}`);
        expect(Array.isArray(meta.videos), `videos missing on ${meta.id}`);
        expect(!('defaultVideoId' in meta), `unexpected defaultVideoId on ${meta.id}`);
        expect(
          meta.behaviorHints && meta.behaviorHints.isLive === true && meta.behaviorHints.hasScheduledVideos === true,
          `live guide hints missing on ${meta.id}`
        );
        for (const video of meta.videos) {
          expect(video.id === `${meta.id}:epg:${video.startTime}`, `unexpected video id ${video.id}`);
          expect(Date.parse(video.startTime) < Date.parse(video.endTime), `bad times on ${video.id}`);
          programmeCount += 1;
        }
      }

      const withVideos = rows.filter((meta) => meta.videos.length > 0);
      if (withVideos.length === 0) {
        const { body: health } = await getJson(`${base}/health`);
        const epg = health.epg || {};
        if (!epg.guidesLoaded || !epg.programmes) {
          return skipResult(
            `Open-EPG guide is not ready yet (loaded ${epg.guidesLoaded || 0}, loading ${epg.guidesLoading || 0}, failed ${epg.guidesFailed || 0})`
          );
        }
        throw new Error(`EPG has ${epg.programmes} programmes but none matched the ${rows.length} Bulgarian channels shown`);
      }

      const HOUR = 3_600_000;
      const now = Date.now();
      const inMetaWindow = (video) => (
        Date.parse(video.endTime) > now - 2 * HOUR && Date.parse(video.startTime) < now + 26 * HOUR
      );
      const near = withVideos.find((meta) => meta.videos.some(inMetaWindow));
      if (!near) {
        return `${withVideos.length}/${rows.length} Bulgarian channels with programmes (${programmeCount} on ${day}); none in the meta window`;
      }

      const metaRes = await getJson(`${base}/meta/tv/${encodeURIComponent(near.id)}.json`, guideTimeoutMs);
      expect(metaRes.res.status === 200 && metaRes.body && metaRes.body.meta, `meta missing for ${near.id}`);
      const meta = metaRes.body.meta;
      expect(Array.isArray(meta.videos) && meta.videos.length > 0, `meta has no on-now/upcoming videos for ${near.id}`);
      expect(
        meta.behaviorHints && meta.behaviorHints.isLive === true && meta.behaviorHints.hasScheduledVideos === true,
        `meta guide hints missing for ${near.id}`
      );
      const video = meta.videos.find(inMetaWindow) || meta.videos[0];
      const streamByGuideId = await getJson(`${base}/stream/tv/${encodeURIComponent(video.id)}.json`);
      const streamByChannel = await getJson(`${base}/stream/tv/${encodeURIComponent(meta.id)}.json`);
      expect(streamByGuideId.res.status === 200, `stream for a programme id returned ${streamByGuideId.res.status}`);
      expect(Array.isArray(streamByGuideId.body.streams) && streamByGuideId.body.streams.length > 0, `no streams for ${meta.id}`);
      expect(
        JSON.stringify(streamByGuideId.body.streams) === JSON.stringify(streamByChannel.body.streams),
        'programme id stream differs from the channel stream'
      );
      return `${withVideos.length}/${rows.length} Bulgarian channels with programmes (${programmeCount} on ${day}); programme id streams ${meta.name}`;
    });

    await check('meta', async () => {
      const target = state.all[0];
      const { res, body } = await getJson(`${base}/meta/tv/${encodeURIComponent(target.id)}.json`);
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(body.meta && body.meta.id === target.id, 'meta id mismatch');
      expect(body.meta.name === target.name, 'meta name mismatch');
      expect(body.meta.type === 'tv' && body.meta.releaseInfo === 'LIVE', 'meta type/releaseInfo mismatch');
      expect(body.meta.poster === target.poster, 'meta poster differs from catalog poster');
      const missing = await getJson(`${base}/meta/tv/famelack:zzzz-no-such-channel.json`);
      expect(missing.res.status === 200 && missing.body.meta === null, 'unknown meta is not { meta: null }');
      return body.meta.name;
    });

    await check('stream: sources are playable links and HLS comes first', async () => {
      let found = null;
      for (const meta of state.all.slice(0, 20)) {
        const { res, body } = await getJson(`${base}/stream/tv/${encodeURIComponent(meta.id)}.json`);
        expect(res.status === 200, `stream returned ${res.status} for ${meta.id}`);
        if (body.streams.length > 0) {
          found = { meta, streams: body.streams };
          break;
        }
      }
      expect(found, 'none of the first 20 channels returned a stream');
      const withUrl = found.streams.filter((stream) => typeof stream.url === 'string');
      if (withUrl.length > 0) {
        expect(typeof found.streams[0].url === 'string', 'an HLS source is not listed first');
        expect(withUrl.every((stream) => /^https?:\/\//.test(stream.url)), 'HLS url is not absolute');
      }
      expect(found.streams.every((stream) => typeof stream.name === 'string' && stream.name.length > 0), 'stream without a name');
      const missing = await getJson(`${base}/stream/tv/famelack:zzzz-no-such-channel.json`);
      expect(missing.res.status === 200 && missing.body.streams.length === 0, 'unknown stream is not { streams: [] }');
      state.streamMeta = found.meta;
      state.streamNames = found.streams.map((stream) => stream.name);
      return `${found.streams.length} source(s) for ${found.meta.name}: ${state.streamNames.join(', ')}`;
    });

    await check('poster + ETag', async () => {
      const target = state.all[0];
      const res = await request(target.poster);
      const png = Buffer.from(await res.arrayBuffer());
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(res.headers.get('content-type') === 'image/png', `content-type is ${res.headers.get('content-type')}`);
      expect(png.length > 500 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47, 'not a PNG');
      const etag = res.headers.get('etag');
      expect(etag, 'missing ETag');
      const cached = await request(target.poster, { headers: { 'If-None-Match': etag } });
      expect(cached.status === 304, `conditional request returned ${cached.status}`);
      return `${png.length} bytes, ${etag}`;
    });

    await check('artwork', async () => {
      for (const name of ['logo', 'background', 'favicon']) {
        const res = await request(`${base}/artwork/${name}.png`);
        const bytes = Buffer.from(await res.arrayBuffer());
        expect(res.status === 200, `${name}: expected 200, got ${res.status}`);
        expect(res.headers.get('content-type') === 'image/png', `${name}: content-type is ${res.headers.get('content-type')}`);
        expect(bytes.length > 300 && bytes[0] === 0x89 && bytes[1] === 0x50, `${name}: not a PNG`);
      }
      return 'logo, background, favicon';
    });

    await check('setup page', async () => {
      const res = await request(`${base}/`);
      const html = await res.text();
      expect(res.status === 200, `expected 200, got ${res.status}`);
      expect(/^text\/html/.test(res.headers.get('content-type') || ''), 'not HTML');
      expect(res.headers.get('content-security-policy'), 'missing CSP');
      expect(html.includes(`${base}/manifest.json`), 'manifest URL missing from the page');
      expect(html.includes('Famelack Live TV'), 'page title missing');
      expect(html.includes('Bulgarian TV'), 'Bulgarian TV section missing from the page');
      expect(html.includes(state.epgOn ? 'EPG on' : 'EPG off'), 'EPG status missing from the page');
      return `${html.length} bytes`;
    });

    await check('relay: playlist rewriting and segment streaming', async () => {
      // Upstream channels come and go; try a handful before giving up.
      const candidateIds = [state.streamMeta.id];
      for (const meta of state.all) {
        if (candidateIds.length >= relayProbes) break;
        if (!candidateIds.includes(meta.id)) candidateIds.push(meta.id);
      }

      const first = await getJson(`${base}/stream/tv/${encodeURIComponent(candidateIds[0])}.json`);
      if (!first.body.streams.some((stream) => typeof stream.url === 'string' && stream.url.includes('/relay/r/'))) {
        return skipResult('server returned direct upstream URLs (relay disabled)');
      }

      let master = null;
      let lastError = '';
      for (const id of candidateIds) {
        const { body } = await getJson(`${base}/stream/tv/${encodeURIComponent(id)}.json`);
        const url = (body.streams || []).find((stream) => typeof stream.url === 'string' && stream.url.includes('/relay/r/'))?.url;
        if (!url) continue;
        try {
          const { res, text } = await tryPlaylist(url);
          if (res.status === 200 && /^#EXTM3U/.test(text)) {
            master = { id, url, res, text };
            break;
          }
          lastError = `${id}: HTTP ${res.status} ${text.slice(0, 80)}`;
        } catch (error) {
          lastError = `${id}: ${error.message}`;
        }
      }
      if (!master) {
        return skipResult(`no upstream answered among ${candidateIds.length} HLS channels (${lastError})`);
      }

      expect(master.res.headers.get('content-type') === 'application/vnd.apple.mpegurl', `relay content-type is ${master.res.headers.get('content-type')}`);
      expect(master.res.headers.get('cache-control') === 'no-store', 'relay playlist is cacheable');
      expect(master.res.headers.get('access-control-allow-origin') === '*', 'relay playlist lacks CORS');
      const childUris = master.text.split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
      expect(childUris.length > 0, 'playlist has no child URIs');
      expect(childUris.every((uri) => uri.includes('/relay/r/') || !/^https?:/.test(uri)), 'playlist still contains direct upstream URIs');

      const firstChild = new URL(childUris[0], master.url).toString();
      if (!firstChild.includes('/relay/r/')) {
        // Non-HTTP URI scheme (skd://, data: ...) passed through unchanged.
        return `master playlist rewritten (${master.id}); first child uses a non-HTTP scheme`;
      }
      const variant = await tryPlaylist(firstChild);
      if (variant.res.status !== 200 || !/^#EXTM3U/.test(variant.text)) {
        // A single media playlist: its next URI was already a segment.
        expect([200, 206].includes(variant.res.status), `segment request returned ${variant.res.status}`);
        return `media playlist + segment (${master.id})`;
      }
      expect(variant.res.headers.get('content-type') === 'application/vnd.apple.mpegurl', `variant content-type is ${variant.res.headers.get('content-type')}`);
      const segmentUris = variant.text.split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
      expect(segmentUris.length > 0, 'media playlist has no segments');
      expect(segmentUris.every((uri) => uri.includes('/relay/r/') || !/^https?:/.test(uri)), 'media playlist still contains direct upstream URIs');
      if (!segmentUris[0].includes('/relay/r/')) {
        return `master + variant rewritten (${master.id}); segment uses a non-HTTP scheme`;
      }
      const segmentUrl = new URL(segmentUris[0], firstChild).toString();
      const segment = await request(segmentUrl, { headers: { Range: 'bytes=0-2047' } });
      const bytes = Buffer.from(await segment.arrayBuffer());
      expect([200, 206].includes(segment.status), `segment request returned ${segment.status}`);
      expect(bytes.length > 0 && bytes.length <= 2048, `unexpected segment size ${bytes.length}`);
      expect(segment.headers.get('access-control-allow-origin') === '*', 'segment lacks CORS');
      return `master + variant + ${bytes.length} segment bytes (${master.id})`;
    });

    console.log(`# ${passed} passed, ${failed} failed, ${skipped} skipped`);
    if (failures.length > 0) {
      console.log('# failures:');
      for (const failure of failures) console.log(`#   ${failure.name}: ${failure.error.message}`);
    }
    return failed === 0 ? 0 : 1;
  } finally {
    if (app) await new Promise((resolve) => app.server.close(resolve));
  }
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (error) {
  console.error(`smoke run failed: ${error.stack || error.message}`);
  exitCode = 1;
}
process.exit(exitCode);
