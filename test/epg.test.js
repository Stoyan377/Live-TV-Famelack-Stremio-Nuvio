import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  EpgService,
  DEFAULT_EPG_BASE_URL,
  DAY_MS,
  utcDayStart,
  parseGuideDate
} from '../src/epg.js';
import { EPG_GUIDES, EPG_FILES_BASE, EPG_SOURCE_URL, epgGuideForCode, epgGuideForFile } from '../src/epg-guides.js';
import { loadConfig } from '../src/config.js';
import {
  FIXED_NOW,
  FIXED_DAY_START,
  HOUR_MS,
  MINUTE_MS,
  fixedSnapshot,
  fixedGuideXml,
  createEpgFetch,
  buildXmltv,
  gzipXml
} from '../test-support/epg.js';

const CHANNEL = Object.fromEntries([...fixedSnapshot().byCountry.values()].flat().map((channel) => [channel.nanoId, channel]));
const USER_AGENT = 'FamelackTVAddon/1.0';

test('Open-EPG guide table covers the expected countries with unique frozen entries', () => {
  assert.equal(EPG_SOURCE_URL, 'https://www.open-epg.com/app/guides.php');
  assert.equal(EPG_FILES_BASE, 'https://www.open-epg.com/files/');
  assert.equal(EPG_GUIDES.length, 106);
  assert.equal(Object.isFrozen(EPG_GUIDES), true);

  const codes = new Set();
  const files = new Set();
  for (const guide of EPG_GUIDES) {
    assert.deepEqual(Object.keys(guide), ['code', 'slug', 'file', 'name']);
    assert.match(guide.code, /^[A-Z]{2}$/);
    assert.match(guide.slug, /^[a-z ]+$/);
    assert.match(guide.file, /^[a-z0-9]+$/);
    assert.equal(guide.file, guide.slug.replace(/\s+/g, ''));
    assert.ok(guide.name.length > 0);
    assert.equal(Object.isFrozen(guide), true);
    codes.add(guide.code);
    files.add(guide.file);
  }
  assert.equal(codes.size, EPG_GUIDES.length);
  assert.equal(files.size, EPG_GUIDES.length);

  const expected = { BG: 'bulgaria', DE: 'germany', ES: 'spain', FR: 'france', TR: 'turkey', US: 'unitedstates', UK: 'unitedkingdom' };
  for (const [code, file] of Object.entries(expected)) {
    assert.equal(epgGuideForCode(code)?.file, file);
    assert.equal(epgGuideForCode(code.toLowerCase())?.code, code);
    assert.equal(epgGuideForFile(file)?.code, code);
  }
  assert.equal(epgGuideForCode(' XX '), null);
  assert.equal(epgGuideForCode(''), null);
  assert.equal(epgGuideForCode(null), null);
  assert.equal(epgGuideForFile('bulgaria.xml'), null);
  assert.equal(epgGuideForFile(''), null);
});

test('utcDayStart and parseGuideDate work in UTC and reject impossible dates', () => {
  assert.equal(utcDayStart(Date.UTC(2026, 11, 26, 23, 59, 59, 999)), FIXED_DAY_START);
  assert.equal(utcDayStart(FIXED_DAY_START), FIXED_DAY_START);
  assert.equal(utcDayStart(0), 0);

  assert.equal(parseGuideDate('2026-12-26'), FIXED_DAY_START);
  assert.equal(parseGuideDate(' 2026-12-26 '), FIXED_DAY_START);
  assert.equal(parseGuideDate('2024-02-29'), Date.UTC(2024, 1, 29));

  for (const bad of ['', '   ', null, undefined, 'today', '2026-2-6', '2026-12-26T00:00:00Z', '2026-13-01', '2026-00-10', '2026-02-29', '2026-02-30', '2026-04-31', '0000-01-01']) {
    assert.equal(parseGuideDate(bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test('loadConfig defaults EPG to on with Open-EPG and a sibling cache directory', () => {
  assert.equal(DEFAULT_EPG_BASE_URL, 'https://www.open-epg.com/');
  const config = loadConfig({});
  assert.equal(config.epg, true);
  assert.equal(config.epgBaseUrl, 'https://www.open-epg.com/');
  assert.equal(config.cacheDir, path.resolve(process.cwd(), '.cache', 'famelack'));
  assert.equal(config.epgCacheDir, path.resolve(process.cwd(), '.cache', 'open-epg'));
  assert.equal(config.epgTtlMs, 12 * HOUR_MS);
  assert.equal(config.epgTimeoutMs, 120_000);
  assert.equal(config.epgWaitMs, 20_000);
  assert.equal(config.epgRetryMs, 300_000);
});

test('loadConfig parses EPG switches, URLs, timings and cache locations', () => {
  for (const off of ['0', 'false', 'no', 'off', 'OFF', ' off ']) {
    assert.equal(loadConfig({ EPG: off }).epg, false, `EPG=${off}`);
  }
  for (const on of ['1', 'true', 'yes', 'on', 'maybe', '']) {
    assert.equal(loadConfig({ EPG: on }).epg, true, `EPG=${on}`);
  }

  const base = path.resolve('/tmp/famelack-config-tests');
  const custom = loadConfig({
    CACHE_DIR: path.join(base, 'famelack'),
    EPG_BASE_URL: 'https://mirror.example/epg',
    EPG_TTL_MS: '60000',
    EPG_TIMEOUT_MS: '5000',
    EPG_WAIT_MS: '0',
    EPG_RETRY_MS: '7000'
  });
  assert.equal(custom.cacheDir, path.join(base, 'famelack'));
  assert.equal(custom.epgCacheDir, path.join(base, 'open-epg'));
  assert.equal(custom.epgBaseUrl, 'https://mirror.example/epg/');
  assert.equal(custom.epgTtlMs, 60_000);
  assert.equal(custom.epgTimeoutMs, 5000);
  assert.equal(custom.epgWaitMs, 0);
  assert.equal(custom.epgRetryMs, 7000);

  const ownCache = loadConfig({
    CACHE_DIR: path.join(base, 'famelack'),
    EPG_CACHE_DIR: path.join(base, 'guides')
  });
  assert.equal(ownCache.epgCacheDir, path.join(base, 'guides'));
  assert.equal(loadConfig({ EPG_CACHE_DIR: '' }).epgCacheDir, null);

  const noDisk = loadConfig({
    DISABLE_DISK_CACHE: '1',
    CACHE_DIR: path.join(base, 'famelack'),
    EPG_CACHE_DIR: path.join(base, 'guides')
  });
  assert.equal(noDisk.cacheDir, null);
  assert.equal(noDisk.epgCacheDir, null);

  for (const badUrl of ['', 'ftp://mirror.example/', 'not a url', 'https://mirror.example/x?token=1', 'https://user:pass@mirror.example/']) {
    assert.equal(loadConfig({ EPG_BASE_URL: badUrl }).epgBaseUrl, 'https://www.open-epg.com/', `EPG_BASE_URL=${badUrl}`);
  }

  assert.equal(loadConfig({ EPG_TTL_MS: 'garbage' }).epgTtlMs, 12 * HOUR_MS);
  assert.equal(loadConfig({ EPG_TTL_MS: '100' }).epgTtlMs, 1000);
  assert.equal(loadConfig({ EPG_WAIT_MS: '-5' }).epgWaitMs, 0);
  assert.equal(loadConfig({ EPG_WAIT_MS: '999999' }).epgWaitMs, 110_000);
  assert.equal(loadConfig({ EPG_TIMEOUT_MS: '10' }).epgTimeoutMs, 500);
  assert.equal(loadConfig({ EPG_TIMEOUT_MS: '9999999' }).epgTimeoutMs, 600_000);
  assert.equal(loadConfig({ EPG_RETRY_MS: '10' }).epgRetryMs, 1000);
});

test('EpgService needs a fetch implementation and normalises its base URL', () => {
  assert.throws(() => new EpgService({ fetchImpl: null }), TypeError);
  const guide = createEpgFetch({});
  assert.equal(new EpgService({ fetchImpl: guide.fetchImpl }).urlFor('bulgaria'), 'https://www.open-epg.com/files/bulgaria.xml.gz');
  assert.equal(new EpgService({ baseUrl: 'https://epg.test', fetchImpl: guide.fetchImpl }).urlFor('bulgaria'), 'https://epg.test/files/bulgaria.xml.gz');
  assert.equal(new EpgService({ baseUrl: 'https://mirror.test/open-epg', fetchImpl: guide.fetchImpl }).urlFor('bulgaria'), 'https://mirror.test/open-epg/files/bulgaria.xml.gz');
});

test('EpgService loads a country guide on demand and serves programme videos by day and near-window', async () => {
  const guide = createEpgFetch({ bulgaria: { body: gzipXml(fixedGuideXml()), etag: '"bulgaria-v1"' } });
  const service = new EpgService({
    baseUrl: 'https://epg.test',
    fetchImpl: guide.fetchImpl,
    now: () => FIXED_NOW,
    waitMs: 1000
  });
  const snapshot = fixedSnapshot();

  // Nothing is fetched until a guide request needs a country.
  assert.deepEqual(service.videosForDay(CHANNEL.bnt1, FIXED_DAY_START), []);
  assert.deepEqual(service.stats(), {
    enabled: true,
    source: EPG_SOURCE_URL,
    guidesLoaded: 0,
    guidesLoading: 0,
    guidesFailed: 0,
    programmes: 0,
    lastUpdatedAt: null
  });
  assert.equal(guide.calls.length, 0);

  await service.ensureCountries(['BG', 'bg', 'BG'], snapshot);
  assert.equal(guide.calls.length, 1);
  const [call] = guide.calls;
  assert.equal(call.url, 'https://epg.test/files/bulgaria.xml.gz');
  assert.equal(call.init.redirect, 'follow');
  assert.ok(call.init.signal instanceof AbortSignal);
  assert.match(call.headers.accept, /application\/gzip/);
  assert.equal(call.headers['user-agent'], USER_AGENT);
  assert.equal(call.headers['if-none-match'], undefined);
  assert.equal(call.headers['if-modified-since'], undefined);

  const state = service.entries.get('bulgaria');
  assert.equal(state.status, 'ready');
  assert.equal(state.fetches, 1);
  assert.equal(state.channelCount, 5);
  assert.equal(state.programmeCount, 8);
  assert.equal(state.etag, '"bulgaria-v1"');
  assert.equal(state.lastModified, 'Fri, 25 Dec 2026 06:32:03 GMT');
  assert.equal(state.fetchedAt, FIXED_NOW);
  assert.equal(state.expiresAt, FIXED_NOW + 12 * HOUR_MS);
  assert.equal(state.error, null);
  assert.deepEqual(Object.keys(state.channels).sort(), ['bnt1', 'bnt3', 'tiankov']);
  assert.equal(state.channels.bnt1.length, 6);
  assert.deepEqual(state.channels.bnt1.map((tuple) => tuple[2]), [
    'Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary', 'Tomorrow'
  ]);

  const titlesForDay = (channel, dayStart) => service.videosForDay(channel, dayStart).map((video) => video.title);
  assert.deepEqual(titlesForDay(CHANNEL.bnt1, FIXED_DAY_START), ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary']);
  assert.deepEqual(titlesForDay(CHANNEL.bnt1, FIXED_DAY_START - DAY_MS), ['Crosses midnight']);
  assert.deepEqual(titlesForDay(CHANNEL.bnt1, FIXED_DAY_START + DAY_MS), ['End boundary', 'Tomorrow']);
  assert.deepEqual(titlesForDay(CHANNEL.bnt3, FIXED_DAY_START), ['Спорт']);
  assert.deepEqual(titlesForDay(CHANNEL.tiankov, FIXED_DAY_START), ['Ориент']);
  assert.deepEqual(titlesForDay(CHANNEL.magic, FIXED_DAY_START), []);
  assert.deepEqual(titlesForDay(CHANNEL.zz1, FIXED_DAY_START), []);
  assert.deepEqual(titlesForDay({ nanoId: 'ghost', name: 'Ghost', country: 'BG', id: 'famelack:ghost' }, FIXED_DAY_START), []);

  const today = service.videosForDay(CHANNEL.bnt1, FIXED_DAY_START);
  const newsStart = new Date(FIXED_DAY_START + HOUR_MS).toISOString();
  const newsStop = new Date(FIXED_DAY_START + HOUR_MS + 30 * MINUTE_MS).toISOString();
  assert.deepEqual(today[0], {
    id: 'famelack:bnt1:epg:2026-12-25T23:30:00.000Z',
    title: 'Crosses midnight',
    released: '2026-12-25T23:30:00.000Z',
    startTime: '2026-12-25T23:30:00.000Z',
    endTime: '2026-12-26T00:30:00.000Z',
    thumbnail: 'https://img.example/bnt1-guide.png'
  });
  assert.equal('overview' in today[0], false);
  assert.equal('genres' in today[0], false);
  assert.deepEqual(today[1], {
    id: `famelack:bnt1:epg:${newsStart}`,
    title: 'Новини',
    released: newsStart,
    startTime: newsStart,
    endTime: newsStop,
    overview: 'Новинарска емисия',
    genres: ['Новини', 'News', 'Общество', 'Спорт'],
    thumbnail: 'https://img.example/news.png'
  });
  assert.equal(today[2].title, 'Long');
  assert.equal(today[2].endTime, new Date(FIXED_DAY_START + 10 * HOUR_MS).toISOString());
  assert.equal(today[2].thumbnail, 'https://img.example/bnt1-guide.png');
  assert.equal(service.videosForDay(CHANNEL.bnt3, FIXED_DAY_START)[0].thumbnail, 'https://img.example/bnt3.png');
  assert.equal(service.videosForDay(CHANNEL.tiankov, FIXED_DAY_START)[0].thumbnail, 'https://img.example/tyankov.png');

  assert.deepEqual(service.videosNear(CHANNEL.bnt1, FIXED_NOW).map((video) => video.title), ['Вечерна', 'End boundary']);
  assert.deepEqual(service.videosNear(CHANNEL.bnt1).map((video) => video.title), ['Вечерна', 'End boundary']);
  assert.deepEqual(service.videosNear(CHANNEL.bnt3, FIXED_NOW).map((video) => video.title), ['Спорт']);
  assert.deepEqual(service.videosNear(CHANNEL.tiankov, FIXED_NOW).map((video) => video.title), ['Ориент']);
  assert.deepEqual(service.videosNear(CHANNEL.magic, FIXED_NOW), []);

  assert.deepEqual(
    service.videosForChannel(CHANNEL.bnt1, { from: 0, to: Number.MAX_SAFE_INTEGER, limit: 2 }).map((video) => video.title),
    ['Crosses midnight', 'Новини']
  );
  assert.equal(service.videosForChannel(CHANNEL.bnt1, { from: FIXED_DAY_START, to: FIXED_DAY_START + DAY_MS, limit: 1 }).length, 1);

  assert.deepEqual(service.stats(), {
    enabled: true,
    source: EPG_SOURCE_URL,
    guidesLoaded: 1,
    guidesLoading: 0,
    guidesFailed: 0,
    programmes: 8,
    lastUpdatedAt: '2026-12-26T12:00:00.000Z'
  });

  // A second request inside the TTL reuses the loaded guide.
  await service.ensureCountries(['BG'], snapshot);
  assert.equal(guide.calls.length, 1);
});

test('EpgService parses plain XML responses and gzip bodies streamed in chunks', async () => {
  const xml = buildXmltv({
    channels: [{ id: 'DasErste.de', names: ['Das Erste.de'] }],
    programmes: [{
      channel: 'DasErste.de',
      start: FIXED_DAY_START + HOUR_MS,
      stop: FIXED_DAY_START + 2 * HOUR_MS,
      title: 'Tagesschau'
    }]
  });
  const snapshot = { byCountry: new Map([['DE', [{ nanoId: 'ard', name: 'Das Erste HD', country: 'DE', id: 'famelack:ard' }]]]) };
  const ard = snapshot.byCountry.get('DE')[0];

  const plainGuide = createEpgFetch({
    germany: { body: xml, contentType: 'application/xml', etag: null, lastModified: null }
  });
  const plainService = new EpgService({ baseUrl: 'https://epg.test/', fetchImpl: plainGuide.fetchImpl, now: () => FIXED_NOW });
  await plainService.ensureCountries(['DE'], snapshot);
  assert.equal(plainGuide.calls.length, 1);
  assert.equal(plainService.entries.get('germany').status, 'ready');
  assert.equal(plainService.entries.get('germany').channelCount, 1);
  assert.deepEqual(plainService.videosForDay(ard, FIXED_DAY_START).map((video) => video.title), ['Tagesschau']);

  const compressed = gzipSync(Buffer.from(xml, 'utf8'));
  const streamGuide = createEpgFetch({
    germany: () => {
      const body = new ReadableStream({
        start(controller) {
          for (let at = 0; at < compressed.length; at += 8) controller.enqueue(compressed.subarray(at, at + 8));
          controller.close();
        }
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'application/gzip', etag: '"germany-stream"' }
      });
    }
  });
  const streamService = new EpgService({ baseUrl: 'https://epg.test/', fetchImpl: streamGuide.fetchImpl, now: () => FIXED_NOW });
  await streamService.ensureCountries(['DE'], snapshot);
  const streamState = streamService.entries.get('germany');
  assert.equal(streamState.status, 'ready');
  assert.equal(streamState.etag, '"germany-stream"');
  assert.equal(streamState.channelCount, 1);
  assert.equal(streamState.programmeCount, 1);
  assert.deepEqual(streamService.videosForDay(ard, FIXED_DAY_START).map((video) => video.title), ['Tagesschau']);
});

test('EpgService records failures for empty, missing and unknown guides without fetching nothing', async () => {
  const emptyGuide = createEpgFetch({ bulgaria: () => new Response(null, { status: 200 }) });
  const emptyService = new EpgService({ fetchImpl: emptyGuide.fetchImpl, now: () => FIXED_NOW, retryMs: 60_000 });
  await emptyService.ensureCountries(['BG'], fixedSnapshot());
  assert.equal(emptyGuide.calls.length, 1);
  const emptyState = emptyService.entries.get('bulgaria');
  assert.equal(emptyState.status, 'error');
  assert.equal(emptyState.channels, null);
  assert.equal(emptyState.error, 'empty response body');
  assert.equal(emptyState.retryAt, FIXED_NOW + 60_000);
  assert.deepEqual(emptyService.videosForDay(CHANNEL.bnt1, FIXED_DAY_START), []);
  assert.deepEqual(emptyService.stats(), {
    enabled: true,
    source: EPG_SOURCE_URL,
    guidesLoaded: 0,
    guidesLoading: 0,
    guidesFailed: 1,
    programmes: 0,
    lastUpdatedAt: null
  });

  const missingGuide = createEpgFetch({});
  const missingService = new EpgService({ fetchImpl: missingGuide.fetchImpl, now: () => FIXED_NOW });
  await missingService.ensureCountries(['BG'], fixedSnapshot());
  const missingState = missingService.entries.get('bulgaria');
  assert.equal(missingState.status, 'error');
  assert.match(missingState.error, /^HTTP 404 from https:\/\/www\.open-epg\.com\/files\/bulgaria\.xml\.gz$/);
  assert.equal(missingService.stats().guidesFailed, 1);

  const guide = createEpgFetch({ bulgaria: { body: gzipXml(fixedGuideXml()) } });
  const service = new EpgService({ fetchImpl: guide.fetchImpl, now: () => FIXED_NOW });
  assert.deepEqual(service.startCountries(['ZZ', 'XX', '', null, undefined], fixedSnapshot()), []);
  assert.deepEqual(service.startCountries(['ZZ'], { byCountry: new Map() }), []);
  assert.deepEqual(service.startCountries(['ZZ'], null), []);
  assert.deepEqual(service.startCountries(null, fixedSnapshot()), []);
  // BG has a guide, but this snapshot lists no Famelack channels for it.
  assert.deepEqual(service.startCountries(['BG'], { byCountry: new Map() }), []);
  assert.deepEqual(service.startCountries(['BG'], { byCountry: new Map([['BG', []]]) }), []);
  await service.ensureCountries(['ZZ', 'XX'], fixedSnapshot());
  assert.equal(guide.calls.length, 0);
  assert.deepEqual(service.stats(), {
    enabled: true,
    source: EPG_SOURCE_URL,
    guidesLoaded: 0,
    guidesLoading: 0,
    guidesFailed: 0,
    programmes: 0,
    lastUpdatedAt: null
  });
});
