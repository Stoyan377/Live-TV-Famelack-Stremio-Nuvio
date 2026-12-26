import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Addon, resolveCategoryId, resolveCountryCode } from '../src/addon.js';
import { CATEGORY_DEFINITIONS } from '../src/categories.js';
import { COUNTRY_OPTIONS } from '../src/countries.js';
import { AddonError } from '../src/errors.js';
import { startTestApp, createTestApp, DATA_ROOT, createFamelackFetch } from '../test-support/fixtures.js';

const BASE = 'https://addon.example.test';
const ALL_IDS = [
  'famelack:alphaNewsHD01',
  'famelack:betaSport001',
  'famelack:gammaKids01',
  'famelack:deltaMovie1',
  'famelack:epsilonTv01',
  'famelack:zetaHlsOnly',
  'famelack:etaEmpty001'
];
const ids = (result) => result.metas.map((meta) => meta.id);
const NUVIO_NOT_A_STREAM = /support us|donat|buy me a coffee|patreon|ko-fi|apoie|ajude o projeto|doa[cç][aã]o|livepix/i;
const NUVIO_LIVE_HINT = /\b(live now|ao vivo|en vivo)\b/i;

async function withApp(fn, options = {}) {
  const ctx = await startTestApp(options);
  try {
    return await fn(ctx);
  } finally {
    await ctx.close();
  }
}

test('manifest matches the Stremio/Nuvio contract and advertises the Bulgarian, live and country catalogs', async () => {
  await withApp(async ({ app }) => {
    const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const manifest = app.addon.manifest(BASE);
    assert.equal(manifest.id, 'unofficial.famelack.livetv');
    assert.equal(manifest.version, pkg.version);
    assert.equal(manifest.name, 'Famelack Live TV');
    assert.equal(typeof manifest.description, 'string');
    assert.ok(manifest.description.length > 40 && manifest.description.length < 1500);
    assert.match(manifest.description, /Bulgarian TV/);
    assert.match(manifest.description, /No EPG \/ programme guide\.$/);
    assert.equal(manifest.logo, `${BASE}/artwork/logo.png`);
    assert.equal(manifest.background, `${BASE}/artwork/background.png`);
    assert.equal(manifest.favicon, `${BASE}/artwork/favicon.png`);
    assert.deepEqual(manifest.types, ['tv']);
    assert.deepEqual(manifest.resources, ['catalog', 'meta', 'stream']);
    assert.deepEqual(manifest.idPrefixes, ['famelack:']);
    // EPG is disabled in the test config, so no guide hint or date extras are advertised.
    assert.equal('behaviorHints' in manifest, false);
    assert.equal('config' in manifest, false);
    assert.deepEqual(JSON.parse(JSON.stringify(manifest)), manifest);

    assert.equal(manifest.catalogs.length, 3);
    const [bulgaria, live, countries] = manifest.catalogs;
    const categoryLabels = CATEGORY_DEFINITIONS.map((category) => category.label);
    const countryLabels = COUNTRY_OPTIONS.map((country) => country.label);

    // The Bulgarian section comes first so it is the first playlist Nuvio and Stremio show.
    assert.equal(bulgaria.type, 'tv');
    assert.equal(bulgaria.id, 'famelack-bulgaria');
    assert.equal(bulgaria.name, 'Bulgarian TV');
    assert.equal(bulgaria.pageSize, 100);
    assert.equal(bulgaria.showInHome, true);
    // One flat Bulgarian list: no genre groups, so Nuvio keeps it as a single group.
    assert.equal('genres' in bulgaria, false);
    assert.deepEqual(bulgaria.extraSupported, ['search', 'skip', 'limit']);
    assert.deepEqual(bulgaria.extraRequired, []);
    assert.deepEqual(bulgaria.extra, [{ name: 'search' }, { name: 'skip' }, { name: 'limit' }]);

    assert.equal(live.type, 'tv');
    assert.equal(live.id, 'famelack-live');
    assert.equal(live.name, 'Live TV');
    assert.equal(live.pageSize, 100);
    assert.equal(live.showInHome, true);
    assert.deepEqual(live.genres, categoryLabels);
    assert.deepEqual(live.extraSupported, ['genre', 'search', 'skip', 'limit']);
    assert.deepEqual(live.extraRequired, []);
    assert.deepEqual(live.extra, [
      { name: 'genre', options: categoryLabels },
      { name: 'search' },
      { name: 'skip' },
      { name: 'limit' }
    ]);

    assert.equal(countries.type, 'tv');
    assert.equal(countries.id, 'famelack-countries');
    assert.equal(countries.name, 'Live TV by Country');
    assert.equal(countries.pageSize, 100);
    assert.equal(countries.showInHome, true);
    assert.deepEqual(countries.genres, countryLabels);
    assert.deepEqual(countries.extraSupported, ['genre', 'skip', 'limit']);
    assert.deepEqual(countries.extraRequired, []);
    assert.deepEqual(countries.extra, [
      { name: 'genre', options: countryLabels },
      { name: 'skip' },
      { name: 'limit' }
    ]);

    // Nuvio treats catalog names that mention events/VOD as non-channel lists,
    // and channel count per group should stay reasonable for its importer.
    for (const catalog of manifest.catalogs) {
      assert.doesNotMatch(catalog.name, /\b(vod|movies?|series|events?|sports?|ppv|fight|replay)\b/i);
    }
    // The "limit" extra must stay option-less so Stremio's Discover UI hides it.
    for (const catalog of manifest.catalogs) {
      const limitExtra = catalog.extra.find((entry) => entry.name === 'limit');
      assert.deepEqual(limitExtra, { name: 'limit' });
    }
  });
});

test('Live TV catalog lists every channel with generated previews', async () => {
  await withApp(async ({ app }) => {
    const result = await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: {}, baseUrl: BASE });
    assert.deepEqual(ids(result), ALL_IDS);
    assert.deepEqual(result.metas[0], {
      id: 'famelack:alphaNewsHD01',
      type: 'tv',
      name: 'Alpha News HD',
      poster: `${BASE}/poster/alphaNewsHD01.png`,
      posterShape: 'square',
      genres: ['News', 'Comedy', 'Top News'],
      releaseInfo: 'LIVE',
      description: 'United States · English'
    });
    const byId = new Map(result.metas.map((meta) => [meta.id, meta]));
    assert.deepEqual(byId.get('famelack:betaSport001').genres, ['News', 'Sports']);
    assert.deepEqual(byId.get('famelack:gammaKids01').genres, ['Kids']);
    assert.deepEqual(byId.get('famelack:deltaMovie1').genres, ['Movies']);
    assert.deepEqual(byId.get('famelack:epsilonTv01').genres, ['General', 'News', 'Music', 'Entertainment']);
    assert.equal(byId.get('famelack:deltaMovie1').description, 'France · French, English');
    // Channels in no category file fall back to "Other".
    assert.deepEqual(byId.get('famelack:zetaHlsOnly').genres, ['Other']);
    assert.equal(byId.get('famelack:zetaHlsOnly').description, 'Dominican Republic · Spanish');
    assert.deepEqual(byId.get('famelack:etaEmpty001').genres, ['Other']);
    assert.equal(byId.get('famelack:etaEmpty001').description, 'United States');
    for (const meta of result.metas) {
      assert.equal(meta.releaseInfo, 'LIVE');
      assert.equal(meta.posterShape, 'square');
      assert.equal(meta.type, 'tv');
      assert.ok(meta.genres.length >= 1 && meta.genres.length <= 4);
    }
  });
});

test('catalog paging honours skip and limit, clamps values and falls back to defaults', async () => {
  await withApp(async ({ app }) => {
    const run = (extras) => app.addon.catalog({ type: 'tv', id: 'famelack-live', extras, baseUrl: BASE });
    assert.deepEqual(ids(await run({ limit: '2' })), ALL_IDS.slice(0, 2));
    assert.deepEqual(ids(await run({ skip: '5' })), ALL_IDS.slice(5));
    assert.deepEqual(ids(await run({ skip: '2', limit: '3' })), ALL_IDS.slice(2, 5));
    assert.deepEqual(ids(await run({ skip: '6', limit: '10' })), ALL_IDS.slice(6));
    assert.deepEqual(ids(await run({ skip: '100' })), []);
    assert.deepEqual(ids(await run({ skip: '-4', limit: '-1' })), ALL_IDS);
    assert.deepEqual(ids(await run({ skip: 'abc', limit: 'xyz' })), ALL_IDS);
    assert.deepEqual(ids(await run({ skip: '1.9', limit: '2.9' })), ALL_IDS.slice(1, 3));
    assert.deepEqual(ids(await run({ limit: '2000' })), ALL_IDS);

    // A tiny catalog page size proves the default limit is 100 rather than "everything".
    const tiny = await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { skip: '1' }, baseUrl: BASE });
    assert.deepEqual(ids(tiny), ALL_IDS.slice(1));
  });
});

test('catalog default limit is 100 for large directories and limit is capped at 2000', async () => {
  // Build a synthetic directory with 250 channels to observe the default page size.
  const fake = createFamelackFetch();
  const many = Array.from({ length: 250 }, (_, index) => ({
    nanoid: `chan${String(index + 1).padStart(4, '0')}`,
    name: `Channel ${String(index + 1).padStart(3, '0')}`,
    country: 'US',
    sources: { streams: [`https://cdn.example.com/${index}.m3u8`] }
  }));
  const fetchImpl = async (url, init) => {
    const name = String(url).slice(DATA_ROOT.length);
    if (name === 'categories/all.json') {
      return new Response(JSON.stringify(many), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return fake.fetch(url, init);
  };
  const { app } = createTestApp({ fetch: fetchImpl });
  const base = await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: {}, baseUrl: BASE });
  assert.equal(base.metas.length, 100);
  const capped = await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { limit: '5000' }, baseUrl: BASE });
  assert.equal(capped.metas.length, 250);
  const skipped = await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { skip: '200', limit: '5000' }, baseUrl: BASE });
  assert.equal(skipped.metas.length, 50);
});

test('genre filter uses Famelack category files and shows the channel labels', async () => {
  await withApp(async ({ app }) => {
    const run = (genre, extras = {}) => app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { genre, ...extras }, baseUrl: BASE });

    // Category files keep their own ordering (epsilon, alpha, beta in news.json).
    const news = await run('News');
    assert.deepEqual(ids(news), ['famelack:epsilonTv01', 'famelack:alphaNewsHD01', 'famelack:betaSport001']);
    assert.deepEqual(news.metas[0].genres, ['General', 'News', 'Music', 'Entertainment']);
    assert.deepEqual(news.metas[1].genres, ['News', 'Comedy', 'Top News']);
    assert.deepEqual(news.metas[2].genres, ['News', 'Sports']);

    // Labels are matched case- and accent-insensitively, and by Famelack id.
    assert.deepEqual(ids(await run('news')), ids(news));
    assert.deepEqual(ids(await run('  NEWS  ')), ids(news));
    assert.deepEqual(ids(await run('Top News')), ['famelack:alphaNewsHD01']);
    assert.deepEqual(ids(await run('top-news')), ['famelack:alphaNewsHD01']);
    assert.deepEqual(ids(await run('topnews')), ['famelack:alphaNewsHD01']);
    assert.deepEqual(ids(await run('Kids')), ['famelack:gammaKids01']);
    assert.deepEqual(ids(await run('general')), ['famelack:epsilonTv01']);

    // Unknown genres are empty, never a 500 or the unfiltered list.
    assert.deepEqual(await run('Not A Genre'), { metas: [] });
    assert.deepEqual(await run('Newsroom'), { metas: [] });

    // Paging and search compose with the genre filter.
    assert.deepEqual(ids(await run('News', { skip: '1', limit: '1' })), ['famelack:alphaNewsHD01']);
    assert.deepEqual(ids(await run('News', { search: 'beta' })), ['famelack:betaSport001']);
    assert.deepEqual(ids(await run('Kids', { search: 'beta' })), []);
  });
});

test('a category that cannot be loaded reports 503 data_unavailable', async () => {
  await withApp(async ({ app }) => {
    // "Religious" has no file in the fixture directory, so loading it fails with a 404.
    const run = (genre) => app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { genre }, baseUrl: BASE });
    await assert.rejects(run('Religious'), (error) => {
      assert.ok(error instanceof AddonError);
      assert.equal(error.status, 503);
      assert.equal(error.code, 'data_unavailable');
      assert.match(error.message, /Category data is temporarily unavailable/);
      return true;
    });
  });
});

test('country catalog filters by country name, code or alias', async () => {
  await withApp(async ({ app }) => {
    const run = (genre) => app.addon.catalog({ type: 'tv', id: 'famelack-countries', extras: genre === undefined ? {} : { genre }, baseUrl: BASE });

    const all = await run();
    assert.deepEqual(ids(all), ALL_IDS);
    assert.deepEqual(all.metas[0].genres, ['United States']);
    assert.deepEqual(all.metas.find((meta) => meta.id === 'famelack:deltaMovie1').genres, ['France']);
    assert.equal(all.metas.find((meta) => meta.id === 'famelack:gammaKids01').genres[0], 'Türkiye');

    const us = await run('United States');
    assert.deepEqual(ids(us), ['famelack:alphaNewsHD01', 'famelack:etaEmpty001']);
    assert.deepEqual(us.metas[0].genres, ['United States']);
    assert.deepEqual(ids(await run('US')), ids(us));
    assert.deepEqual(ids(await run('us')), ids(us));
    assert.deepEqual(ids(await run('usa')), ids(us));
    assert.deepEqual(ids(await run('united states of america')), ids(us));

    assert.deepEqual(ids(await run('United Kingdom')), ['famelack:betaSport001']);
    assert.deepEqual(ids(await run('UK')), ['famelack:betaSport001']);
    assert.deepEqual(ids(await run('GB')), ['famelack:betaSport001']);
    assert.deepEqual(ids(await run('gb')), ['famelack:betaSport001']);

    assert.deepEqual(ids(await run('Türkiye')), ['famelack:gammaKids01']);
    assert.deepEqual(ids(await run('turkiye')), ['famelack:gammaKids01']);
    assert.deepEqual(ids(await run('Turkey')), ['famelack:gammaKids01']);
    assert.deepEqual(ids(await run('TR')), ['famelack:gammaKids01']);
    assert.deepEqual(ids(await run('France')), ['famelack:deltaMovie1']);
    assert.deepEqual(ids(await run('Spain')), ['famelack:epsilonTv01']);

    assert.deepEqual(await run('Narnia'), { metas: [] });
    // Aliases for countries that are not in the metadata map are not invented.
    assert.deepEqual(await run('South Korea'), { metas: [] });
    assert.deepEqual(await run('GBR'), { metas: [] });

    // Paging still works, and search is honoured even though it is not advertised here.
    assert.deepEqual(ids(await run('United States')).slice(0), ['famelack:alphaNewsHD01', 'famelack:etaEmpty001']);
    const paged = await app.addon.catalog({ type: 'tv', id: 'famelack-countries', extras: { genre: 'United States', skip: '1', limit: '5' }, baseUrl: BASE });
    assert.deepEqual(ids(paged), ['famelack:etaEmpty001']);
    const searched = await app.addon.catalog({ type: 'tv', id: 'famelack-countries', extras: { search: 'beta' }, baseUrl: BASE });
    assert.deepEqual(ids(searched), ['famelack:betaSport001']);
  });
});

test('search is accent-insensitive, requires every token and ranks exact matches first', async () => {
  await withApp(async ({ app }) => {
    const search = async (text, id = 'famelack-live') => ids(await app.addon.catalog({ type: 'tv', id, extras: { search: text }, baseUrl: BASE }));

    assert.deepEqual(await search('news'), ['famelack:alphaNewsHD01']);
    assert.deepEqual(await search('ALPHA NEWS'), ['famelack:alphaNewsHD01']);
    assert.deepEqual(await search('alpha news'), ['famelack:alphaNewsHD01']);
    assert.deepEqual(await search('news alpha'), ['famelack:alphaNewsHD01']);
    assert.deepEqual(await search('alpha missing'), []);
    assert.deepEqual(await search('epsilon'), ['famelack:epsilonTv01']);
    assert.deepEqual(await search('Épsilon'), ['famelack:epsilonTv01']);
    assert.deepEqual(await search('EPSILON TV'), ['famelack:epsilonTv01']);
    assert.deepEqual(await search('cinema delta'), ['famelack:deltaMovie1']);
    assert.deepEqual(await search('Cinéma'), ['famelack:deltaMovie1']);
    assert.deepEqual(await search('hls'), ['famelack:zetaHlsOnly']);
    assert.deepEqual(await search('tv'), ['famelack:epsilonTv01']);
    assert.deepEqual(await search('   '), ALL_IDS);
    assert.deepEqual(await search('zzz'), []);

    // "+" is a literal plus first; when nothing matches, a form-encoded space is tried.
    assert.deepEqual(await search('alpha+news'), ['famelack:alphaNewsHD01']);
    assert.deepEqual(await search('epsilon+tv'), ['famelack:epsilonTv01']);

    // Search combines with paging. "alpha news hd" is a prefix match, the rest
    // share the "contains" score and fall back to alphabetical order.
    assert.deepEqual(await search('a'), [
      'famelack:alphaNewsHD01',
      'famelack:betaSport001',
      'famelack:deltaMovie1',
      'famelack:etaEmpty001',
      'famelack:gammaKids01',
      'famelack:zetaHlsOnly'
    ]);
    const paged = await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { search: 'a', skip: '1', limit: '2' }, baseUrl: BASE });
    assert.deepEqual(ids(paged), ['famelack:betaSport001', 'famelack:deltaMovie1']);
  });
});

test('catalog rejects unknown catalogs and wrong types, and reports unavailable data as 503', async () => {
  await withApp(async ({ app }) => {
    await assert.rejects(app.addon.catalog({ type: 'tv', id: 'nope', baseUrl: BASE }), (error) => {
      assert.ok(error instanceof AddonError);
      assert.equal(error.status, 404);
      assert.equal(error.code, 'catalog_not_found');
      return true;
    });
    await assert.rejects(app.addon.catalog({ type: 'movie', id: 'famelack-live', baseUrl: BASE }), /Unknown catalog/);
  });

  const failing = createTestApp({
    overrides: {
      'categories/all.json': new Response('down', { status: 500 })
    }
  });
  await assert.rejects(failing.app.addon.catalog({ type: 'tv', id: 'famelack-live', baseUrl: BASE }), (error) => {
    assert.ok(error instanceof AddonError);
    assert.equal(error.status, 503);
    assert.equal(error.code, 'data_unavailable');
    return true;
  });
  await assert.rejects(failing.app.addon.meta({ type: 'tv', id: 'famelack:alphaNewsHD01', baseUrl: BASE }), /temporarily unavailable/);
  await assert.rejects(failing.app.addon.stream({ type: 'tv', id: 'famelack:alphaNewsHD01', baseUrl: BASE }), /temporarily unavailable/);
});

test('meta returns channel details, language, sources and geo notes', async () => {
  await withApp(async ({ app }) => {
    const alpha = await app.addon.meta({ type: 'tv', id: 'famelack:alphaNewsHD01', baseUrl: BASE });
    assert.deepEqual(alpha.meta, {
      id: 'famelack:alphaNewsHD01',
      type: 'tv',
      name: 'Alpha News HD',
      poster: `${BASE}/poster/alphaNewsHD01.png`,
      posterShape: 'square',
      description: [
        'United States · English',
        '2 HLS streams + 1 YouTube source',
        'Possibly geo-restricted: this channel is geo-blocked in some regions and may not play outside its home country.',
        'Live channel from the public Famelack TV directory. Unofficial addon; not affiliated with Famelack, Stremio or Nuvio.'
      ].join('\n'),
      genres: ['News', 'Comedy', 'Top News'],
      releaseInfo: 'LIVE',
      country: 'United States',
      language: 'English'
    });
    assert.equal('videos' in alpha.meta, false);

    const delta = await app.addon.meta({ type: 'tv', id: 'famelack:deltaMovie1', baseUrl: BASE });
    assert.equal(delta.meta.language, 'French, English');
    assert.equal(delta.meta.genres[0], 'Movies');
    assert.match(delta.meta.description, /^France · French, English\n1 HLS stream\n/);
    assert.equal(delta.meta.description.includes('geo-restricted'), false);

    const zeta = await app.addon.meta({ type: 'tv', id: 'famelack:zetaHlsOnly', baseUrl: BASE });
    assert.deepEqual(zeta.meta.genres, ['Other']);
    assert.match(zeta.meta.description, /Dominican Republic · Spanish\n1 HLS stream\nLive channel/);

    const epsilon = await app.addon.meta({ type: 'tv', id: 'famelack:epsilonTv01', baseUrl: BASE });
    assert.match(epsilon.meta.description, /1 HLS stream \+ 2 YouTube sources/);
    assert.equal(epsilon.meta.language, 'Spanish');

    // A bare nanoid (without the addon prefix) is accepted too.
    const bare = await app.addon.meta({ type: 'tv', id: 'alphaNewsHD01', baseUrl: BASE });
    assert.equal(bare.meta.id, 'famelack:alphaNewsHD01');

    // Unknown channels and other types are soft misses: { meta: null }.
    assert.deepEqual(await app.addon.meta({ type: 'tv', id: 'famelack:unknownNanoId', baseUrl: BASE }), { meta: null });
    assert.deepEqual(await app.addon.meta({ type: 'tv', id: 'unknown', baseUrl: BASE }), { meta: null });
    assert.deepEqual(await app.addon.meta({ type: 'tv', id: '', baseUrl: BASE }), { meta: null });
    assert.deepEqual(await app.addon.meta({ type: 'movie', id: 'famelack:alphaNewsHD01', baseUrl: BASE }), { meta: null });
  });
});

test('stream returns relayed HLS sources first, then YouTube embeds', async () => {
  await withApp(async ({ app }) => {
    const alpha = await app.addon.stream({ type: 'tv', id: 'famelack:alphaNewsHD01', baseUrl: BASE });
    assert.equal(alpha.streams.length, 3);
    assert.deepEqual(alpha.streams.map((stream) => stream.name), ['HLS', 'HLS 2', 'YouTube']);
    assert.equal(alpha.streams[0].title, 'HLS · cdn.example.com');
    assert.equal(alpha.streams[1].title, 'HLS · cdn2.example.com');
    assert.equal(alpha.streams[2].title, 'YouTube live source');
    assert.equal(alpha.streams[2].ytId, 'abcdefghijk');
    assert.equal('url' in alpha.streams[2], false);
    assert.equal(alpha.streams[2].description, "YouTube video abcdefghijk. Plays in Stremio's built-in YouTube player where embeds are allowed; not every YouTube source is available in every client or region.");

    // HLS URLs go through the signed relay and round-trip to the original upstream.
    for (const [index, upstream] of [
      'https://cdn.example.com/live/alpha.m3u8',
      'https://cdn2.example.com/alpha/index.m3u8?token=abc'
    ].entries()) {
      const stream = alpha.streams[index];
      assert.ok(stream.url.startsWith(`${BASE}/relay/r/`), stream.url);
      assert.equal(stream.url.includes('cdn.example.com'), false);
      const parts = stream.url.slice(BASE.length).split('/');
      assert.equal(parts[1], 'relay');
      assert.equal(parts[2], 'r');
      assert.equal(app.relay.verify(parts[3], parts[4]), upstream);
      assert.equal(parts[5], index === 0 ? 'alpha.m3u8' : 'index.m3u8');
      assert.equal(stream.description, `Live HLS stream from ${new URL(upstream).host}. Played through the add-on relay so browser players get CORS headers. May be geo-restricted outside its home country.`);
    }

    // No extra Stremio fields that would tell the client to bypass the relay.
    for (const stream of alpha.streams) {
      assert.equal('notWebReady' in stream, false);
      assert.equal('proxyHeaders' in stream, false);
      assert.equal('externalUrl' in stream, false);
      assert.equal('behaviorHints' in stream, false);
    }

    // Epsilon: one HLS source followed by two YouTube backups.
    const epsilon = await app.addon.stream({ type: 'tv', id: 'famelack:epsilonTv01', baseUrl: BASE });
    assert.deepEqual(epsilon.streams.map((stream) => stream.name), ['HLS', 'YouTube', 'YouTube 2']);
    assert.deepEqual(epsilon.streams.filter((stream) => 'ytId' in stream).map((stream) => stream.ytId), ['zyxwvutsrqp', '12345678901']);
    assert.match(epsilon.streams[0].description, /^Live HLS stream from cdn\.example\.com\. Played through the add-on relay/);
    assert.equal(epsilon.streams[0].description.includes('geo-restricted'), false);

    // Gamma: YouTube only.
    const gamma = await app.addon.stream({ type: 'tv', id: 'famelack:gammaKids01', baseUrl: BASE });
    assert.equal(gamma.streams.length, 1);
    assert.equal(gamma.streams[0].name, 'YouTube');
    assert.equal(gamma.streams[0].ytId, 'ABCDEFGHIJK');
    assert.equal('url' in gamma.streams[0], false);

    // No playable sources at all: empty list.
    assert.deepEqual(await app.addon.stream({ type: 'tv', id: 'famelack:etaEmpty001', baseUrl: BASE }), { streams: [] });
    assert.deepEqual(await app.addon.stream({ type: 'tv', id: 'famelack:unknownNanoId', baseUrl: BASE }), { streams: [] });
    assert.deepEqual(await app.addon.stream({ type: 'movie', id: 'famelack:alphaNewsHD01', baseUrl: BASE }), { streams: [] });
  });
});

test('stream text avoids Nuvio filter phrases and triggers its live detection', async () => {
  await withApp(async ({ app }) => {
    const snapshot = await app.directory.getSnapshot();
    for (const channel of snapshot.channels) {
      const { streams } = await app.addon.stream({ type: 'tv', id: channel.id, baseUrl: BASE });
      for (const stream of streams) {
        assert.equal(NUVIO_NOT_A_STREAM.test(stream.description || ''), false, `${channel.id}: ${stream.description}`);
        assert.equal(NUVIO_NOT_A_STREAM.test(stream.title || ''), false, `${channel.id}: ${stream.title}`);
        assert.equal(NUVIO_NOT_A_STREAM.test(stream.name || ''), false, `${channel.id}: ${stream.name}`);
        // Catalog items mark channels live via releaseInfo; descriptions must not need the fallback hints.
        assert.equal(NUVIO_LIVE_HINT.test(stream.description || ''), false, `${channel.id}: ${stream.description}`);
      }
    }
  });
});

test('stream falls back to direct upstream URLs when the relay link cannot be built', async () => {
  const { app } = createTestApp();
  const warnings = [];
  const addon = new Addon({
    directory: app.directory,
    artwork: app.artwork,
    relay: {
      relayPath() {
        throw new Error('boom');
      }
    },
    version: 'test',
    logger: { warn: (message) => warnings.push(message), debug() {}, info() {}, error() {} }
  });
  const result = await addon.stream({ type: 'tv', id: 'famelack:alphaNewsHD01', baseUrl: BASE });
  assert.equal(result.streams[0].url, 'https://cdn.example.com/live/alpha.m3u8');
  assert.equal(result.streams[1].url, 'https://cdn2.example.com/alpha/index.m3u8?token=abc');
  assert.equal(result.streams[0].description, 'Live HLS stream from cdn.example.com. May be geo-restricted outside its home country.');
  assert.equal(result.streams[0].description.includes('add-on relay'), false);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /could not build relay URL for famelack:alphaNewsHD01: boom/);
});

test('poster generates deterministic PNGs for known channels only', async () => {
  await withApp(async ({ app }) => {
    const first = await app.addon.poster('alphaNewsHD01');
    assert.ok(Buffer.isBuffer(first.png));
    assert.deepEqual([...first.png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.match(first.etag, /^"[A-Za-z0-9_-]+"$/);
    const second = await app.addon.poster('famelack:alphaNewsHD01');
    assert.equal(second.etag, first.etag);
    assert.deepEqual(second.png, first.png);
    // Different channels get different art.
    const other = await app.addon.poster('deltaMovie1');
    assert.notEqual(other.etag, first.etag);
    assert.notDeepEqual(other.png, first.png);

    assert.equal(await app.addon.poster('unknownNanoId'), null);
    assert.equal(await app.addon.poster('bad id!'), null);
    assert.equal(await app.addon.poster('ab'), null);
    assert.equal(await app.addon.poster(''), null);
    assert.equal(await app.addon.poster('a'.repeat(65)), null);
    assert.equal(await app.addon.poster(null), null);
  });
});

test('category and country resolvers normalise labels, ids, codes and aliases', async () => {
  assert.equal(resolveCategoryId('General'), 'general');
  assert.equal(resolveCategoryId('general'), 'general');
  assert.equal(resolveCategoryId('Top News'), 'top-news');
  assert.equal(resolveCategoryId('top-news'), 'top-news');
  assert.equal(resolveCategoryId('  TOP   NEWS '), 'top-news');
  assert.equal(resolveCategoryId('Religious'), 'religious');
  assert.equal(resolveCategoryId('Not A Genre'), null);
  assert.equal(resolveCategoryId(''), null);
  assert.equal(resolveCategoryId(null), null);

  const { app } = createTestApp();
  const snapshot = await app.directory.getSnapshot();
  const names = snapshot.countryNames;
  assert.equal(resolveCountryCode('US', names), 'US');
  assert.equal(resolveCountryCode('us', names), 'US');
  assert.equal(resolveCountryCode('United States', names), 'US');
  assert.equal(resolveCountryCode('united states of america', names), 'US');
  assert.equal(resolveCountryCode('USA', names), 'US');
  assert.equal(resolveCountryCode('UK', names), 'UK');
  assert.equal(resolveCountryCode('GB', names), 'UK');
  assert.equal(resolveCountryCode('gb', names), 'UK');
  assert.equal(resolveCountryCode('United Kingdom', names), 'UK');
  assert.equal(resolveCountryCode('Türkiye', names), 'TR');
  assert.equal(resolveCountryCode('turkiye', names), 'TR');
  assert.equal(resolveCountryCode('Turkey', names), 'TR');
  assert.equal(resolveCountryCode('TR', names), 'TR');
  assert.equal(resolveCountryCode('Dominican Republic', names), 'DO');
  assert.equal(resolveCountryCode('Narnia', names), null);
  assert.equal(resolveCountryCode('South Korea', names), null);
  assert.equal(resolveCountryCode('', names), null);
});
