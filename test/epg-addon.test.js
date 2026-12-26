import test from 'node:test';
import assert from 'node:assert/strict';
import { Addon, CATALOG_BULGARIA, CATALOG_LIVE, CATALOG_COUNTRIES } from '../src/addon.js';
import { EpgService, utcDayStart } from '../src/epg.js';
import { FamelackDirectory, JsonCache } from '../src/famelack.js';
import { createFamelackFetch, testConfig } from '../test-support/fixtures.js';
import { FIXED_NOW, FIXED_DAY_START, fixedGuideXml, HOUR_MS } from '../test-support/epg.js';

const BASE = 'https://addon.example.test';
const NOOP_LOGGER = { error() {}, warn() {}, info() {}, debug() {} };

// Same channels as the fixed EPG fixture (fixedSnapshot) plus category files, so the
// real FamelackDirectory, EpgService and Addon work together on a deterministic clock.
const CHANNELS = [
  {
    nanoid: 'bnt1',
    name: 'BNT 1',
    country: 'BG',
    languages: ['bul'],
    sources: { streams: ['https://cdn.example.com/bnt1.m3u8'] }
  },
  {
    nanoid: 'bnt3',
    name: 'BNT 3',
    country: 'BG',
    languages: ['bul'],
    sources: { streams: ['https://cdn.example.com/bnt3.m3u8'] }
  },
  {
    nanoid: 'tiankov',
    name: 'Tiankov Orient Folk',
    country: 'BG',
    languages: ['bul'],
    sources: { youtube: ['https://www.youtube.com/live/orient12345'] }
  },
  {
    nanoid: 'magic',
    name: 'Magic TV',
    country: 'BG',
    languages: ['bul'],
    sources: { streams: ['https://cdn.example.com/magic.m3u8'] }
  },
  {
    nanoid: 'zz01',
    name: 'No Guide TV',
    country: 'ZZ',
    languages: [],
    sources: { streams: ['https://cdn.example.com/zz01.m3u8'] }
  }
];
const COUNTRIES = {
  BG: { country: 'Bulgaria', region: 'Europe' },
  ZZ: { country: 'Zzzland', region: 'Nowhere' }
};
const LANGUAGES = { bul: { name: 'Bulgarian' } };
// Labels come from CATEGORY_DEFINITIONS order: bnt3 -> General, News; bnt1 -> News, Top News; tiankov -> Music.
const CATEGORIES = {
  general: ['bnt3'],
  news: ['bnt1', 'bnt3'],
  'top-news': ['bnt1'],
  music: ['tiankov']
};
const DIRECTORY = { channels: CHANNELS, countries: COUNTRIES, languages: LANGUAGES, categories: CATEGORIES };

const epgCalls = (fake) => fake.calls.filter((call) => call.name.startsWith('epg:'));

function makeAddon({
  epg = true,
  epgFiles = { bulgaria: fixedGuideXml() },
  overrides = {},
  waitMs = 2000,
  retryMs = 60_000,
  now = () => FIXED_NOW
} = {}) {
  const fake = createFamelackFetch({ directory: DIRECTORY, epgFiles, overrides });
  const config = testConfig({ epg, epgWaitMs: waitMs, epgRetryMs: retryMs });
  const cache = new JsonCache({
    dataRoot: config.dataRoot,
    fetchImpl: fake.fetch,
    defaultTtlMs: config.cacheTtlMs,
    logger: NOOP_LOGGER
  });
  const directory = new FamelackDirectory({ cache, logger: NOOP_LOGGER });
  const service = epg
    ? new EpgService({
      baseUrl: config.epgBaseUrl,
      fetchImpl: fake.fetch,
      now,
      waitMs,
      retryMs,
      logger: NOOP_LOGGER
    })
    : null;
  const addon = new Addon({ directory, artwork: {}, epg: service, now, logger: NOOP_LOGGER });
  return { addon, directory, epg: service, fake };
}

const titles = (videos) => videos.map((video) => video.title);

test('with EPG enabled the manifest advertises epgProvider and date extras on every catalog', () => {
  const { addon } = makeAddon();
  const manifest = addon.manifest(BASE);

  assert.deepEqual(manifest.behaviorHints, { epgProvider: true });
  assert.match(manifest.description, /Bulgarian TV/);
  assert.match(manifest.description, /Open-EPG/);
  assert.match(manifest.description, /Programme guide \(EPG\)/);
  assert.ok(manifest.description.length < 1500);

  assert.deepEqual(manifest.catalogs.map((catalog) => catalog.id), [CATALOG_BULGARIA, CATALOG_LIVE, CATALOG_COUNTRIES]);
  for (const catalog of manifest.catalogs) {
    assert.equal(catalog.extraSupported.at(-1), 'date');
    assert.equal(catalog.extraSupported.filter((name) => name === 'date').length, 1);
    assert.deepEqual(catalog.extra.at(-1), { name: 'date' });
    assert.equal(catalog.extra.filter((entry) => entry.name === 'date').length, 1);
  }
  assert.deepEqual(manifest.catalogs[0].extraSupported, ['search', 'skip', 'limit', 'date']);
  assert.deepEqual(manifest.catalogs[1].extraSupported, ['genre', 'search', 'skip', 'limit', 'date']);
  assert.deepEqual(manifest.catalogs[2].extraSupported, ['genre', 'skip', 'limit', 'date']);
  // The date extra has no options and "limit" stays option-less for Stremio's UI.
  assert.deepEqual(manifest.catalogs[0].extra, [
    { name: 'search' }, { name: 'skip' }, { name: 'limit' }, { name: 'date' }
  ]);
  assert.deepEqual(manifest.catalogs[1].extra[0].name, 'genre');
  assert.deepEqual(manifest.catalogs[1].extra.find((entry) => entry.name === 'limit'), { name: 'limit' });
  assert.equal('genres' in manifest.catalogs[0], false);

  const off = makeAddon({ epg: false }).addon.manifest(BASE);
  assert.equal('behaviorHints' in off, false);
  assert.match(off.description, /No EPG \/ programme guide\.$/);
  for (const catalog of off.catalogs) {
    assert.equal(catalog.extraSupported.includes('date'), false);
    assert.equal(catalog.extra.some((entry) => entry.name === 'date'), false);
  }
});

test('Bulgarian TV catalog serves previews and never fetches guides for missing, empty or blank dates', async () => {
  const { addon, epg, fake } = makeAddon();
  const previews = [
    {
      id: 'famelack:bnt1',
      type: 'tv',
      name: 'BNT 1',
      poster: `${BASE}/poster/bnt1.png`,
      posterShape: 'square',
      genres: ['News', 'Top News'],
      releaseInfo: 'LIVE',
      description: 'Bulgaria · Bulgarian'
    },
    {
      id: 'famelack:bnt3',
      type: 'tv',
      name: 'BNT 3',
      poster: `${BASE}/poster/bnt3.png`,
      posterShape: 'square',
      genres: ['General', 'News'],
      releaseInfo: 'LIVE',
      description: 'Bulgaria · Bulgarian'
    },
    {
      id: 'famelack:tiankov',
      type: 'tv',
      name: 'Tiankov Orient Folk',
      poster: `${BASE}/poster/tiankov.png`,
      posterShape: 'square',
      genres: ['Music'],
      releaseInfo: 'LIVE',
      description: 'Bulgaria · Bulgarian'
    },
    {
      id: 'famelack:magic',
      type: 'tv',
      name: 'Magic TV',
      poster: `${BASE}/poster/magic.png`,
      posterShape: 'square',
      genres: ['Other'],
      releaseInfo: 'LIVE',
      description: 'Bulgaria · Bulgarian'
    }
  ];

  const plain = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: {}, baseUrl: BASE });
  assert.deepEqual(Object.keys(plain), ['metas']);
  assert.deepEqual(plain.metas, previews);

  for (const extras of [{ date: '' }, { date: '   ' }, { date: '\t\n' }]) {
    const result = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras, baseUrl: BASE });
    assert.deepEqual(Object.keys(result), ['metas'], JSON.stringify(extras));
    assert.deepEqual(result.metas, previews, JSON.stringify(extras));
  }

  // Search and paging narrow the previews without loading a guide.
  const searched = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: { search: 'bnt', date: ' ' }, baseUrl: BASE });
  assert.deepEqual(Object.keys(searched), ['metas']);
  assert.deepEqual(searched.metas.map((meta) => meta.id), ['famelack:bnt1', 'famelack:bnt3']);
  const paged = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: { skip: '1', limit: '1', date: '' }, baseUrl: BASE });
  assert.deepEqual(paged.metas.map((meta) => meta.id), ['famelack:bnt3']);

  assert.equal(epgCalls(fake).length, 0);
  assert.equal(epg.stats().guidesLoaded, 0);
});

test('Bulgarian TV guide rows are full metas with category genres and matched programmes', async () => {
  const { addon, epg, fake } = makeAddon();
  const result = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: { date: '2026-12-26' }, baseUrl: BASE });

  assert.deepEqual(Object.keys(result).sort(), ['cacheMaxAge', 'metasDetailed']);
  assert.equal('metas' in result, false);
  assert.equal(result.cacheMaxAge, 300);
  assert.deepEqual(epgCalls(fake).map((call) => call.name), ['epg:bulgaria.xml.gz']);
  assert.equal(epgCalls(fake)[0].url, 'https://epg.example.test/files/bulgaria.xml.gz');

  const rows = result.metasDetailed;
  assert.deepEqual(rows.map((meta) => meta.id), ['famelack:bnt1', 'famelack:bnt3', 'famelack:tiankov', 'famelack:magic']);
  for (const meta of rows) {
    assert.equal(meta.type, 'tv');
    assert.equal(meta.poster, `${BASE}/poster/${meta.id.slice('famelack:'.length)}.png`);
    assert.equal(meta.posterShape, 'square');
    assert.equal(meta.releaseInfo, 'LIVE');
    assert.equal(meta.country, 'Bulgaria');
    assert.equal(meta.language, 'Bulgarian');
    assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
    assert.equal('defaultVideoId' in meta, false);
    assert.ok(Array.isArray(meta.videos));
    assert.match(meta.description, /^Bulgaria · Bulgarian\n/);
  }

  const byId = new Map(rows.map((meta) => [meta.id, meta]));
  assert.deepEqual(byId.get('famelack:bnt1').genres, ['News', 'Top News']);
  assert.deepEqual(byId.get('famelack:bnt3').genres, ['General', 'News']);
  assert.deepEqual(byId.get('famelack:tiankov').genres, ['Music']);
  assert.deepEqual(byId.get('famelack:magic').genres, ['Other']);
  assert.match(byId.get('famelack:bnt1').description, /^Bulgaria · Bulgarian\n1 HLS stream\n/);
  assert.match(byId.get('famelack:tiankov').description, /^Bulgaria · Bulgarian\n1 YouTube source\n/);

  const newsStart = '2026-12-26T01:00:00.000Z';
  assert.deepEqual(titles(byId.get('famelack:bnt1').videos), ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary']);
  assert.equal(byId.get('famelack:bnt1').videos[0].thumbnail, 'https://img.example/bnt1-guide.png');
  assert.deepEqual(byId.get('famelack:bnt1').videos[1], {
    id: `famelack:bnt1:epg:${newsStart}`,
    title: 'Новини',
    released: newsStart,
    startTime: newsStart,
    endTime: '2026-12-26T01:30:00.000Z',
    overview: 'Новинарска емисия',
    genres: ['Новини', 'News', 'Общество', 'Спорт'],
    thumbnail: 'https://img.example/news.png'
  });
  assert.deepEqual(byId.get('famelack:bnt3').videos, [{
    id: `famelack:bnt3:epg:${new Date(FIXED_DAY_START + 10 * HOUR_MS).toISOString()}`,
    title: 'Спорт',
    released: '2026-12-26T10:00:00.000Z',
    startTime: '2026-12-26T10:00:00.000Z',
    endTime: '2026-12-26T11:00:00.000Z',
    thumbnail: 'https://img.example/bnt3.png'
  }]);
  assert.deepEqual(titles(byId.get('famelack:tiankov').videos), ['Ориент']);
  assert.equal(byId.get('famelack:tiankov').videos[0].thumbnail, 'https://img.example/tyankov.png');
  assert.deepEqual(byId.get('famelack:magic').videos, []);

  assert.deepEqual(epg.stats(), {
    enabled: true,
    source: 'https://www.open-epg.com/app/guides.php',
    guidesLoaded: 1,
    guidesLoading: 0,
    guidesFailed: 0,
    programmes: 8,
    lastUpdatedAt: '2026-12-26T12:00:00.000Z'
  });

  // The parsed guide is reused for the next guide request.
  const again = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: { date: '2026-12-26' }, baseUrl: BASE });
  assert.deepEqual(again, result);
  assert.equal(epgCalls(fake).length, 1);
});

test('guide requests use the requested UTC day and treat malformed dates as today', async () => {
  const { addon, fake } = makeAddon();
  const request = (date) => addon.catalog({
    type: 'tv',
    id: CATALOG_BULGARIA,
    extras: { date, limit: '1' },
    baseUrl: BASE
  });
  const bnt1Titles = async (date) => titles((await request(date)).metasDetailed[0].videos);

  assert.equal(utcDayStart(FIXED_NOW), FIXED_DAY_START);
  assert.deepEqual(await bnt1Titles('2026-12-26'), ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary']);
  // The previous and next UTC days only include programmes that overlap their window.
  assert.deepEqual(await bnt1Titles('2026-12-25'), ['Crosses midnight']);
  assert.deepEqual(await bnt1Titles('2026-12-27'), ['End boundary', 'Tomorrow']);
  assert.deepEqual(await bnt1Titles('2026-01-01'), []);

  // Malformed or impossible dates fall back to today's UTC day (FIXED_NOW is 2026-12-26T12:00Z).
  for (const bad of ['today', '2026-02-30', '2026-13-01', '20261226', '2026-12-26T00:00:00Z', '26-12-2026']) {
    const result = await request(bad);
    assert.equal(result.cacheMaxAge, 300, bad);
    assert.deepEqual(titles(result.metasDetailed[0].videos), ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary'], bad);
  }

  assert.equal(epgCalls(fake).length, 1);
});

test('catalogs page before loading guides and only fetch countries present on the page', async () => {
  const { addon, fake } = makeAddon();

  // snapshot.channels order is bnt1, bnt3, tiankov, magic, zz01.
  const middle = await addon.catalog({ type: 'tv', id: CATALOG_LIVE, extras: { date: '2026-12-26', skip: '1', limit: '2' }, baseUrl: BASE });
  assert.deepEqual(middle.metasDetailed.map((meta) => meta.id), ['famelack:bnt3', 'famelack:tiankov']);
  assert.deepEqual(titles(middle.metasDetailed[0].videos), ['Спорт']);
  assert.deepEqual(titles(middle.metasDetailed[1].videos), ['Ориент']);
  assert.deepEqual(middle.metasDetailed[0].genres, ['General', 'News']);
  assert.deepEqual(epgCalls(fake).map((call) => call.name), ['epg:bulgaria.xml.gz']);

  // The tail reaches a country with no Open-EPG guide: rows stay, no extra download starts.
  const tail = await addon.catalog({ type: 'tv', id: CATALOG_LIVE, extras: { date: '2026-12-26', skip: '3', limit: '2' }, baseUrl: BASE });
  assert.deepEqual(tail.metasDetailed.map((meta) => meta.id), ['famelack:magic', 'famelack:zz01']);
  assert.deepEqual(tail.metasDetailed[0].videos, []);
  assert.deepEqual(tail.metasDetailed[1].videos, []);
  for (const meta of tail.metasDetailed) {
    assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
    assert.equal('defaultVideoId' in meta, false);
  }
  assert.equal(epgCalls(fake).length, 1);

  // A page with only guide-less channels never downloads anything.
  const onlyZz = makeAddon();
  const zz = await onlyZz.addon.catalog({ type: 'tv', id: CATALOG_LIVE, extras: { date: '2026-12-26', skip: '4', limit: '1' }, baseUrl: BASE });
  assert.deepEqual(zz.metasDetailed.map((meta) => meta.id), ['famelack:zz01']);
  assert.deepEqual(zz.metasDetailed[0].videos, []);
  assert.equal(zz.metasDetailed[0].country, 'Zzzland');
  assert.equal(zz.metasDetailed[0].language, undefined);
  assert.equal(epgCalls(onlyZz.fake).length, 0);
});

test('country guide rows show category genres and unknown genres stay empty without fetching guides', async () => {
  const { addon, fake } = makeAddon();

  // Plain country previews still label channels with their country name.
  const preview = await addon.catalog({ type: 'tv', id: CATALOG_COUNTRIES, extras: { genre: 'Bulgaria' }, baseUrl: BASE });
  assert.deepEqual(Object.keys(preview), ['metas']);
  assert.deepEqual(preview.metas.map((meta) => meta.id), ['famelack:bnt1', 'famelack:bnt3', 'famelack:tiankov', 'famelack:magic']);
  for (const meta of preview.metas) assert.deepEqual(meta.genres, ['Bulgaria']);
  assert.equal(epgCalls(fake).length, 0);

  const fresh = makeAddon();
  assert.deepEqual(
    await fresh.addon.catalog({ type: 'tv', id: CATALOG_COUNTRIES, extras: { genre: 'Atlantis', date: '2026-12-26' }, baseUrl: BASE }),
    { metas: [] }
  );
  assert.deepEqual(
    await fresh.addon.catalog({ type: 'tv', id: CATALOG_LIVE, extras: { genre: 'Narnia', date: '2026-12-26' }, baseUrl: BASE }),
    { metas: [] }
  );
  assert.equal(epgCalls(fresh.fake).length, 0);

  const guide = await addon.catalog({ type: 'tv', id: CATALOG_COUNTRIES, extras: { genre: 'Bulgaria', date: '2026-12-26' }, baseUrl: BASE });
  assert.deepEqual(Object.keys(guide).sort(), ['cacheMaxAge', 'metasDetailed']);
  assert.equal(guide.cacheMaxAge, 300);
  const byId = new Map(guide.metasDetailed.map((meta) => [meta.id, meta]));
  assert.deepEqual([...byId.keys()], ['famelack:bnt1', 'famelack:bnt3', 'famelack:tiankov', 'famelack:magic']);
  assert.deepEqual(byId.get('famelack:bnt1').genres, ['News', 'Top News']);
  assert.deepEqual(byId.get('famelack:bnt3').genres, ['General', 'News']);
  assert.deepEqual(byId.get('famelack:tiankov').genres, ['Music']);
  assert.deepEqual(byId.get('famelack:magic').genres, ['Other']);
  assert.equal(byId.get('famelack:bnt1').country, 'Bulgaria');
  assert.deepEqual(titles(byId.get('famelack:bnt1').videos), ['Crosses midnight', 'Новини', 'Long', 'Вечерна', 'End boundary']);
  assert.deepEqual(titles(byId.get('famelack:magic').videos), []);
  assert.deepEqual(epgCalls(fake).map((call) => call.name), ['epg:bulgaria.xml.gz']);

  // A country without an Open-EPG guide (and named by its country name) still gets guide-shaped rows.
  const zz = await addon.catalog({ type: 'tv', id: CATALOG_COUNTRIES, extras: { genre: 'Zzzland', date: '2026-12-26' }, baseUrl: BASE });
  assert.deepEqual(zz.metasDetailed.map((meta) => meta.id), ['famelack:zz01']);
  assert.deepEqual(zz.metasDetailed[0].videos, []);
  assert.deepEqual(zz.metasDetailed[0].genres, ['Other']);
  assert.deepEqual(zz.metasDetailed[0].behaviorHints, { isLive: true, hasScheduledVideos: true });
  assert.deepEqual(epgCalls(fake).map((call) => call.name), ['epg:bulgaria.xml.gz']);
});

test('meta returns on-now and upcoming programmes as videos when EPG is enabled', async () => {
  const { addon, epg, fake } = makeAddon();
  const { meta } = await addon.meta({ type: 'tv', id: 'famelack:bnt1', baseUrl: BASE });

  assert.deepEqual(epgCalls(fake).map((call) => call.name), ['epg:bulgaria.xml.gz']);
  assert.equal(meta.id, 'famelack:bnt1');
  assert.equal(meta.type, 'tv');
  assert.equal(meta.name, 'BNT 1');
  assert.equal(meta.poster, `${BASE}/poster/bnt1.png`);
  assert.equal(meta.posterShape, 'square');
  assert.equal(meta.releaseInfo, 'LIVE');
  assert.equal(meta.country, 'Bulgaria');
  assert.equal(meta.language, 'Bulgarian');
  assert.deepEqual(meta.genres, ['News', 'Top News']);
  assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
  assert.equal('defaultVideoId' in meta, false);
  // Near window at FIXED_NOW: [10:00, next day 14:00) — "Long" ends at 10:00 so it is out.
  assert.deepEqual(titles(meta.videos), ['Вечерна', 'End boundary']);
  assert.deepEqual(meta.videos[0], {
    id: `famelack:bnt1:epg:${new Date(FIXED_DAY_START + 11 * HOUR_MS).toISOString()}`,
    title: 'Вечерна',
    released: '2026-12-26T11:00:00.000Z',
    startTime: '2026-12-26T11:00:00.000Z',
    endTime: '2026-12-26T12:30:00.000Z',
    thumbnail: 'https://img.example/bnt1-guide.png'
  });
  assert.equal(meta.videos[1].title, 'End boundary');
  assert.equal(meta.videos[1].startTime, '2026-12-26T23:30:00.000Z');
  assert.equal(meta.videos[1].endTime, '2026-12-27T00:30:00.000Z');

  // The guide is already cached for the remaining channels.
  const bnt3 = (await addon.meta({ type: 'tv', id: 'famelack:bnt3', baseUrl: BASE })).meta;
  assert.deepEqual(titles(bnt3.videos), ['Спорт']);
  assert.deepEqual(bnt3.videos[0], {
    id: 'famelack:bnt3:epg:2026-12-26T10:00:00.000Z',
    title: 'Спорт',
    released: '2026-12-26T10:00:00.000Z',
    startTime: '2026-12-26T10:00:00.000Z',
    endTime: '2026-12-26T11:00:00.000Z',
    thumbnail: 'https://img.example/bnt3.png'
  });
  assert.deepEqual(bnt3.genres, ['General', 'News']);
  assert.deepEqual(bnt3.behaviorHints, { isLive: true, hasScheduledVideos: true });
  assert.equal('defaultVideoId' in bnt3, false);

  const tiankov = (await addon.meta({ type: 'tv', id: 'famelack:tiankov', baseUrl: BASE })).meta;
  assert.deepEqual(titles(tiankov.videos), ['Ориент']);
  assert.equal(tiankov.videos[0].thumbnail, 'https://img.example/tyankov.png');
  assert.match(tiankov.description, /^Bulgaria · Bulgarian\n1 YouTube source\n/);

  const magic = (await addon.meta({ type: 'tv', id: 'famelack:magic', baseUrl: BASE })).meta;
  assert.deepEqual(magic.videos, []);
  assert.deepEqual(magic.genres, ['Other']);
  assert.deepEqual(magic.behaviorHints, { isLive: true, hasScheduledVideos: true });
  assert.equal('defaultVideoId' in magic, false);

  // A country without a guide: videos stays empty, the live hints are still there.
  const zz = (await addon.meta({ type: 'tv', id: 'famelack:zz01', baseUrl: BASE })).meta;
  assert.deepEqual(zz.videos, []);
  assert.deepEqual(zz.behaviorHints, { isLive: true, hasScheduledVideos: true });
  assert.equal(zz.language, undefined);
  assert.equal(zz.country, 'Zzzland');

  assert.equal(epgCalls(fake).length, 1);
  assert.equal(epg.stats().guidesLoaded, 1);

  // Meta for a guided channel loads only that channel's country guide.
  const solo = makeAddon();
  const soloBnt3 = await solo.addon.meta({ type: 'tv', id: 'famelack:bnt3', baseUrl: BASE });
  assert.deepEqual(titles(soloBnt3.meta.videos), ['Спорт']);
  assert.deepEqual(epgCalls(solo.fake).map((call) => call.name), ['epg:bulgaria.xml.gz']);
});

test('meta and stream resolve programme ids to their channel and ignore unknown ids', async () => {
  const { addon, epg, fake } = makeAddon();
  const plain = await addon.meta({ type: 'tv', id: 'famelack:bnt1', baseUrl: BASE });
  assert.equal(plain.meta.id, 'famelack:bnt1');

  for (const id of [
    'famelack:bnt1:epg:2026-12-26T11:00:00.000Z',
    'bnt1:epg:2026-12-26T11:00:00.000Z',
    'bnt1:epg:whatever',
    '  famelack:bnt1:epg:  ',
    'bnt1',
    'famelack:bnt1'
  ]) {
    assert.deepEqual(await addon.meta({ type: 'tv', id, baseUrl: BASE }), plain, id);
  }

  for (const id of ['famelack:ghost:epg:2026-12-26T11:00:00.000Z', 'famelack:ghost', 'famelack::epg:x', 'famelack:', '   ', ':epg:x']) {
    assert.deepEqual(await addon.meta({ type: 'tv', id, baseUrl: BASE }), { meta: null }, id);
  }
  assert.deepEqual(await addon.meta({ type: 'movie', id: 'famelack:bnt1', baseUrl: BASE }), { meta: null });
  assert.equal(epgCalls(fake).length, 1);
  assert.equal(epg.stats().guidesLoaded, 1);
});

test('stream resolves programme ids without touching EPG', async () => {
  const { addon, fake } = makeAddon();
  const guideId = 'famelack:bnt1:epg:2026-12-26T11:00:00.000Z';
  const expected = {
    streams: [{
      name: 'HLS',
      title: 'HLS · cdn.example.com',
      description: 'Live HLS stream from cdn.example.com.',
      url: 'https://cdn.example.com/bnt1.m3u8'
    }]
  };

  assert.deepEqual(await addon.stream({ type: 'tv', id: guideId, baseUrl: BASE }), expected);
  assert.deepEqual(await addon.stream({ type: 'tv', id: 'famelack:bnt1', baseUrl: BASE }), expected);
  assert.deepEqual(await addon.stream({ type: 'tv', id: 'bnt1:epg:any', baseUrl: BASE }), expected);

  const youtube = await addon.stream({ type: 'tv', id: 'famelack:tiankov:epg:2026-12-26T11:00:00.000Z', baseUrl: BASE });
  assert.deepEqual(youtube.streams, [{
    name: 'YouTube',
    title: 'YouTube live source',
    description: "YouTube video orient12345. Plays in Stremio's built-in YouTube player where embeds are allowed; not every YouTube source is available in every client or region.",
    ytId: 'orient12345'
  }]);

  for (const id of ['famelack:ghost:epg:2026-12-26T11:00:00.000Z', 'famelack:ghost', 'famelack::epg:x', '']) {
    assert.deepEqual(await addon.stream({ type: 'tv', id, baseUrl: BASE }), { streams: [] }, id);
  }
  assert.deepEqual(await addon.stream({ type: 'movie', id: 'famelack:bnt1', baseUrl: BASE }), { streams: [] });
  assert.equal(epgCalls(fake).length, 0);
});

test('without EPG the addon ignores date extras, serves plain metas and resolves guide ids', async () => {
  const { addon, fake } = makeAddon({ epg: false });

  const plain = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: {}, baseUrl: BASE });
  assert.deepEqual(Object.keys(plain), ['metas']);
  const dated = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: { date: '2026-12-26' }, baseUrl: BASE });
  assert.deepEqual(dated, plain);
  assert.equal(dated.metas.length, 4);

  const { meta } = await addon.meta({ type: 'tv', id: 'famelack:bnt1', baseUrl: BASE });
  assert.equal('videos' in meta, false);
  assert.equal('behaviorHints' in meta, false);
  assert.equal('defaultVideoId' in meta, false);
  assert.equal(meta.id, 'famelack:bnt1');
  assert.deepEqual(meta.genres, ['News', 'Top News']);

  const guideId = 'famelack:bnt1:epg:2026-12-26T11:00:00.000Z';
  assert.deepEqual(await addon.meta({ type: 'tv', id: guideId, baseUrl: BASE }), { meta });
  const streamed = await addon.stream({ type: 'tv', id: guideId, baseUrl: BASE });
  assert.equal(streamed.streams[0].url, 'https://cdn.example.com/bnt1.m3u8');
  assert.equal(epgCalls(fake).length, 0);
});

test('a failing guide download still returns guide-shaped rows and is recorded in stats', async () => {
  const { addon, epg, fake } = makeAddon({
    overrides: {
      'epg:bulgaria.xml.gz': () => new Response('down', { status: 500, headers: { 'content-type': 'text/plain' } })
    }
  });

  const result = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: { date: '2026-12-26' }, baseUrl: BASE });
  assert.equal(epgCalls(fake).length, 1);
  assert.equal(result.cacheMaxAge, 300);
  assert.deepEqual(result.metasDetailed.map((meta) => meta.id), ['famelack:bnt1', 'famelack:bnt3', 'famelack:tiankov', 'famelack:magic']);
  for (const meta of result.metasDetailed) {
    assert.deepEqual(meta.videos, []);
    assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
    assert.equal('defaultVideoId' in meta, false);
  }
  // Category genres are still resolved even though the guide failed.
  assert.deepEqual(result.metasDetailed[0].genres, ['News', 'Top News']);
  assert.deepEqual(epg.stats(), {
    enabled: true,
    source: 'https://www.open-epg.com/app/guides.php',
    guidesLoaded: 0,
    guidesLoading: 0,
    guidesFailed: 1,
    programmes: 0,
    lastUpdatedAt: null
  });

  // Inside the retry window the next requests serve empty rows without downloading again.
  const retry = await addon.catalog({ type: 'tv', id: CATALOG_BULGARIA, extras: { date: '2026-12-27' }, baseUrl: BASE });
  assert.deepEqual(retry.metasDetailed[0].videos, []);
  assert.equal(epgCalls(fake).length, 1);

  const { meta } = await addon.meta({ type: 'tv', id: 'famelack:bnt1', baseUrl: BASE });
  assert.deepEqual(meta.videos, []);
  assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
  assert.equal(epgCalls(fake).length, 1);
});
