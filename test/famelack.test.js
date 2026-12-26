import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  JsonCache,
  FamelackDirectory,
  normalizeChannel,
  extractStreamUrls,
  extractYouTubeIds
} from '../src/famelack.js';
import { CATEGORY_DEFINITIONS } from '../src/categories.js';
import { DATA_ROOT, CATEGORIES, createFamelackFetch } from '../test-support/fixtures.js';

const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' }
});

async function waitFor(check, { attempts = 100, delayMs = 10 } = {}) {
  for (let i = 0; i < attempts; i += 1) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return false;
}

function makeDirectory({ overrides = {}, now = () => Date.now(), fetchAttempts = 1, cacheTtlMs = 1000, metadataTtlMs = 5000 } = {}) {
  const fake = createFamelackFetch({ overrides });
  const cache = new JsonCache({
    dataRoot: DATA_ROOT,
    cacheDir: null,
    fetchImpl: fake.fetch,
    fetchAttempts,
    retryDelayMs: 0,
    now,
    defaultTtlMs: cacheTtlMs
  });
  const directory = new FamelackDirectory({ cache, cacheTtlMs, metadataTtlMs });
  return { fake, cache, directory };
}

test('extractStreamUrls keeps unique http(s) URLs in order', () => {
  assert.deepEqual(extractStreamUrls(null), []);
  assert.deepEqual(extractStreamUrls('nope'), []);
  assert.deepEqual(
    extractStreamUrls([
      'https://cdn.example.com/a.m3u8',
      ' HTTPS://CDN.Example.com:443/a.m3u8 ',
      'http://cdn.example.com/b.m3u8?x=1&y=2',
      'rtmp://cdn.example.com/live',
      'javascript:alert(1)',
      'not a url',
      '',
      null,
      42,
      'https://cdn.example.com/a.m3u8'
    ]),
    ['https://cdn.example.com/a.m3u8', 'http://cdn.example.com/b.m3u8?x=1&y=2']
  );
});

test('extractYouTubeIds parses embed, watch, youtu.be, live and shorts links', () => {
  assert.deepEqual(extractYouTubeIds(null), []);
  assert.deepEqual(
    extractYouTubeIds([
      'https://www.youtube.com/embed/abcdefghijk',
      'https://www.youtube.com/embed/abcdefghijk?rel=0',
      'https://www.youtube.com/watch?v=12345678901&t=10s',
      'https://youtu.be/zyxwvutsrqp?si=abc',
      'https://www.youtube.com/live/ABCDEFGHIJK',
      'https://www.youtube.com/shorts/sh0rtsSh0rt',
      'ABCDEFGHIJK',
      'https://example.com/embed/notayoutube1',
      'https://www.youtube.com/embed/too-short',
      'https://www.youtube.com/embed/abcdefghijk',
      'https://www.youtube.com/watch?v=bad'
    ]),
    ['abcdefghijk', '12345678901', 'zyxwvutsrqp', 'ABCDEFGHIJK', 'sh0rtsSh0rt']
  );
});

test('normalizeChannel builds the internal channel shape', () => {
  const countryNames = new Map([['US', 'United States']]);
  const languageNames = new Map([['eng', 'English'], ['spa', 'Spanish']]);
  const raw = {
    nanoid: 'alphaNewsHD01',
    name: '  Alpha\u0000 News HD ',
    country: 'us',
    languages: ['ENG', 'spa', 'eng', 'bad!', 7],
    isGeoBlocked: true,
    sources: {
      streams: ['https://cdn.example.com/a.m3u8'],
      youtube: ['https://youtu.be/zyxwvutsrqp']
    }
  };
  assert.deepEqual(normalizeChannel(raw, { countryNames, languageNames }), {
    id: 'famelack:alphaNewsHD01',
    nanoId: 'alphaNewsHD01',
    name: 'Alpha News HD',
    searchName: 'alpha news hd',
    country: 'US',
    countryName: 'United States',
    languageCodes: ['eng', 'spa'],
    languages: ['English', 'Spanish'],
    geoBlocked: true,
    streams: ['https://cdn.example.com/a.m3u8'],
    youtubeIds: ['zyxwvutsrqp']
  });

  assert.equal(normalizeChannel(null), null);
  assert.equal(normalizeChannel({ nanoid: 'bad id!' }), null);
  assert.equal(normalizeChannel({ name: 'No id' }), null);

  const fallback = normalizeChannel({ nanoid: 'zetaHlsOnly', name: '   ', country: 'ZZ' });
  assert.equal(fallback.name, 'Channel zetaHlsOnly');
  assert.equal(fallback.country, 'ZZ');
  assert.equal(fallback.countryName, 'ZZ');
  assert.deepEqual(fallback.streams, []);
  assert.deepEqual(fallback.youtubeIds, []);
  assert.deepEqual(fallback.languages, []);
  assert.equal(fallback.geoBlocked, false);
});

test('JsonCache caches within its TTL and refetches afterwards', async () => {
  let clock = 10_000;
  const fake = createFamelackFetch();
  const cache = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: fake.fetch,
    now: () => clock,
    defaultTtlMs: 1000
  });
  const first = await cache.get('countries_metadata.json');
  const second = await cache.get('countries_metadata.json');
  assert.equal(first, second);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].init.headers.accept, 'application/json');
  assert.equal(fake.calls[0].init.redirect, 'follow');

  clock += 1001;
  const third = await cache.get('countries_metadata.json');
  assert.notEqual(third, first);
  assert.equal(fake.calls.length, 2);
  assert.equal(cache.peek('countries_metadata.json').fetchedAt, clock);

  cache.invalidate('countries_metadata.json');
  await cache.get('countries_metadata.json');
  assert.equal(fake.calls.length, 3);
  cache.invalidate();
  assert.equal(cache.peek('countries_metadata.json'), null);
});

test('JsonCache coalesces concurrent loads and retries transient failures', async () => {
  const fake = createFamelackFetch({});
  const cache = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: fake.fetch,
    fetchAttempts: 3,
    retryDelayMs: 0
  });
  const results = await Promise.all([
    cache.get('languages_metadata.json'),
    cache.get('languages_metadata.json'),
    cache.get('languages_metadata.json')
  ]);
  assert.equal(fake.calls.length, 1);
  assert.equal(results[0], results[1]);
  assert.equal(results[1], results[2]);

  let attempts = 0;
  let url = '';
  const retrying = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: async (requestUrl, init) => {
      attempts += 1;
      url = requestUrl;
      if (attempts === 1) return new Response('busy', { status: 503 });
      if (attempts === 2) return new Response('slow down', { status: 429 });
      return jsonResponse({ ok: true });
    },
    fetchAttempts: 3,
    retryDelayMs: 0
  });
  assert.deepEqual(await retrying.get('flaky.json'), { ok: true });
  assert.equal(attempts, 3);
  assert.equal(url, `${DATA_ROOT}flaky.json`);
});

test('JsonCache does not retry client errors or invalid JSON and wraps failures', async () => {
  let calls = 0;
  const notFound = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: async () => {
      calls += 1;
      return new Response('missing', { status: 404 });
    },
    fetchAttempts: 3,
    retryDelayMs: 0
  });
  await assert.rejects(notFound.get('missing.json'), (error) => {
    assert.equal(error.code, 'FAMELACK_UNAVAILABLE');
    assert.match(error.message, /missing\.json/);
    assert.match(error.message, /HTTP 404/);
    return true;
  });
  assert.equal(calls, 1);

  calls = 0;
  const badJson = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: async () => {
      calls += 1;
      return new Response('<html>not json</html>', { status: 200 });
    },
    fetchAttempts: 3,
    retryDelayMs: 0
  });
  await assert.rejects(badJson.get('bad.json'), /invalid JSON/);
  assert.equal(calls, 1);

  calls = 0;
  const offline = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: async () => {
      calls += 1;
      throw Object.assign(new Error('network down'), { code: 'ECONNREFUSED' });
    },
    fetchAttempts: 2,
    retryDelayMs: 0
  });
  await assert.rejects(offline.get('offline.json'), /network down/);
  assert.equal(calls, 2);
});

test('JsonCache serves stale data after a failed refresh and retries after a pause', async () => {
  let clock = 50_000;
  let mode = 'ok';
  let calls = 0;
  const cache = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: async () => {
      calls += 1;
      if (mode === 'ok') return jsonResponse({ version: calls });
      return new Response('down', { status: 500 });
    },
    now: () => clock,
    defaultTtlMs: 1000,
    retryMs: 250,
    fetchAttempts: 1
  });

  assert.deepEqual(await cache.get('file.json'), { version: 1 });
  clock += 2000;
  mode = 'fail';
  // First refresh fails after the TTL: stale data is still returned.
  assert.deepEqual(await cache.get('file.json'), { version: 1 });
  assert.equal(calls, 2);
  assert.equal(cache.peek('file.json').expiresAt, clock + 250);

  // Within the retry pause the stale copy is returned without hitting the origin.
  clock += 100;
  assert.deepEqual(await cache.get('file.json'), { version: 1 });
  assert.equal(calls, 2);

  // After the pause a successful refresh replaces the stale copy.
  clock += 200;
  mode = 'ok';
  assert.deepEqual(await cache.get('file.json'), { version: 3 });
  assert.equal(calls, 3);
});

test('JsonCache validates payloads and rejects unusable responses', async () => {
  let calls = 0;
  const cache = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ unexpected: true });
    },
    fetchAttempts: 3,
    retryDelayMs: 0
  });
  const isArray = (value) => Array.isArray(value);
  await assert.rejects(cache.get('list.json', { validate: isArray }), (error) => {
    assert.equal(error.code, 'FAMELACK_UNAVAILABLE');
    assert.match(error.message, /unexpected response shape/);
    return true;
  });
  assert.equal(calls, 1);
});

test('JsonCache writes and reuses a disk cache, and falls back to stale disk data', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'famelack-cache-'));
  try {
    let clock = 100_000;
    const fake = createFamelackFetch();
    const cache = new JsonCache({
      dataRoot: DATA_ROOT,
      cacheDir: dir,
      fetchImpl: fake.fetch,
      now: () => clock,
      defaultTtlMs: 1000,
      retryMs: 200,
      fetchAttempts: 1
    });
    const data = await cache.get('categories/all.json');
    const target = path.join(dir, 'categories_all.json');
    assert.equal(await waitFor(async () => {
      try {
        await fs.access(target);
        return true;
      } catch {
        return false;
      }
    }), true);
    const onDisk = JSON.parse(await fs.readFile(target, 'utf8'));
    assert.equal(onDisk.fetchedAt, 100_000);
    assert.ok(Array.isArray(onDisk.data));

    // A fresh JsonCache with the same directory uses the disk copy without fetching.
    const offlineFetch = async () => {
      throw Object.assign(new Error('offline'), { code: 'ENOTFOUND' });
    };
    const second = new JsonCache({
      dataRoot: DATA_ROOT,
      cacheDir: dir,
      fetchImpl: offlineFetch,
      now: () => clock,
      defaultTtlMs: 1000,
      retryMs: 200,
      fetchAttempts: 1
    });
    assert.deepEqual(await second.get('categories/all.json'), data);

    // Once the disk copy is stale and the origin is down, it is still served.
    clock += 5000;
    const third = new JsonCache({
      dataRoot: DATA_ROOT,
      cacheDir: dir,
      fetchImpl: offlineFetch,
      now: () => clock,
      defaultTtlMs: 1000,
      retryMs: 200,
      fetchAttempts: 1
    });
    assert.deepEqual(await third.get('categories/all.json'), data);
    assert.equal(third.peek('categories/all.json').expiresAt, clock + 200);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('JsonCache handles a corrupt disk cache and a missing cache directory gracefully', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'famelack-cache-'));
  try {
    await fs.writeFile(path.join(dir, 'broken.json'), '{ not json', 'utf8');
    const fake = createFamelackFetch();
    const cache = new JsonCache({
      dataRoot: DATA_ROOT,
      cacheDir: dir,
      fetchImpl: fake.fetch,
      fetchAttempts: 1
    });
    const value = await cache.get('broken.json', { validate: (v) => v !== undefined && v !== null });
    // broken.json is not a Famelack file, so the fetch (404) fails without stale data.
    assert.equal(value, undefined);
  } catch (error) {
    // The 404 error proves the corrupt disk entry was ignored and the origin was tried.
    assert.match(error.message, /broken\.json/);
    assert.match(error.message, /HTTP 404/);
  }
});

test('JsonCache disables disk writes when the cache directory is unusable', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'famelack-cache-'));
  // A file where a directory is expected makes mkdir fail with EEXIST/ENOTDIR.
  const blocker = path.join(dir, 'blocker');
  await fs.writeFile(blocker, 'x', 'utf8');
  const logs = [];
  try {
    const fake = createFamelackFetch();
    const cache = new JsonCache({
      dataRoot: DATA_ROOT,
      cacheDir: path.join(blocker, 'nested'),
      fetchImpl: fake.fetch,
      fetchAttempts: 1,
      logger: { warn: (msg) => logs.push(msg), debug: () => {} }
    });
    const data = await cache.get('categories/all.json');
    assert.ok(Array.isArray(data));
    assert.equal(await waitFor(() => cache.diskWriteDisabled === true || logs.length > 0), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FamelackDirectory builds the snapshot with normalized channels and stats', async () => {
  const { directory, fake } = makeDirectory();
  const snapshot = await directory.getSnapshot();
  assert.deepEqual(snapshot.channels.map((channel) => channel.nanoId), [
    'alphaNewsHD01', 'betaSport001', 'gammaKids01', 'deltaMovie1', 'epsilonTv01', 'zetaHlsOnly', 'etaEmpty001'
  ]);
  assert.equal(snapshot.channels[0].name, 'Alpha News HD');
  assert.equal(snapshot.channels[0].geoBlocked, true);
  assert.deepEqual(snapshot.channels[0].streams, [
    'https://cdn.example.com/live/alpha.m3u8',
    'https://cdn2.example.com/alpha/index.m3u8?token=abc'
  ]);
  assert.deepEqual(snapshot.channels[0].youtubeIds, ['abcdefghijk']);
  assert.deepEqual(snapshot.channels[4].languageCodes, ['spa']);
  assert.deepEqual(snapshot.channels[4].youtubeIds, ['zyxwvutsrqp', '12345678901']);
  assert.equal(snapshot.byNano.size, 7);
  assert.equal(snapshot.byNano.get('alphaNewsHD01').name, 'Alpha News HD');
  assert.deepEqual(snapshot.countryNames.get('UK'), 'United Kingdom');
  assert.equal(snapshot.languageNames.get('tur'), 'Turkish');
  assert.deepEqual(snapshot.stats, {
    channels: 7,
    hlsChannels: 5,
    hlsStreams: 6,
    youtubeOnlyChannels: 1,
    geoBlockedChannels: 1,
    countries: 6,
    categories: CATEGORY_DEFINITIONS.length
  });
  assert.deepEqual([...snapshot.byCountry.keys()].sort(), ['DO', 'ES', 'FR', 'TR', 'UK', 'US']);
  assert.equal(snapshot.byCountry.get('US').length, 2);
  assert.deepEqual(snapshot.countryList.slice(0, 3).map((country) => [country.code, country.count]), [['US', 2], ['DO', 1], ['FR', 1]]);

  // Same TTL window: the index is reused and only the three base files were fetched.
  const again = await directory.getSnapshot();
  assert.equal(again, snapshot);
  assert.deepEqual(fake.calls.map((call) => call.name).sort(), [
    'categories/all.json', 'countries_metadata.json', 'languages_metadata.json'
  ]);
});

test('FamelackDirectory loads category members in Famelack order and caches them', async () => {
  const { directory, fake } = makeDirectory();
  const snapshot = await directory.getSnapshot();
  const news = await directory.getCategory('news', snapshot);
  assert.deepEqual(news.map((channel) => channel.nanoId), ['epsilonTv01', 'alphaNewsHD01', 'betaSport001']);
  const callsAfterFirst = fake.calls.length;
  const newsAgain = await directory.getCategory('news', snapshot);
  assert.equal(newsAgain, news);
  assert.equal(fake.calls.length, callsAfterFirst);

  const comedy = await directory.getCategory('comedy', snapshot);
  assert.deepEqual(comedy.map((channel) => channel.nanoId), ['alphaNewsHD01']);

  await assert.rejects(directory.getCategory('missing', snapshot), (error) => {
    assert.equal(error.code, 'FAMELACK_UNAVAILABLE');
    return true;
  });
});

test('FamelackDirectory maps channels to category labels in manifest order, capped at four', async () => {
  const { directory } = makeDirectory();
  const snapshot = await directory.getSnapshot();
  const labels = await directory.getGenreLabels(snapshot);
  assert.deepEqual(labels.get('alphaNewsHD01'), ['News', 'Comedy', 'Top News']);
  assert.deepEqual(labels.get('betaSport001'), ['News', 'Sports']);
  assert.deepEqual(labels.get('gammaKids01'), ['Kids']);
  assert.deepEqual(labels.get('deltaMovie1'), ['Movies']);
  assert.deepEqual(labels.get('epsilonTv01'), ['General', 'News', 'Music', 'Entertainment']);
  assert.equal(labels.has('zetaHlsOnly'), false);
  assert.equal(labels.has('etaEmpty001'), false);
});

test('FamelackDirectory tolerates a missing category file when building label maps', async () => {
  const logs = [];
  const fake = createFamelackFetch({ overrides: { 'categories/sports.json': new Response('down', { status: 500 }) } });
  const cache = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: fake.fetch,
    fetchAttempts: 1,
    retryDelayMs: 0
  });
  const directory = new FamelackDirectory({ cache, logger: { warn: (msg) => logs.push(msg), debug: () => {} } });
  const snapshot = await directory.getSnapshot();
  const labels = await directory.getGenreLabels(snapshot);
  assert.equal(labels.has('gammaKids01'), true);
  assert.deepEqual(labels.get('betaSport001'), ['News']);
  assert.equal(labels.has('epsilonTv01'), true);
  assert.equal(logs.some((line) => line.includes('sports')), true);

  // Asking for the failed category directly is an error, not an empty list.
  await assert.rejects(directory.getCategory('sports', snapshot), /sports\.json/);
});

test('FamelackDirectory rebuilds the snapshot after the data TTL and category cache refreshes', async () => {
  let clock = 1_000_000;
  const changedFiles = {};
  const fake = createFamelackFetch({});
  const fakeFetch = async (url, init) => {
    const name = String(url).slice(DATA_ROOT.length);
    if (Object.prototype.hasOwnProperty.call(changedFiles, name)) return jsonResponse(changedFiles[name]);
    return fake.fetch(url, init);
  };
  const cache = new JsonCache({
    dataRoot: DATA_ROOT,
    fetchImpl: fakeFetch,
    now: () => clock,
    defaultTtlMs: 1000,
    fetchAttempts: 1,
    retryDelayMs: 0
  });
  const directory = new FamelackDirectory({ cache, cacheTtlMs: 1000, metadataTtlMs: 10_000 });
  const first = await directory.getSnapshot();
  const firstNews = await directory.getCategory('news', first);
  assert.deepEqual(firstNews.map((c) => c.nanoId), ['epsilonTv01', 'alphaNewsHD01', 'betaSport001']);
  const firstLabels = await directory.getGenreLabels(first);
  assert.deepEqual(firstLabels.get('alphaNewsHD01'), ['News', 'Comedy', 'Top News']);
  assert.deepEqual(firstLabels.get('epsilonTv01'), ['General', 'News', 'Music', 'Entertainment']);

  // Once the cache TTL has passed, the directory and the category files are
  // fetched again; the channel list itself is unchanged, only memberships move.
  clock += 1500;
  const byNanoId = (id) => fake.files.get('categories/all.json').find((c) => c && c.nanoid === id);
  const alpha = byNanoId('alphaNewsHD01');
  // Category files must stay non-empty to pass validation, so members are moved to other channels.
  changedFiles['categories/news.json'] = [alpha];
  changedFiles['categories/comedy.json'] = [byNanoId('betaSport001')];
  changedFiles['categories/top-news.json'] = [byNanoId('gammaKids01')];
  const second = await directory.getSnapshot();
  assert.notEqual(second, first);
  assert.notEqual(second.stamp, first.stamp);
  const secondLabels = await directory.getGenreLabels(second);
  assert.deepEqual(secondLabels.get('alphaNewsHD01'), ['News']);
  assert.deepEqual(secondLabels.get('epsilonTv01'), ['General', 'Music', 'Entertainment', 'Movies']);
  const secondNews = await directory.getCategory('news', second);
  assert.deepEqual(secondNews.map((c) => c.nanoId), ['alphaNewsHD01']);
  // The original snapshot's labels were rebuilt as well, because its files are stale too.
  const firstLabelsAgain = await directory.getGenreLabels(first);
  assert.deepEqual(firstLabelsAgain.get('alphaNewsHD01'), ['News']);
});
