import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, getJson } from '../test-support/fixtures.js';
import { buildXmltv, isoDay, HOUR_MS, MINUTE_MS } from '../test-support/epg.js';
import { utcDayStart } from '../src/epg.js';

const PUBLIC = 'https://addon.example.test';
const DAY_MS = 24 * HOUR_MS;

/**
 * Anchors for the "on now" programmes in the HTTP fixtures. They are rounded to
 * whole seconds (XMLTV timestamps have second precision) and nudged off whole
 * hours so they never share a start time with the fixed whole-hour programmes.
 */
function anchored(ms, offsetMs) {
  const nowSeconds = Math.floor(ms / 1000) * 1000;
  let start = nowSeconds + offsetMs;
  if (start % HOUR_MS === 0) start += 1000;
  return start;
}

function createGuideFixtures(nowMs) {
  const today = utcDayStart(nowMs);
  const tomorrow = today + DAY_MS;
  const airingStart = anchored(nowMs, -30 * MINUTE_MS);
  const upNextStart = anchored(nowMs, HOUR_MS);
  const alphaNowStart = anchored(nowMs, -15 * MINUTE_MS);
  return {
    NOW: nowMs,
    TODAY: today,
    TOMORROW: tomorrow,
    AIRING_START: airingStart,
    UP_NEXT_START: upNextStart,
    ALPHA_NOW_START: alphaNowStart,
    BULGARIA_XML: buildXmltv({
      channels: [
        { id: 'BNT1.bg', names: ['БНТ 1.bg'], icon: 'https://img.example/bnt1-guide.png' },
        { id: 'BNT3.bg', names: ['БНТ 3.bg'], icon: 'https://img.example/bnt3.png' },
        { id: 'TyankovOrient.bg', names: ['Тянков Ориент.bg'], icon: 'https://img.example/tyankov.png' },
        { id: 'MagicTVEn.bg', names: ['Magic TV English.bg'], icon: 'https://img.example/magic-en.png' },
        { id: 'Other.bg', names: ['Някой си.bg'] }
      ],
      programmes: [
        { channel: 'BNT1.bg', start: today, stop: today + HOUR_MS, title: 'Midnight Show' },
        { channel: 'BNT1.bg', start: today + 10 * HOUR_MS, stop: today + 11 * HOUR_MS, title: 'Morning Show' },
        { channel: 'BNT1.bg', start: today + 23 * HOUR_MS, stop: tomorrow, title: 'Late Show' },
        {
          channel: 'BNT1.bg',
          start: airingStart,
          stop: airingStart + HOUR_MS,
          title: 'Airing Now',
          description: 'Live from Sofia',
          categories: ['Новини', 'News'],
          icon: 'https://img.example/airing.png'
        },
        { channel: 'BNT1.bg', start: upNextStart, stop: upNextStart + HOUR_MS, title: 'Up Next' },
        { channel: 'BNT1.bg', start: tomorrow + 10 * HOUR_MS, stop: tomorrow + 11 * HOUR_MS, title: 'Tomorrow Show' },
        { channel: 'BNT3.bg', start: today + 10 * HOUR_MS, stop: today + 11 * HOUR_MS, title: 'Спорт' },
        { channel: 'TyankovOrient.bg', start: today + 11 * HOUR_MS, stop: today + 12 * HOUR_MS, title: 'Ориент' },
        { channel: 'MagicTVEn.bg', start: today + 11 * HOUR_MS, stop: today + 12 * HOUR_MS, title: 'Magic Show' },
        { channel: 'Other.bg', start: today + 11 * HOUR_MS, stop: today + 12 * HOUR_MS, title: 'Unrelated' }
      ]
    }),
    UNITED_STATES_XML: buildXmltv({
      channels: [{ id: 'AlphaNewsHD.us', names: ['Alpha News HD'], icon: 'https://img.example/alpha.png' }],
      programmes: [
        {
          channel: 'AlphaNewsHD.us',
          start: today + 10 * HOUR_MS,
          stop: today + 11 * HOUR_MS,
          title: 'Alpha Morning',
          description: 'US morning news',
          categories: ['News']
        },
        {
          channel: 'AlphaNewsHD.us',
          start: alphaNowStart,
          stop: alphaNowStart + HOUR_MS,
          title: 'Alpha Now',
          description: 'Live from New York',
          categories: ['News']
        },
        { channel: 'AlphaNewsHD.us', start: tomorrow + 10 * HOUR_MS, stop: tomorrow + 11 * HOUR_MS, title: 'Alpha Tomorrow' }
      ]
    })
  };
}

const FIXTURES = createGuideFixtures(Date.now());
const { TODAY, TOMORROW, AIRING_START, UP_NEXT_START, ALPHA_NOW_START, BULGARIA_XML, UNITED_STATES_XML } = FIXTURES;
const iso = (ms) => new Date(ms).toISOString();
const DAY_TODAY = isoDay(TODAY);

const COUNTRIES = {
  BG: { country: 'Bulgaria', region: 'Europe' },
  US: { country: 'United States', region: 'Americas' }
};
const LANGUAGES = { bul: { name: 'Bulgarian' }, eng: { name: 'English' } };
const CHANNELS = [
  {
    nanoid: 'bnt1bg001',
    name: 'BNT 1',
    country: 'BG',
    languages: ['bul'],
    sources: { streams: ['https://cdn.example.com/bnt1.m3u8'] }
  },
  {
    nanoid: 'bnt3bg001',
    name: 'BNT 3',
    country: 'BG',
    languages: ['bul'],
    sources: { streams: ['https://cdn.example.com/bnt3.m3u8'] }
  },
  {
    nanoid: 'lightBg001',
    name: 'Light Channel',
    country: 'BG',
    languages: ['bul'],
    sources: { streams: ['https://cdn.example.com/light.m3u8'] }
  },
  {
    nanoid: 'magicBg01',
    name: 'Magic TV',
    country: 'BG',
    languages: ['bul'],
    sources: { streams: ['https://cdn.example.com/magic.m3u8'] }
  },
  {
    nanoid: 'tiankovBg1',
    name: 'Tiankov Orient Folk',
    country: 'BG',
    languages: ['bul'],
    sources: { youtube: ['https://www.youtube.com/live/orient12345'] }
  },
  {
    nanoid: 'alphaUs001',
    name: 'Alpha News HD',
    country: 'US',
    languages: ['eng'],
    isGeoBlocked: true,
    sources: { streams: ['https://cdn.example.com/alpha.m3u8'] }
  }
];
// Labels come from CATEGORY_DEFINITIONS order.
const CATEGORIES = {
  news: ['bnt1bg001', 'bnt3bg001', 'alphaUs001'],
  'top-news': ['bnt1bg001', 'alphaUs001'],
  general: ['bnt3bg001', 'lightBg001'],
  music: ['tiankovBg1']
};
const DIRECTORY = { channels: CHANNELS, countries: COUNTRIES, languages: LANGUAGES, categories: CATEGORIES };

const BG_IDS = ['famelack:bnt1bg001', 'famelack:bnt3bg001', 'famelack:lightBg001', 'famelack:magicBg01', 'famelack:tiankovBg1'];
const epgCalls = (famelack) => famelack.calls
  .filter((call) => call.name.startsWith('epg:'))
  .map((call) => call.name);
const titles = (videos) => videos.map((video) => video.title);

async function withEpgApp(fn, { epg = true, config = {}, ...options } = {}) {
  const ctx = await startTestApp({
    directory: DIRECTORY,
    config: { epg, ...config },
    epgFiles: { bulgaria: BULGARIA_XML, unitedstates: UNITED_STATES_XML },
    ...options
  });
  try {
    return await fn(ctx);
  } finally {
    await ctx.close();
  }
}

function expectedMorningVideo() {
  const start = iso(TODAY + 10 * HOUR_MS);
  return {
    id: `famelack:bnt1bg001:epg:${start}`,
    title: 'Morning Show',
    released: start,
    startTime: start,
    endTime: iso(TODAY + 11 * HOUR_MS),
    thumbnail: 'https://img.example/bnt1-guide.png'
  };
}

test('with EPG enabled the HTTP manifest, health and setup page advertise the Open-EPG guide without downloading it', async () => {
  await withEpgApp(async ({ base, app, famelack }) => {
    const manifest = await getJson(`${base}/manifest.json`);
    assert.equal(manifest.response.status, 200);
    assert.deepEqual(manifest.body.behaviorHints, { epgProvider: true });
    assert.match(manifest.body.description, /Open-EPG/);
    assert.deepEqual(manifest.body.catalogs.map((catalog) => catalog.id), ['famelack-bulgaria', 'famelack-live', 'famelack-countries']);
    for (const catalog of manifest.body.catalogs) {
      assert.equal(catalog.extraSupported.at(-1), 'date');
      assert.deepEqual(catalog.extra.at(-1), { name: 'date' });
    }

    const health = await getJson(`${base}/health`);
    assert.equal(health.response.status, 200);
    assert.equal(health.response.headers.get('cache-control'), 'no-store');
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.channels, 6);
    assert.equal(health.body.countries, 2);
    assert.deepEqual(health.body.epg, {
      enabled: true,
      source: 'https://www.open-epg.com/app/guides.php',
      guidesLoaded: 0,
      guidesLoading: 0,
      guidesFailed: 0,
      programmes: 0,
      lastUpdatedAt: null
    });

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('EPG on'));
    assert.ok(html.includes('<b>0</b><span>EPG programmes from 0 cached Open-EPG guides</span>'));
    assert.ok(html.includes('Programme guide.</strong>'));
    assert.ok(html.includes('https://www.open-epg.com/app/guides.php'));
    assert.ok(html.includes('EPG data:'));
    assert.ok(html.includes('Bulgarian TV'));
    assert.equal(html.includes('EPG off'), false);

    // Manifest, health and the setup page never trigger a guide download.
    assert.deepEqual(epgCalls(famelack), []);
    assert.equal(app.epg.stats().guidesLoaded, 0);
  });
});

test('Bulgarian TV guide catalog works over HTTP via path and query extras, fetches only Bulgaria and reports stats', async () => {
  await withEpgApp(async ({ base, app, famelack }) => {
    const res = await getJson(`${base}/catalog/tv/famelack-bulgaria/date=${DAY_TODAY}.json`);
    assert.equal(res.response.status, 200);
    assert.equal(res.response.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(res.response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.deepEqual(Object.keys(res.body).sort(), ['cacheMaxAge', 'metasDetailed']);
    assert.equal(res.body.cacheMaxAge, 300);
    assert.equal('metas' in res.body, false);
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz']);
    assert.deepEqual(famelack.calls.find((call) => call.name === 'epg:bulgaria.xml.gz').url, 'https://epg.example.test/files/bulgaria.xml.gz');

    const rows = res.body.metasDetailed;
    assert.deepEqual(rows.map((meta) => meta.id), BG_IDS);
    for (const meta of rows) {
      assert.equal(meta.type, 'tv');
      assert.equal(meta.posterShape, 'square');
      assert.equal(meta.releaseInfo, 'LIVE');
      assert.equal(meta.country, 'Bulgaria');
      assert.equal(meta.language, 'Bulgarian');
      assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
      assert.equal('defaultVideoId' in meta, false);
      assert.equal(meta.poster, `${PUBLIC}/poster/${meta.id.slice('famelack:'.length)}.png`);
      assert.match(meta.description, /^Bulgaria · Bulgarian\n/);
      assert.ok(Array.isArray(meta.videos));
    }

    const byId = new Map(rows.map((meta) => [meta.id, meta]));
    assert.deepEqual(byId.get('famelack:bnt1bg001').genres, ['News', 'Top News']);
    assert.deepEqual(byId.get('famelack:bnt3bg001').genres, ['General', 'News']);
    assert.deepEqual(byId.get('famelack:lightBg001').genres, ['General']);
    assert.deepEqual(byId.get('famelack:magicBg01').genres, ['Other']);
    assert.deepEqual(byId.get('famelack:tiankovBg1').genres, ['Music']);

    // BNT 1: all of today's overlapping programmes, sorted by start, with stable ids.
    const bnt1 = byId.get('famelack:bnt1bg001');
    const bnt1Titles = titles(bnt1.videos);
    for (const expected of ['Midnight Show', 'Morning Show', 'Late Show']) {
      assert.ok(bnt1Titles.includes(expected), expected);
    }
    for (const unexpected of ['Tomorrow Show', 'Magic Show', 'Unrelated', 'Спорт', 'Ориент', 'Alpha Morning']) {
      assert.equal(bnt1Titles.includes(unexpected), false, unexpected);
    }
    for (const video of bnt1.videos) {
      assert.equal(video.id, `famelack:bnt1bg001:epg:${video.startTime}`);
      assert.equal(video.released, video.startTime);
      assert.ok(Date.parse(video.startTime) < TOMORROW, video.title);
      assert.ok(Date.parse(video.endTime) > TODAY, video.title);
      assert.ok(Date.parse(video.startTime) < Date.parse(video.endTime), video.title);
      assert.equal(video.thumbnail, video.title === 'Airing Now' ? 'https://img.example/airing.png' : 'https://img.example/bnt1-guide.png');
    }
    const starts = bnt1.videos.map((video) => Date.parse(video.startTime));
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
    assert.deepEqual(bnt1.videos.find((video) => video.title === 'Morning Show'), expectedMorningVideo());
    assert.deepEqual(bnt1.videos.find((video) => video.title === 'Airing Now'), {
      id: `famelack:bnt1bg001:epg:${iso(AIRING_START)}`,
      title: 'Airing Now',
      released: iso(AIRING_START),
      startTime: iso(AIRING_START),
      endTime: iso(AIRING_START + HOUR_MS),
      overview: 'Live from Sofia',
      genres: ['Новини', 'News'],
      thumbnail: 'https://img.example/airing.png'
    });

    // BNT 3: a single programme without description, categories or its own icon.
    assert.deepEqual(byId.get('famelack:bnt3bg001').videos, [{
      id: `famelack:bnt3bg001:epg:${iso(TODAY + 10 * HOUR_MS)}`,
      title: 'Спорт',
      released: iso(TODAY + 10 * HOUR_MS),
      startTime: iso(TODAY + 10 * HOUR_MS),
      endTime: iso(TODAY + 11 * HOUR_MS),
      thumbnail: 'https://img.example/bnt3.png'
    }]);

    // Unmatched Famelack channels keep their row and hints but have no videos.
    assert.deepEqual(byId.get('famelack:lightBg001').videos, []);
    // Magic TV must not be confused with the guide's "Magic TV English" channel.
    const magic = byId.get('famelack:magicBg01');
    assert.deepEqual(magic.videos, []);
    assert.deepEqual(magic.behaviorHints, { isLive: true, hasScheduledVideos: true });
    assert.equal('defaultVideoId' in magic, false);
    assert.equal(titles(byId.get('famelack:tiankovBg1').videos).join('|'), 'Ориент');
    assert.equal(byId.get('famelack:tiankovBg1').videos[0].thumbnail, 'https://img.example/tyankov.png');
    assert.equal(res.text.includes('Magic Show'), false);
    assert.equal(res.text.includes('Unrelated'), false);
    assert.equal(res.text.includes('Alpha Morning'), false);

    // The same request through the query-string extras and the cached guide reuses the download.
    const query = await getJson(`${base}/catalog/tv/famelack-bulgaria.json?date=${DAY_TODAY}`);
    assert.equal(query.response.status, 200);
    assert.deepEqual(query.body, res.body);
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz']);

    // Tomorrow's UTC day drops today's programmes and keeps the next day's.
    const nextDay = await getJson(`${base}/catalog/tv/famelack-bulgaria/date=${isoDay(TOMORROW)}.json`);
    assert.equal(nextDay.response.status, 200);
    const tomorrowBnt1 = nextDay.body.metasDetailed.find((meta) => meta.id === 'famelack:bnt1bg001');
    const tomorrowTitles = titles(tomorrowBnt1.videos);
    assert.ok(tomorrowTitles.includes('Tomorrow Show'));
    for (const gone of ['Midnight Show', 'Morning Show', 'Late Show']) {
      assert.equal(tomorrowTitles.includes(gone), false, gone);
    }
    assert.deepEqual(tomorrowBnt1.videos.find((video) => video.title === 'Tomorrow Show'), {
      id: `famelack:bnt1bg001:epg:${iso(TOMORROW + 10 * HOUR_MS)}`,
      title: 'Tomorrow Show',
      released: iso(TOMORROW + 10 * HOUR_MS),
      startTime: iso(TOMORROW + 10 * HOUR_MS),
      endTime: iso(TOMORROW + 11 * HOUR_MS),
      thumbnail: 'https://img.example/bnt1-guide.png'
    });
    assert.deepEqual(nextDay.body.metasDetailed.find((meta) => meta.id === 'famelack:bnt3bg001').videos, []);
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz']);

    // Health and the setup page report the loaded guide (8 BG programmes kept).
    const health = await getJson(`${base}/health`);
    assert.equal(health.body.epg.enabled, true);
    assert.equal(health.body.epg.guidesLoaded, 1);
    assert.equal(health.body.epg.guidesLoading, 0);
    assert.equal(health.body.epg.guidesFailed, 0);
    assert.equal(health.body.epg.programmes, 8);
    assert.equal(health.body.epg.lastUpdatedAt, iso(app.epg.entries.get('bulgaria').fetchedAt));
    assert.equal(typeof health.body.epg.lastUpdatedAt, 'string');

    const html = await (await fetch(`${base}/setup`)).text();
    assert.ok(html.includes('EPG on'));
    assert.ok(html.includes('<b>8</b><span>EPG programmes from 1 cached Open-EPG guide</span>'));
  });
});

test('guide requests only download the guides for the countries present on the requested page', async () => {
  await withEpgApp(async ({ base, famelack }) => {
    // Live TV without a genre uses the directory order: bnt1, bnt3, light, magic, tiankov, alpha.
    const first = await getJson(`${base}/catalog/tv/famelack-live/date=${DAY_TODAY}&skip=0&limit=1.json`);
    assert.equal(first.response.status, 200);
    assert.deepEqual(first.body.metasDetailed.map((meta) => meta.id), ['famelack:bnt1bg001']);
    assert.ok(titles(first.body.metasDetailed[0].videos).includes('Morning Show'));
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz']);

    // The page with tiankov (BG, cached) and alpha (US) loads only the missing US guide.
    const second = await getJson(`${base}/catalog/tv/famelack-live/date=${DAY_TODAY}&skip=4&limit=2.json`);
    assert.equal(second.response.status, 200);
    assert.deepEqual(second.body.metasDetailed.map((meta) => meta.id), ['famelack:tiankovBg1', 'famelack:alphaUs001']);
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz', 'epg:unitedstates.xml.gz']);

    const [tiankov, alpha] = second.body.metasDetailed;
    assert.ok(titles(tiankov.videos).includes('Ориент'));
    assert.deepEqual(alpha.genres, ['News', 'Top News']);
    assert.equal(alpha.country, 'United States');
    assert.equal(alpha.language, 'English');
    assert.deepEqual(alpha.behaviorHints, { isLive: true, hasScheduledVideos: true });
    // Today's page includes the fixed whole-hour programme and the "on now" one, not tomorrow's.
    assert.deepEqual(alpha.videos.find((video) => video.title === 'Alpha Morning'), {
      id: `famelack:alphaUs001:epg:${iso(TODAY + 10 * HOUR_MS)}`,
      title: 'Alpha Morning',
      released: iso(TODAY + 10 * HOUR_MS),
      startTime: iso(TODAY + 10 * HOUR_MS),
      endTime: iso(TODAY + 11 * HOUR_MS),
      overview: 'US morning news',
      genres: ['News'],
      thumbnail: 'https://img.example/alpha.png'
    });
    assert.ok(titles(alpha.videos).includes('Alpha Now'));
    assert.equal(titles(alpha.videos).includes('Alpha Tomorrow'), false);
    for (const video of alpha.videos) {
      assert.equal(video.id, `famelack:alphaUs001:epg:${video.startTime}`);
    }

    const health = await getJson(`${base}/health`);
    assert.equal(health.body.epg.guidesLoaded, 2);
    assert.equal(health.body.epg.guidesFailed, 0);
    assert.equal(health.body.epg.guidesLoading, 0);
    // 8 Bulgarian programmes + 3 US programmes (Alpha Morning, Alpha Now, Alpha Tomorrow).
    assert.equal(health.body.epg.programmes, 11);
    assert.equal(typeof health.body.epg.lastUpdatedAt, 'string');
  });
});

test('country catalog guide rows show category labels while plain country previews keep the country name', async () => {
  await withEpgApp(async ({ base, famelack }) => {
    const preview = await getJson(`${base}/catalog/tv/famelack-countries/genre=Bulgaria.json`);
    assert.equal(preview.response.status, 200);
    assert.deepEqual(Object.keys(preview.body), ['metas']);
    assert.deepEqual(preview.body.metas.map((meta) => meta.id), BG_IDS);
    for (const meta of preview.body.metas) assert.deepEqual(meta.genres, ['Bulgaria']);
    assert.deepEqual(epgCalls(famelack), []);

    const guide = await getJson(`${base}/catalog/tv/famelack-countries/genre=Bulgaria&date=${DAY_TODAY}.json`);
    assert.equal(guide.response.status, 200);
    assert.equal(guide.response.headers.get('cache-control'), 'public, max-age=300');
    assert.deepEqual(Object.keys(guide.body).sort(), ['cacheMaxAge', 'metasDetailed']);
    assert.equal(guide.body.cacheMaxAge, 300);
    assert.deepEqual(guide.body.metasDetailed.map((meta) => meta.id), BG_IDS);
    const byId = new Map(guide.body.metasDetailed.map((meta) => [meta.id, meta]));
    assert.deepEqual(byId.get('famelack:bnt1bg001').genres, ['News', 'Top News']);
    assert.deepEqual(byId.get('famelack:bnt3bg001').genres, ['General', 'News']);
    assert.deepEqual(byId.get('famelack:lightBg001').genres, ['General']);
    assert.deepEqual(byId.get('famelack:magicBg01').genres, ['Other']);
    assert.deepEqual(byId.get('famelack:tiankovBg1').genres, ['Music']);
    assert.ok(titles(byId.get('famelack:bnt1bg001').videos).includes('Morning Show'));
    assert.deepEqual(byId.get('famelack:magicBg01').videos, []);
    for (const meta of guide.body.metasDetailed) {
      assert.equal(meta.country, 'Bulgaria');
      assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
    }
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz']);

    // Unknown genres are an empty result and do not download anything.
    await withEpgApp(async ({ base: freshBase, famelack: freshFake }) => {
      const empty = await getJson(`${freshBase}/catalog/tv/famelack-countries/genre=Atlantis&date=${DAY_TODAY}.json`);
      assert.equal(empty.response.status, 200);
      assert.deepEqual(empty.body, { metas: [] });
      const emptyLive = await getJson(`${freshBase}/catalog/tv/famelack-live/genre=Narnia&date=${DAY_TODAY}.json`);
      assert.deepEqual(emptyLive.body, { metas: [] });
      assert.deepEqual(epgCalls(freshFake), []);
    });
  });
});

test('guide failures never fail the request, back off before retrying and show up in health and the setup page', async () => {
  await withEpgApp(async ({ base, famelack }) => {
    const first = await getJson(`${base}/catalog/tv/famelack-countries/date=${DAY_TODAY}.json`);
    assert.equal(first.response.status, 200);
    assert.equal(first.response.headers.get('cache-control'), 'public, max-age=300');
    assert.deepEqual(Object.keys(first.body).sort(), ['cacheMaxAge', 'metasDetailed']);
    assert.equal(first.body.cacheMaxAge, 300);
    assert.deepEqual(first.body.metasDetailed.map((meta) => meta.id), [...BG_IDS, 'famelack:alphaUs001']);
    assert.deepEqual(epgCalls(famelack).slice().sort(), ['epg:bulgaria.xml.gz', 'epg:unitedstates.xml.gz']);

    const byId = new Map(first.body.metasDetailed.map((meta) => [meta.id, meta]));
    for (const id of BG_IDS) {
      const meta = byId.get(id);
      assert.deepEqual(meta.videos, [], id);
      assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true }, id);
      assert.equal('defaultVideoId' in meta, false, id);
      assert.equal(meta.country, 'Bulgaria', id);
    }
    // BG rows still get their category genres even without a guide.
    assert.deepEqual(byId.get('famelack:bnt1bg001').genres, ['News', 'Top News']);
    // The US guide succeeded on the same page.
    const alpha = byId.get('famelack:alphaUs001');
    assert.deepEqual(alpha.behaviorHints, { isLive: true, hasScheduledVideos: true });
    const alphaTitles = titles(alpha.videos);
    for (const expected of ['Alpha Morning', 'Alpha Now']) {
      assert.ok(alphaTitles.includes(expected), expected);
    }
    for (const video of alpha.videos) {
      assert.equal(video.id, `famelack:alphaUs001:epg:${video.startTime}`);
    }

    const health = await getJson(`${base}/health`);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.epg.enabled, true);
    assert.equal(health.body.epg.source, 'https://www.open-epg.com/app/guides.php');
    assert.equal(health.body.epg.guidesLoaded, 1);
    assert.equal(health.body.epg.guidesLoading, 0);
    assert.equal(health.body.epg.guidesFailed, 1);
    assert.equal(health.body.epg.programmes, 3);
    assert.equal(health.body.epg.lastUpdatedAt, iso(Date.parse(health.body.epg.lastUpdatedAt)));
    assert.ok(Math.abs(Date.parse(health.body.epg.lastUpdatedAt) - Date.now()) < 60_000);

    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes('EPG on'));
    assert.ok(html.includes('<b>3</b><span>EPG programmes from 1 cached Open-EPG guide</span>'));
    assert.ok(html.includes('Programme guide.</strong>'));

    // A second guide request inside the retry window behaves the same without new downloads.
    const second = await getJson(`${base}/catalog/tv/famelack-countries/date=${DAY_TODAY}.json`);
    assert.equal(second.response.status, 200);
    assert.deepEqual(second.body.metasDetailed.map((meta) => meta.id), [...BG_IDS, 'famelack:alphaUs001']);
    assert.deepEqual(second.body.metasDetailed.filter((meta) => meta.country === 'Bulgaria').map((meta) => meta.videos), [[], [], [], [], []]);
    assert.equal(epgCalls(famelack).length, 2);

    // Meta tolerates the failed guide for BG and uses the cached one for US.
    const failedMeta = await getJson(`${base}/meta/tv/famelack:bnt1bg001.json`);
    assert.equal(failedMeta.response.status, 200);
    assert.deepEqual(failedMeta.body.meta.videos, []);
    assert.deepEqual(failedMeta.body.meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
    assert.equal('defaultVideoId' in failedMeta.body.meta, false);

    const workingMeta = await getJson(`${base}/meta/tv/famelack:alphaUs001.json`);
    assert.equal(workingMeta.response.status, 200);
    assert.deepEqual(workingMeta.body.meta.videos.find((video) => video.title === 'Alpha Now'), {
      id: `famelack:alphaUs001:epg:${iso(ALPHA_NOW_START)}`,
      title: 'Alpha Now',
      released: iso(ALPHA_NOW_START),
      startTime: iso(ALPHA_NOW_START),
      endTime: iso(ALPHA_NOW_START + HOUR_MS),
      overview: 'Live from New York',
      genres: ['News'],
      thumbnail: 'https://img.example/alpha.png'
    });
    assert.deepEqual(epgCalls(famelack).length, 2);
  }, {
    overrides: {
      'epg:bulgaria.xml.gz': () => new Response('upstream down', {
        status: 500,
        headers: { 'content-type': 'text/plain' }
      })
    }
  });
});

test('meta and stream routes accept programme ids and meta lists on-now and upcoming programmes', async () => {
  await withEpgApp(async ({ base, famelack }) => {
    const metaRes = await getJson(`${base}/meta/tv/famelack:bnt1bg001.json`);
    assert.equal(metaRes.response.status, 200);
    assert.equal(metaRes.response.headers.get('cache-control'), 'public, max-age=300');
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz']);

    const { meta } = metaRes.body;
    assert.equal(meta.id, 'famelack:bnt1bg001');
    assert.equal(meta.type, 'tv');
    assert.equal(meta.name, 'BNT 1');
    assert.equal(meta.country, 'Bulgaria');
    assert.equal(meta.language, 'Bulgarian');
    assert.deepEqual(meta.genres, ['News', 'Top News']);
    assert.deepEqual(meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
    assert.equal('defaultVideoId' in meta, false);
    assert.ok(Array.isArray(meta.videos));

    const airing = {
      id: `famelack:bnt1bg001:epg:${iso(AIRING_START)}`,
      title: 'Airing Now',
      released: iso(AIRING_START),
      startTime: iso(AIRING_START),
      endTime: iso(AIRING_START + HOUR_MS),
      overview: 'Live from Sofia',
      genres: ['Новини', 'News'],
      thumbnail: 'https://img.example/airing.png'
    };
    const upNext = {
      id: `famelack:bnt1bg001:epg:${iso(UP_NEXT_START)}`,
      title: 'Up Next',
      released: iso(UP_NEXT_START),
      startTime: iso(UP_NEXT_START),
      endTime: iso(UP_NEXT_START + HOUR_MS),
      thumbnail: 'https://img.example/bnt1-guide.png'
    };
    assert.deepEqual(meta.videos.find((video) => video.title === 'Airing Now'), airing);
    assert.deepEqual(meta.videos.find((video) => video.title === 'Up Next'), upNext);
    assert.ok(titles(meta.videos).indexOf('Airing Now') < titles(meta.videos).indexOf('Up Next'));
    for (const video of meta.videos) {
      assert.equal(video.id, `famelack:bnt1bg001:epg:${video.startTime}`);
      assert.equal(video.released, video.startTime);
      assert.ok(Date.parse(video.startTime) < Date.parse(video.endTime));
    }

    // Requesting meta with the programme id resolves to the same channel.
    const viaGuideId = await getJson(`${base}/meta/tv/${airing.id}.json`);
    assert.equal(viaGuideId.response.status, 200);
    assert.equal(viaGuideId.response.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(viaGuideId.body.meta.id, 'famelack:bnt1bg001');
    assert.deepEqual(viaGuideId.body.meta.behaviorHints, { isLive: true, hasScheduledVideos: true });
    assert.deepEqual(viaGuideId.body.meta.videos.find((video) => video.title === 'Airing Now'), airing);
    assert.deepEqual(viaGuideId.body.meta.videos.find((video) => video.title === 'Up Next'), upNext);

    // Streaming a programme id plays the channel it belongs to.
    const streamRes = await getJson(`${base}/stream/tv/${airing.id}.json`);
    assert.equal(streamRes.response.status, 200);
    assert.equal(streamRes.response.headers.get('cache-control'), 'public, max-age=30');
    assert.equal(streamRes.body.streams.length, 1);
    const [stream] = streamRes.body.streams;
    assert.equal(stream.name, 'HLS');
    assert.equal(stream.title, 'HLS · cdn.example.com');
    assert.ok(stream.url.startsWith(`${PUBLIC}/relay/r/`));
    assert.equal(stream.url.includes('cdn.example.com'), false);
    const parts = stream.url.slice(PUBLIC.length).split('/');
    assert.equal(parts[1], 'relay');
    assert.equal(parts[2], 'r');
    assert.equal(parts[5], 'bnt1.m3u8');
    assert.match(stream.description, /^Live HLS stream from cdn\.example\.com\. Played through the add-on relay/);

    // Unknown channels and malformed programme ids are soft misses.
    for (const id of [
      'famelack:ghost001:epg:2026-12-26T11:00:00.000Z',
      'famelack::epg:2026-12-26T11:00:00.000Z'
    ]) {
      const missingMeta = await getJson(`${base}/meta/tv/${id}.json`);
      assert.equal(missingMeta.response.status, 200);
      assert.equal(missingMeta.response.headers.get('cache-control'), 'public, max-age=60');
      assert.deepEqual(missingMeta.body, { meta: null });
      const missingStream = await getJson(`${base}/stream/tv/${id}.json`);
      assert.equal(missingStream.response.status, 200);
      assert.deepEqual(missingStream.body, { streams: [] });
    }

    // Only the Bulgarian guide was needed; meta, stream and misses did not download more.
    assert.deepEqual(epgCalls(famelack), ['epg:bulgaria.xml.gz']);
  });
});

test('with EPG disabled the date extra is ignored, meta has no videos and no guide is ever requested', async () => {
  await withEpgApp(async ({ base, app, famelack }) => {
    assert.equal(app.epg, null);

    const manifest = await getJson(`${base}/manifest.json`);
    assert.equal('behaviorHints' in manifest.body, false);
    assert.match(manifest.body.description, /No EPG \/ programme guide\.$/);
    for (const catalog of manifest.body.catalogs) {
      assert.equal(catalog.extraSupported.includes('date'), false);
      assert.equal(catalog.extra.some((entry) => entry.name === 'date'), false);
    }

    const health = await getJson(`${base}/health`);
    assert.deepEqual(health.body.epg, { enabled: false });

    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes('EPG off'));
    assert.ok(html.includes('<b>Off</b><span>EPG programme guide (disabled)</span>'));
    assert.equal(html.includes('EPG data:'), false);

    const plain = await getJson(`${base}/catalog/tv/famelack-bulgaria.json`);
    const dated = await getJson(`${base}/catalog/tv/famelack-bulgaria/date=2026-12-26.json`);
    assert.equal(dated.response.status, 200);
    assert.deepEqual(Object.keys(dated.body), ['metas']);
    assert.deepEqual(dated.body, plain.body);
    assert.deepEqual(dated.body.metas.map((meta) => meta.id), BG_IDS);
    assert.equal('videos' in dated.body.metas[0], false);
    assert.equal('behaviorHints' in dated.body.metas[0], false);

    const metaRes = await getJson(`${base}/meta/tv/famelack:bnt1bg001.json`);
    assert.equal(metaRes.response.status, 200);
    const { meta } = metaRes.body;
    assert.equal(meta.id, 'famelack:bnt1bg001');
    assert.equal('videos' in meta, false);
    assert.equal('behaviorHints' in meta, false);
    assert.deepEqual(meta.genres, ['News', 'Top News']);

    const guideId = 'famelack:bnt1bg001:epg:2026-12-26T11:00:00.000Z';
    assert.deepEqual((await getJson(`${base}/meta/tv/${guideId}.json`)).body, metaRes.body);
    const streamRes = await getJson(`${base}/stream/tv/${guideId}.json`);
    assert.equal(streamRes.response.status, 200);
    assert.equal(streamRes.body.streams.length, 1);
    assert.match(streamRes.body.streams[0].url, /^https:\/\/addon\.example\.test\/relay\/r\//);

    assert.deepEqual(epgCalls(famelack), []);
  }, { epg: false });
});
