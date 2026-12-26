import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { EpgService, EPG_CACHE_VERSION } from '../src/epg.js';
import { EPG_SOURCE_URL } from '../src/epg-guides.js';
import {
  FIXED_NOW,
  FIXED_DAY_START,
  HOUR_MS,
  MINUTE_MS,
  fixedSnapshot,
  fixedGuideXml,
  createEpgFetch,
  buildXmltv,
  gzipXml,
  waitFor
} from '../test-support/epg.js';

const CHANNEL = Object.fromEntries([...fixedSnapshot().byCountry.values()].flat().map((channel) => [channel.nanoId, channel]));

function variableClock(start = FIXED_NOW) {
  let now = start;
  return {
    now: () => now,
    get: () => now,
    set: (value) => { now = value; },
    advance: (ms) => { now += ms; }
  };
}

function miniGuide({
  channelId = 'BNT1.bg',
  name = 'БНТ 1.bg',
  title = 'Новини',
  start = FIXED_DAY_START + HOUR_MS,
  stop = FIXED_DAY_START + 2 * HOUR_MS
} = {}) {
  return buildXmltv({
    channels: [{ id: channelId, names: [name] }],
    programmes: [{ channel: channelId, start, stop, title }]
  });
}

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'famelack-epg-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * EpgService unrefs its wait timer (a real server has open sockets), so a test
 * that relies on that timer firing must keep the event loop alive itself.
 */
async function withKeepAlive(fn) {
  const timer = setInterval(() => {}, 50);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

test('EpgService reuses guides within the TTL and revalidates with ETag / Last-Modified afterwards', async () => {
  const clock = variableClock();
  const files = { bulgaria: { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' } };
  const guide = createEpgFetch(files);
  const service = new EpgService({
    baseUrl: 'https://epg.test/',
    fetchImpl: guide.fetchImpl,
    now: clock.now,
    ttlMs: 12 * HOUR_MS,
    waitMs: 500
  });
  const snapshot = fixedSnapshot();

  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 1);
  assert.equal(service.entries.get('bulgaria').fetchedAt, FIXED_NOW);

  // Still fresh one millisecond before the TTL ends.
  clock.set(FIXED_NOW + 12 * HOUR_MS - 1);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 1);

  // At the TTL boundary the guide is revalidated with both validators.
  clock.set(FIXED_NOW + 12 * HOUR_MS);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 2);
  assert.equal(guide.calls[1].headers['if-none-match'], '"bulgaria-v1"');
  assert.equal(guide.calls[1].headers['if-modified-since'], 'Fri, 25 Dec 2026 06:32:03 GMT');
  const state = service.entries.get('bulgaria');
  assert.equal(state.status, 'ready');
  assert.equal(state.fetches, 2);
  assert.equal(state.fetchedAt, clock.get());
  assert.equal(state.expiresAt, clock.get() + 12 * HOUR_MS);
  assert.equal(state.etag, '"bulgaria-v1"');
  assert.equal(state.programmeCount, 8);
  assert.equal(service.stats().guidesLoaded, 1);
  assert.equal(service.stats().programmes, 8);
  assert.equal(service.stats().lastUpdatedAt, new Date(clock.get()).toISOString());
  // The 304 response refreshed the timestamps and kept the parsed guide usable.
  assert.deepEqual(
    service.videosForDay(CHANNEL.bnt1, FIXED_DAY_START).map((video) => video.title),
    ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary']
  );

  // Changed content on the server replaces the parsed guide.
  const swappedStart = FIXED_DAY_START + 20 * HOUR_MS;
  const swappedStop = swappedStart + HOUR_MS;
  const swappedXml = miniGuide({ title: 'Новини v2', start: swappedStart, stop: swappedStop });
  files.bulgaria = { body: gzipXml(swappedXml), etag: '"bulgaria-v2"' };
  clock.advance(12 * HOUR_MS);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 3);
  assert.equal(guide.calls[2].headers['if-none-match'], '"bulgaria-v1"');
  assert.equal(state.fetches, 3);
  assert.equal(state.etag, '"bulgaria-v2"');
  assert.equal(state.channelCount, 1);
  assert.equal(state.programmeCount, 1);
  assert.deepEqual(state.channels, {
    bnt1: [[swappedStart, swappedStop, 'Новини v2', '', null, '']]
  });
  assert.deepEqual(service.videosForDay(CHANNEL.bnt1, FIXED_DAY_START).map((video) => video.title), ['Новини v2']);
  assert.deepEqual(service.videosForDay(CHANNEL.bnt3, FIXED_DAY_START), []);
});

test('EpgService falls back to If-Modified-Since when the server sends no ETag', async () => {
  const clock = variableClock();
  const guide = createEpgFetch({
    bulgaria: { body: gzipXml(fixedGuideXml()), etag: null, lastModified: 'Sat, 26 Dec 2026 06:00:00 GMT' }
  });
  const service = new EpgService({
    baseUrl: 'https://epg.test/',
    fetchImpl: guide.fetchImpl,
    now: clock.now,
    ttlMs: HOUR_MS,
    waitMs: 500
  });
  await service.ensureCountries(['BG'], fixedSnapshot());
  assert.equal(guide.calls.length, 1);
  const state = service.entries.get('bulgaria');
  assert.equal(state.etag, '');
  assert.equal(state.lastModified, 'Sat, 26 Dec 2026 06:00:00 GMT');

  clock.advance(HOUR_MS);
  await service.ensureCountries(['BG'], fixedSnapshot());
  assert.equal(guide.calls.length, 2);
  assert.equal(guide.calls[1].headers['if-none-match'], undefined);
  assert.equal(guide.calls[1].headers['if-modified-since'], 'Sat, 26 Dec 2026 06:00:00 GMT');
  assert.equal(state.fetches, 2);
  assert.equal(state.status, 'ready');
  assert.equal(state.programmeCount, 8);
  assert.equal(state.lastModified, 'Sat, 26 Dec 2026 06:00:00 GMT');
  assert.equal(state.fetchedAt, clock.get());
});

test('EpgService serves the stale guide when a refresh fails and backs off before retrying', async () => {
  const clock = variableClock();
  const files = { bulgaria: { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' } };
  const guide = createEpgFetch(files);
  const service = new EpgService({
    baseUrl: 'https://epg.test/',
    fetchImpl: guide.fetchImpl,
    now: clock.now,
    ttlMs: 12 * HOUR_MS,
    retryMs: 60_000,
    waitMs: 500
  });
  const snapshot = fixedSnapshot();
  await service.ensureCountries(['BG'], snapshot);
  const state = service.entries.get('bulgaria');

  // Expired copy + HTTP 500: keep serving the old programmes.
  clock.set(FIXED_NOW + 12 * HOUR_MS);
  files.bulgaria = { status: 500, body: 'upstream down' };
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 2);
  assert.equal(state.status, 'stale');
  assert.match(state.error, /^HTTP 500 from https:\/\/epg\.test\/files\/bulgaria\.xml\.gz$/);
  assert.equal(state.retryAt, clock.get() + 60_000);
  assert.equal(state.expiresAt, state.retryAt);
  assert.equal(state.programmeCount, 8);
  assert.deepEqual(
    service.videosForDay(CHANNEL.bnt1, FIXED_DAY_START).map((video) => video.title),
    ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary']
  );
  assert.deepEqual(service.stats(), {
    enabled: true,
    source: EPG_SOURCE_URL,
    guidesLoaded: 1,
    guidesLoading: 0,
    guidesFailed: 0,
    programmes: 8,
    lastUpdatedAt: '2026-12-26T12:00:00.000Z'
  });

  // Inside the retry window no request is made.
  clock.advance(59_999);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 2);

  // Another network failure keeps the stale copy and restarts the backoff.
  files.bulgaria = { error: new Error('network down') };
  clock.advance(1);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 3);
  assert.equal(guide.calls[2].headers['if-none-match'], '"bulgaria-v1"');
  assert.equal(state.status, 'stale');
  assert.equal(state.error, 'network down');
  assert.equal(state.retryAt, clock.get() + 60_000);
  assert.deepEqual(service.videosForDay(CHANNEL.bnt3, FIXED_DAY_START).map((video) => video.title), ['Спорт']);

  // When Open-EPG recovers, a normal revalidation marks the guide ready again.
  files.bulgaria = { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' };
  clock.advance(60_000);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 4);
  assert.equal(guide.calls[3].headers['if-none-match'], '"bulgaria-v1"');
  assert.equal(state.status, 'ready');
  assert.equal(state.error, null);
  assert.equal(state.retryAt, 0);
  assert.equal(state.fetches, 2);
  assert.equal(state.fetchedAt, clock.get());
  assert.equal(state.expiresAt, clock.get() + 12 * HOUR_MS);
  assert.equal(state.programmeCount, 8);
});

test('EpgService records an initial download failure and retries it after EPG_RETRY_MS', async () => {
  const clock = variableClock();
  const guide = createEpgFetch({ bulgaria: { error: new Error('offline') } });
  const service = new EpgService({
    baseUrl: 'https://epg.test/',
    fetchImpl: guide.fetchImpl,
    now: clock.now,
    retryMs: 60_000,
    waitMs: 500
  });
  const snapshot = fixedSnapshot();
  await service.ensureCountries(['BG'], snapshot);
  const state = service.entries.get('bulgaria');
  assert.equal(guide.calls.length, 1);
  assert.equal(state.status, 'error');
  assert.equal(state.channels, null);
  assert.equal(state.error, 'offline');
  assert.equal(state.retryAt, FIXED_NOW + 60_000);
  assert.deepEqual(service.videosForDay(CHANNEL.bnt1, FIXED_DAY_START), []);
  assert.deepEqual(service.stats(), {
    enabled: true,
    source: EPG_SOURCE_URL,
    guidesLoaded: 0,
    guidesLoading: 0,
    guidesFailed: 1,
    programmes: 0,
    lastUpdatedAt: null
  });

  clock.advance(59_999);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 1);
  assert.equal(service.stats().guidesFailed, 1);

  guide.files.bulgaria = { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' };
  clock.advance(1);
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 2);
  assert.equal(guide.calls[1].headers['if-none-match'], undefined);
  assert.equal(state.status, 'ready');
  assert.equal(state.error, null);
  assert.equal(state.retryAt, 0);
  assert.equal(state.fetches, 1);
  assert.equal(state.fetchedAt, clock.get());
  assert.equal(service.stats().guidesFailed, 0);
  assert.equal(service.stats().guidesLoaded, 1);
  assert.deepEqual(service.videosForDay(CHANNEL.bnt3, FIXED_DAY_START).map((video) => video.title), ['Спорт']);
});

test('EpgService coalesces concurrent requests for the same guide', async () => {
  const clock = variableClock();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const guide = createEpgFetch({
    bulgaria: async () => {
      await gate;
      return new Response(gzipXml(fixedGuideXml()), {
        status: 200,
        headers: { 'content-type': 'application/gzip', etag: '"bulgaria-v1"' }
      });
    }
  });
  const service = new EpgService({
    baseUrl: 'https://epg.test/',
    fetchImpl: guide.fetchImpl,
    now: clock.now,
    waitMs: 500
  });
  const snapshot = fixedSnapshot();

  const first = service.ensureCountries(['BG'], snapshot);
  const second = service.ensureCountries(['BG', 'bg'], snapshot);
  const [pendingA] = service.startCountries(['BG'], snapshot);
  const [pendingB] = service.startCountries(['BG'], snapshot);
  assert.equal(pendingA, pendingB);
  await waitFor(() => guide.calls.length === 1);
  assert.equal(service.entries.get('bulgaria').status, 'loading');
  assert.equal(service.stats().guidesLoading, 1);
  assert.equal(service.stats().guidesLoaded, 0);

  release();
  await Promise.all([first, second, pendingA]);
  assert.equal(guide.calls.length, 1);
  const state = service.entries.get('bulgaria');
  assert.equal(state.status, 'ready');
  assert.equal(state.pending, null);
  assert.equal(state.programmeCount, 8);
  assert.equal(service.stats().guidesLoading, 0);
  assert.equal(service.stats().guidesLoaded, 1);
});

test('EpgService limits concurrent guide downloads and queues the remaining countries', async () => {
  const clock = variableClock();
  const guideFiles = { BG: 'bulgaria', US: 'unitedstates', DE: 'germany', TR: 'turkey', FR: 'france', ES: 'spain' };
  const codes = Object.keys(guideFiles);
  const testGuide = miniGuide({ channelId: 'Test.bg', name: 'Test.bg', title: 'Show' });
  const files = {};
  for (const file of Object.values(guideFiles)) files[file] = { body: gzipXml(testGuide), etag: `"${file}-v1"` };
  const snapshot = {
    byCountry: new Map(codes.map((code) => [code, [{ nanoId: `c_${code}`, name: 'Test', country: code, id: `famelack:c_${code}` }]]))
  };

  let blocked = true;
  let active = 0;
  let maxActive = 0;
  const gates = [];
  const guide = createEpgFetch(files, {
    onRequest: async () => {
      if (!blocked) return;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => {
        gates.push(() => {
          active -= 1;
          resolve();
        });
      });
    }
  });
  const service = new EpgService({
    baseUrl: 'https://epg.test/',
    fetchImpl: guide.fetchImpl,
    now: clock.now,
    maxConcurrent: 2,
    waitMs: 5000
  });

  const pending = service.ensureCountries(codes, snapshot);
  await waitFor(() => guide.calls.length === 2 && active === 2);
  assert.equal(service.active, 2);
  assert.equal(maxActive, 2);
  assert.equal(service.stats().guidesLoading, 6);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(guide.calls.length, 2);
  assert.equal(maxActive, 2);

  // Finishing one download lets exactly one queued guide start.
  gates.shift()();
  await waitFor(() => guide.calls.length === 3 && active === 2);
  assert.equal(maxActive, 2);

  // Unblock everything: the rest run two at a time and every guide ends up ready.
  blocked = false;
  while (gates.length > 0) gates.shift()();
  await pending;
  assert.equal(guide.calls.length, 6);
  assert.equal(maxActive, 2);
  assert.equal(service.active, 0);
  assert.equal(service.waiters.length, 0);
  for (const [code, file] of Object.entries(guideFiles)) {
    const state = service.entries.get(file);
    assert.equal(state.status, 'ready', file);
    assert.equal(state.channelCount, 1, file);
    assert.equal(state.programmeCount, 1, file);
    assert.equal(state.channels[`c_${code}`][0][2], 'Show');
  }
  assert.deepEqual(service.stats(), {
    enabled: true,
    source: EPG_SOURCE_URL,
    guidesLoaded: 6,
    guidesLoading: 0,
    guidesFailed: 0,
    programmes: 6,
    lastUpdatedAt: '2026-12-26T12:00:00.000Z'
  });
});

test('EpgService returns after the wait budget and finishes slow guides in the background', async () => withKeepAlive(async () => {
  const clock = variableClock();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const guide = createEpgFetch({
    bulgaria: async () => {
      await gate;
      return new Response(gzipXml(fixedGuideXml()), {
        status: 200,
        headers: { 'content-type': 'application/gzip', etag: '"bulgaria-v1"' }
      });
    }
  });
  const service = new EpgService({
    baseUrl: 'https://epg.test/',
    fetchImpl: guide.fetchImpl,
    now: clock.now,
    waitMs: 20
  });
  const snapshot = fixedSnapshot();

  await service.ensureCountries(['BG'], snapshot);
  const state = service.entries.get('bulgaria');
  assert.equal(state.status, 'loading');
  assert.ok(state.pending);
  assert.equal(service.stats().guidesLoading, 1);
  assert.equal(service.stats().guidesLoaded, 0);
  assert.deepEqual(service.videosForDay(CHANNEL.bnt1, FIXED_DAY_START), []);
  await waitFor(() => guide.calls.length === 1);

  release();
  await state.pending;
  assert.equal(state.status, 'ready');
  assert.equal(state.pending, null);
  assert.equal(guide.calls.length, 1);
  assert.equal(service.stats().guidesLoading, 0);
  assert.equal(service.stats().guidesLoaded, 1);
  assert.deepEqual(service.videosForDay(CHANNEL.bnt3, FIXED_DAY_START).map((video) => video.title), ['Спорт']);
}));

test('EpgService honours zero and infinite wait budgets', async () => withKeepAlive(async () => {
  const makeService = (waitMs) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const guide = createEpgFetch({
      bulgaria: async () => {
        await gate;
        return new Response(gzipXml(fixedGuideXml()), {
          status: 200,
          headers: { 'content-type': 'application/gzip', etag: '"bulgaria-v1"' }
        });
      }
    });
    const service = new EpgService({
      baseUrl: 'https://epg.test/',
      fetchImpl: guide.fetchImpl,
      now: () => FIXED_NOW,
      waitMs
    });
    return { service, guide, release };
  };

  const zero = makeService(0);
  await zero.service.ensureCountries(['BG'], fixedSnapshot());
  assert.equal(zero.guide.calls.length, 1);
  assert.equal(zero.service.entries.get('bulgaria').status, 'loading');
  zero.release();
  await zero.service.entries.get('bulgaria').pending;
  assert.equal(zero.service.entries.get('bulgaria').status, 'ready');

  const infinite = makeService(20_000);
  let settled = false;
  const waiting = infinite.service.ensureCountries(['BG'], fixedSnapshot(), { waitMs: Infinity });
  waiting.then(() => { settled = true; });
  await waitFor(() => infinite.guide.calls.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(settled, false);
  assert.equal(infinite.service.entries.get('bulgaria').status, 'loading');
  infinite.release();
  await waiting;
  assert.equal(settled, true);
  assert.equal(infinite.service.entries.get('bulgaria').status, 'ready');
  assert.equal(infinite.service.entries.get('bulgaria').programmeCount, 8);
}));

test('EpgService writes a gzip disk cache and reloads it without network access while fresh', async () => {
  await withTempDir(async (cacheDir) => {
    const clock = variableClock();
    const snapshot = fixedSnapshot();
    const guide = createEpgFetch({
      bulgaria: { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"', lastModified: 'Fri, 25 Dec 2026 06:32:03 GMT' }
    });
    const first = new EpgService({
      baseUrl: 'https://epg.test/',
      cacheDir,
      fetchImpl: guide.fetchImpl,
      now: clock.now,
      waitMs: 500
    });
    await first.ensureCountries(['BG'], snapshot);
    await first.flush();
    assert.equal(guide.calls.length, 1);

    assert.deepEqual(await fs.readdir(cacheDir), ['bulgaria.json.gz']);
    const diskPath = first.diskPath('bulgaria');
    assert.equal(diskPath, path.join(cacheDir, 'bulgaria.json.gz'));
    const record = JSON.parse(gunzipSync(await fs.readFile(diskPath)).toString('utf8'));
    assert.equal(record.version, EPG_CACHE_VERSION);
    assert.equal(record.file, 'bulgaria');
    assert.equal(record.fetchedAt, FIXED_NOW);
    assert.equal(record.etag, '"bulgaria-v1"');
    assert.equal(record.lastModified, 'Fri, 25 Dec 2026 06:32:03 GMT');
    assert.equal(record.channelCount, 5);
    assert.equal(record.programmeCount, 8);
    assert.deepEqual(Object.keys(record.channels).sort(), ['bnt1', 'bnt3', 'tiankov']);
    assert.equal(record.channels.bnt1.length, 6);
    assert.deepEqual(record.channels.bnt1[1], [
      FIXED_DAY_START + HOUR_MS,
      FIXED_DAY_START + HOUR_MS + 30 * MINUTE_MS,
      'Новини',
      'Новинарска емисия',
      ['Новини', 'News', 'Общество', 'Спорт'],
      'https://img.example/news.png'
    ]);
    assert.deepEqual(record.channels.bnt3, [[
      FIXED_DAY_START + 10 * HOUR_MS,
      FIXED_DAY_START + 11 * HOUR_MS,
      'Спорт',
      '',
      null,
      'https://img.example/bnt3.png'
    ]]);

    // A new process within the TTL uses the disk copy without any network call.
    const offline = createEpgFetch({});
    const second = new EpgService({
      baseUrl: 'https://epg.test/',
      cacheDir,
      fetchImpl: offline.fetchImpl,
      now: () => FIXED_NOW + 12 * HOUR_MS - 1,
      waitMs: 500
    });
    await second.ensureCountries(['BG'], snapshot);
    assert.equal(offline.calls.length, 0);
    const state = second.entries.get('bulgaria');
    assert.equal(state.status, 'ready');
    assert.equal(state.channelCount, 5);
    assert.equal(state.programmeCount, 8);
    assert.equal(state.etag, '"bulgaria-v1"');
    assert.equal(state.lastModified, 'Fri, 25 Dec 2026 06:32:03 GMT');
    assert.equal(state.fetchedAt, FIXED_NOW);
    assert.deepEqual(
      second.videosForDay(CHANNEL.bnt1, FIXED_DAY_START).map((video) => video.title),
      ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary']
    );
    assert.deepEqual(second.stats(), {
      enabled: true,
      source: EPG_SOURCE_URL,
      guidesLoaded: 1,
      guidesLoading: 0,
      guidesFailed: 0,
      programmes: 8,
      lastUpdatedAt: '2026-12-26T12:00:00.000Z'
    });
    await second.flush();
  });
});

test('EpgService revalidates an expired disk copy and keeps serving it when the refresh fails', async () => {
  await withTempDir(async (cacheDir) => {
    const seedClock = variableClock();
    const seedGuide = createEpgFetch({ bulgaria: { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' } });
    const seed = new EpgService({ baseUrl: 'https://epg.test/', cacheDir, fetchImpl: seedGuide.fetchImpl, now: seedClock.now });
    await seed.ensureCountries(['BG'], fixedSnapshot());
    await seed.flush();

    // Expired disk copy → conditional request with the disk validators → 304 → refreshed timestamps.
    const revalidateAt = FIXED_NOW + 12 * HOUR_MS + 5000;
    const onlineGuide = createEpgFetch({ bulgaria: { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' } });
    const online = new EpgService({
      baseUrl: 'https://epg.test/',
      cacheDir,
      fetchImpl: onlineGuide.fetchImpl,
      now: () => revalidateAt,
      waitMs: 500
    });
    await online.ensureCountries(['BG'], fixedSnapshot());
    assert.equal(onlineGuide.calls.length, 1);
    assert.equal(onlineGuide.calls[0].headers['if-none-match'], '"bulgaria-v1"');
    assert.equal(onlineGuide.calls[0].headers['if-modified-since'], 'Fri, 25 Dec 2026 06:32:03 GMT');
    const onlineState = online.entries.get('bulgaria');
    assert.equal(onlineState.status, 'ready');
    assert.equal(onlineState.fetches, 1);
    assert.equal(onlineState.fetchedAt, revalidateAt);
    assert.equal(onlineState.expiresAt, revalidateAt + 12 * HOUR_MS);
    await online.flush();
    const refreshed = JSON.parse(gunzipSync(await fs.readFile(path.join(cacheDir, 'bulgaria.json.gz'))).toString('utf8'));
    assert.equal(refreshed.fetchedAt, revalidateAt);
    assert.equal(refreshed.programmeCount, 8);

    // Expired disk copy + failing network → stale disk data is still served.
    const failAt = revalidateAt + 12 * HOUR_MS;
    const failingGuide = createEpgFetch({ bulgaria: { status: 503, body: 'maintenance' } });
    const offline = new EpgService({
      baseUrl: 'https://epg.test/',
      cacheDir,
      fetchImpl: failingGuide.fetchImpl,
      now: () => failAt,
      retryMs: 60_000,
      waitMs: 500
    });
    await offline.ensureCountries(['BG'], fixedSnapshot());
    assert.equal(failingGuide.calls.length, 1);
    const state = offline.entries.get('bulgaria');
    assert.equal(state.status, 'stale');
    assert.match(state.error, /HTTP 503/);
    assert.equal(state.fetchedAt, revalidateAt);
    assert.equal(state.retryAt, failAt + 60_000);
    assert.equal(state.expiresAt, failAt + 60_000);
    assert.deepEqual(offline.videosForDay(CHANNEL.tiankov, FIXED_DAY_START).map((video) => video.title), ['Ориент']);
    assert.equal(offline.stats().guidesLoaded, 1);
    assert.equal(offline.stats().guidesFailed, 0);
    assert.equal(offline.stats().lastUpdatedAt, new Date(revalidateAt).toISOString());
    await offline.flush();
  });
});

test('EpgService ignores corrupt or unusable disk cache files, refetches and repairs them', async () => {
  await withTempDir(async (cacheDir) => {
    await fs.writeFile(path.join(cacheDir, 'bulgaria.json.gz'), Buffer.from('not gzip at all'));
    await fs.writeFile(
      path.join(cacheDir, 'unitedstates.json.gz'),
      gzipSync(Buffer.from(JSON.stringify({ fetchedAt: 'nope', channels: {} }), 'utf8'))
    );
    const snapshot = {
      byCountry: new Map([
        ['BG', [CHANNEL.bnt1, CHANNEL.bnt3, CHANNEL.tiankov, CHANNEL.magic]],
        ['US', [{ nanoId: 'us1', name: 'Test', country: 'US', id: 'famelack:us1' }]]
      ])
    };
    const guide = createEpgFetch({
      bulgaria: { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' },
      unitedstates: {
        body: gzipXml(miniGuide({ channelId: 'Test.us', name: 'Test.us', title: 'US Show' })),
        etag: '"us-v1"'
      }
    });
    const service = new EpgService({
      baseUrl: 'https://epg.test/',
      cacheDir,
      fetchImpl: guide.fetchImpl,
      now: () => FIXED_NOW,
      waitMs: 1000
    });
    await service.ensureCountries(['BG', 'US'], snapshot);
    assert.equal(guide.calls.length, 2);
    for (const call of guide.calls) assert.equal(call.headers['if-none-match'], undefined);
    assert.equal(service.entries.get('bulgaria').status, 'ready');
    assert.equal(service.entries.get('bulgaria').programmeCount, 8);
    assert.equal(service.entries.get('unitedstates').status, 'ready');
    assert.equal(service.entries.get('unitedstates').programmeCount, 1);
    assert.equal(service.stats().guidesLoaded, 2);
    assert.equal(service.stats().guidesFailed, 0);
    assert.equal(service.stats().programmes, 9);
    await service.flush();

    const repaired = JSON.parse(gunzipSync(await fs.readFile(path.join(cacheDir, 'bulgaria.json.gz'))).toString('utf8'));
    assert.equal(repaired.version, EPG_CACHE_VERSION);
    assert.equal(repaired.file, 'bulgaria');
    assert.equal(repaired.programmeCount, 8);
    const repairedUs = JSON.parse(gunzipSync(await fs.readFile(path.join(cacheDir, 'unitedstates.json.gz'))).toString('utf8'));
    assert.equal(repairedUs.file, 'unitedstates');
    assert.deepEqual(Object.keys(repairedUs.channels), ['us1']);
    assert.equal(repairedUs.channels.us1[0][2], 'US Show');
    assert.deepEqual((await fs.readdir(cacheDir)).sort(), ['bulgaria.json.gz', 'unitedstates.json.gz']);
  });
});
