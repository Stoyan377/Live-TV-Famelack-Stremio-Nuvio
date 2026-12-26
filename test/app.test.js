import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { getBaseUrl, parseExtras, VERSION, startServer } from '../src/app.js';
import { renderSetupPage } from '../src/setup.js';
import { AddonError } from '../src/errors.js';
import { createTestApp, createFamelackFetch, startTestApp, testConfig, getJson, listen } from '../test-support/fixtures.js';

const PUBLIC = 'https://addon.example.test';
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function assertCors(response) {
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.match(response.headers.get('access-control-allow-methods'), /GET, HEAD, OPTIONS/);
  assert.match(response.headers.get('access-control-allow-headers'), /Range/);
  assert.match(response.headers.get('access-control-expose-headers'), /ETag/);
  assert.equal(response.headers.get('access-control-max-age'), '86400');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
}

test('getBaseUrl prefers PUBLIC_URL, then forwarded headers, then the Host header', () => {
  const req = (headers = {}, encrypted = false) => ({ headers, socket: { encrypted } });
  assert.equal(getBaseUrl(req({ host: 'localhost:7000' }), { port: 7000 }), 'http://localhost:7000');
  assert.equal(getBaseUrl(req({ host: 'tv.example.com' }, true), {}), 'https://tv.example.com');
  assert.equal(getBaseUrl(req({ host: 'tv.example.com:8443' }), {}), 'http://tv.example.com:8443');
  assert.equal(getBaseUrl(req({ host: '[::1]:7000' }), {}), 'http://[::1]:7000');
  assert.equal(getBaseUrl(req({}), { port: 8123 }), 'http://localhost:8123');

  // Reverse proxies send comma-separated lists; the first value wins.
  assert.equal(
    getBaseUrl(req({ 'x-forwarded-proto': 'https, http', 'x-forwarded-host': 'tv.example.com, internal:7000' }), {}),
    'https://tv.example.com'
  );
  assert.equal(
    getBaseUrl(req({ host: 'internal:7000', 'x-forwarded-host': 'public.example.com', 'x-forwarded-proto': 'https' }), {}),
    'https://public.example.com'
  );
  // Unsupported or missing forwarded proto falls back to the socket / Host header.
  assert.equal(getBaseUrl(req({ host: 'tv.example.com', 'x-forwarded-proto': 'ftp' }), {}), 'http://tv.example.com');
  assert.equal(getBaseUrl(req({ host: 'tv.example.com', 'x-forwarded-proto': 'HTTPS' }), {}), 'https://tv.example.com');

  // Bad Host headers are ignored in favour of a safe local fallback.
  for (const host of ['evil host/', 'a b', 'x'.repeat(300), 'host<script>', '']) {
    assert.equal(getBaseUrl(req({ host }), { port: 7000 }), 'http://localhost:7000', host);
  }

  // An explicit PUBLIC_URL always wins, even over proxy headers.
  assert.equal(
    getBaseUrl(req({ host: 'internal:7000', 'x-forwarded-host': 'other.example.com' }), { publicUrl: 'https://public.example.com' }),
    'https://public.example.com'
  );
});

test('parseExtras decodes once, keeps "+" literal and lowercases keys', () => {
  assert.deepEqual(parseExtras('genre=Top%20News&skip=100&limit=2000'), { genre: 'Top News', skip: '100', limit: '2000' });
  assert.deepEqual(parseExtras('search=Canal+'), { search: 'Canal+' });
  assert.deepEqual(parseExtras('search=a%2Bb'), { search: 'a+b' });
  assert.deepEqual(parseExtras('search=100%25'), { search: '100%' });
  assert.deepEqual(parseExtras('Genre=News&GENRE=Sports'), { genre: 'Sports' });
  assert.deepEqual(parseExtras('&&genre=Kids&&'), { genre: 'Kids' });
  assert.deepEqual(parseExtras('flag'), { flag: '' });
  assert.deepEqual(parseExtras('=x&genre=a=b'), { genre: 'a=b' });
  // Malformed percent-escapes are kept as written rather than throwing here.
  assert.deepEqual(parseExtras('genre=%E0%A4%A'), { genre: '%E0%A4%A' });
  assert.deepEqual(parseExtras(''), {});
  assert.deepEqual(parseExtras(undefined), {});
  assert.deepEqual(parseExtras(null), {});
});

test('VERSION comes from package.json', async () => {
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
});

test('manifest route serves JSON with CORS and cache headers, and answers HEAD', async () => {
  await withApp(async ({ base }) => {
    const { response, body, text } = await getJson(`${base}/manifest.json`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
    assertCors(response);
    assert.equal(body.id, 'unofficial.famelack.livetv');
    assert.equal(body.logo, `${PUBLIC}/artwork/logo.png`);
    assert.equal(body.background, `${PUBLIC}/artwork/background.png`);
    assert.equal(body.favicon, `${PUBLIC}/artwork/favicon.png`);
    assert.deepEqual(body.catalogs.map((catalog) => catalog.id), ['famelack-bulgaria', 'famelack-live', 'famelack-countries']);
    assert.equal(body.catalogs[0].name, 'Bulgarian TV');
    assert.equal(body.catalogs[1].extra[0].options[0], 'General');
    assert.equal(body.catalogs[1].extra[0].options.includes('Top News'), true);

    const head = await fetch(`${base}/manifest.json`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(head.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(text)));
    assertCors(head);
    assert.equal(await head.text(), '');
  });
});

test('manifest URLs are derived from the request when PUBLIC_URL is not configured', async () => {
  await withApp(async ({ base }) => {
    const { body } = await getJson(`${base}/manifest.json`);
    assert.equal(body.logo, `${base}/artwork/logo.png`);
    assert.equal(body.background, `${base}/artwork/background.png`);
    const catalog = await getJson(`${base}/catalog/tv/famelack-live/limit=2.json`);
    assert.ok(catalog.body.metas[0].poster.startsWith(`${base}/poster/`));
    const stream = await getJson(`${base}/stream/tv/famelack:alphaNewsHD01.json`);
    assert.ok(stream.body.streams[0].url.startsWith(`${base}/relay/r/`));
    const setup = await getJson(`${base}/`);
    assert.ok(setup.text.includes(`http://127.0.0.1:${new URL(base).port}/manifest.json`));
  }, { config: { publicUrl: '' } });
});

test('catalog routes page through channels and accept extras in the path', async () => {
  await withApp(async ({ base }) => {
    const all = await getJson(`${base}/catalog/tv/famelack-live.json`);
    assert.equal(all.response.status, 200);
    assert.equal(all.response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(all.response.headers.get('cache-control'), 'public, max-age=300');
    assertCors(all.response);
    assert.equal(all.body.metas.length, 7);
    for (const meta of all.body.metas) {
      assert.ok(meta.poster.startsWith(`${PUBLIC}/poster/`));
      assert.equal(meta.posterShape, 'square');
    }

    const page = await getJson(`${base}/catalog/tv/famelack-live/skip=5&limit=2.json`);
    assert.deepEqual(page.body.metas.map((meta) => meta.id), ['famelack:zetaHlsOnly', 'famelack:etaEmpty001']);

    const topNews = await getJson(`${base}/catalog/tv/famelack-live/genre=Top%20News&skip=0&limit=1.json`);
    assert.deepEqual(topNews.body.metas.map((meta) => meta.id), ['famelack:alphaNewsHD01']);

    // Nuvio/URLEncoder style: spaces as %20 and a literal "+" would be %2B.
    const search = await getJson(`${base}/catalog/tv/famelack-live/search=alpha%20news&limit=5.json`);
    assert.deepEqual(search.body.metas.map((meta) => meta.id), ['famelack:alphaNewsHD01']);
    const accented = await getJson(`${base}/catalog/tv/famelack-live/search=%C3%89psilon.json`);
    assert.deepEqual(accented.body.metas.map((meta) => meta.id), ['famelack:epsilonTv01']);

    // A literal plus in the path is not turned into a space by the HTTP layer.
    const plus = await getJson(`${base}/catalog/tv/famelack-live/search=epsilon+tv.json`);
    assert.deepEqual(plus.body.metas.map((meta) => meta.id), ['famelack:epsilonTv01']);

    // Genres may be a label, an id, or loosely spelled.
    for (const genre of ['Top%20News', 'top-news', 'topnews', 'TOP%20NEWS']) {
      const res = await getJson(`${base}/catalog/tv/famelack-live/genre=${genre}.json`);
      assert.deepEqual(res.body.metas.map((meta) => meta.id), ['famelack:alphaNewsHD01'], genre);
    }

    // Unknown genre is an empty page with 200, not an error.
    const unknown = await getJson(`${base}/catalog/tv/famelack-live/genre=Nonexistent.json`);
    assert.equal(unknown.response.status, 200);
    assert.deepEqual(unknown.body, { metas: [] });

    // Type is matched case-insensitively; trailing slashes are tolerated.
    const upperType = await getJson(`${base}/catalog/TV/famelack-live/limit=1.json`);
    assert.equal(upperType.response.status, 200);
    assert.equal(upperType.body.metas.length, 1);
    const trailing = await getJson(`${base}/catalog/tv/famelack-live.json/`);
    assert.equal(trailing.response.status, 200);
    assert.equal(trailing.body.metas.length, 7);

    // Extras also work as a query string (kept only when not already in the path).
    const query = await getJson(`${base}/catalog/tv/famelack-countries.json?genre=T%C3%BCrkiye`);
    assert.deepEqual(query.body.metas.map((meta) => meta.id), ['famelack:gammaKids01']);
    assert.deepEqual(query.body.metas[0].genres, ['Türkiye']);
    const precedence = await getJson(`${base}/catalog/tv/famelack-live/genre=Kids.json?genre=News`);
    assert.deepEqual(precedence.body.metas.map((meta) => meta.id), ['famelack:gammaKids01']);

    // Nuvio limits paging requests to 2000 items.
    const big = await getJson(`${base}/catalog/tv/famelack-live/limit=2000.json`);
    assert.equal(big.body.metas.length, 7);
  });
});

test('unknown catalogs and wrong types return JSON 404 with CORS', async () => {
  await withApp(async ({ base }) => {
    const cases = [
      [`${base}/catalog/tv/nope.json`, 'Unknown catalog: tv/nope'],
      [`${base}/catalog/movie/famelack-live.json`, 'Unknown catalog: movie/famelack-live'],
      [`${base}/catalog/tv/nope/genre=News.json`, 'Unknown catalog: tv/nope']
    ];
    for (const [url, message] of cases) {
      const res = await getJson(url);
      assert.equal(res.response.status, 404, url);
      assert.deepEqual(res.body, { error: message, code: 'catalog_not_found' });
      assert.equal(res.response.headers.get('cache-control'), 'no-store');
      assert.equal(res.response.headers.get('content-type'), 'application/json; charset=utf-8');
      assertCors(res.response);
    }

    for (const path of ['/catalog/tv.json', '/catalog/tv/famelack-live/a/b.json', '/catalog']) {
      const res = await getJson(base + path);
      assert.equal(res.response.status, 404, path);
      assert.deepEqual(res.body, { error: 'Unknown catalog route', code: 'not_found' });
      assertCors(res.response);
    }
  });
});

test('meta route returns details, soft misses and cache lifetimes', async () => {
  await withApp(async ({ base }) => {
    const found = await getJson(`${base}/meta/tv/famelack:alphaNewsHD01.json`);
    assert.equal(found.response.status, 200);
    assert.equal(found.response.headers.get('cache-control'), 'public, max-age=300');
    assertCors(found.response);
    assert.equal(found.body.meta.id, 'famelack:alphaNewsHD01');
    assert.equal(found.body.meta.name, 'Alpha News HD');
    assert.equal(found.body.meta.type, 'tv');
    assert.equal(found.body.meta.poster, `${PUBLIC}/poster/alphaNewsHD01.png`);
    assert.equal(found.body.meta.releaseInfo, 'LIVE');
    assert.equal(found.body.meta.language, 'English');
    assert.deepEqual(found.body.meta.genres, ['News', 'Comedy', 'Top News']);

    // URL-encoded colon works as well.
    const encoded = await getJson(`${base}/meta/tv/famelack%3AalphaNewsHD01.json`);
    assert.equal(encoded.body.meta.id, 'famelack:alphaNewsHD01');

    for (const path of [
      '/meta/tv/famelack:doesNotExist.json',
      '/meta/movie/famelack:alphaNewsHD01.json',
      '/meta/tv/unknown.json'
    ]) {
      const res = await getJson(base + path);
      assert.equal(res.response.status, 200, path);
      assert.deepEqual(res.body, { meta: null });
      assert.equal(res.response.headers.get('cache-control'), 'public, max-age=60');
      assertCors(res.response);
    }
  });
});

test('stream route returns relayed sources, YouTube embeds and soft misses', async () => {
  await withApp(async ({ base }) => {
    const res = await getJson(`${base}/stream/tv/famelack:alphaNewsHD01.json`);
    assert.equal(res.response.status, 200);
    assert.equal(res.response.headers.get('cache-control'), 'public, max-age=30');
    assertCors(res.response);
    assert.deepEqual(res.body.streams.map((stream) => stream.name), ['HLS', 'HLS 2', 'YouTube']);
    assert.ok(res.body.streams[0].url.startsWith(`${PUBLIC}/relay/r/`));
    assert.equal(res.body.streams[2].ytId, 'abcdefghijk');

    const unknown = await getJson(`${base}/stream/tv/famelack:doesNotExist.json`);
    assert.equal(unknown.response.status, 200);
    assert.deepEqual(unknown.body, { streams: [] });
    assertCors(unknown.response);

    const wrongType = await getJson(`${base}/stream/movie/famelack:alphaNewsHD01.json`);
    assert.deepEqual(wrongType.body, { streams: [] });
  });
});

test('with the relay disabled, stream URLs are direct upstream links', async () => {
  await withApp(async ({ base }) => {
    const res = await getJson(`${base}/stream/tv/famelack:alphaNewsHD01.json`);
    assert.equal(res.body.streams[0].url, 'https://cdn.example.com/live/alpha.m3u8');
    assert.equal(res.body.streams[1].url, 'https://cdn2.example.com/alpha/index.m3u8?token=abc');
    assert.equal(res.body.streams[0].description, 'Live HLS stream from cdn.example.com. May be geo-restricted outside its home country.');
    assert.equal(res.body.streams.some((stream) => (stream.url || '').includes('/relay/')), false);

    const setup = await getJson(`${base}/`);
    assert.match(setup.text, /Browser relay off/);
    assert.equal(setup.text.includes('Browser relay on'), false);
    const health = await getJson(`${base}/health`);
    assert.equal(health.body.relay.enabled, false);
  }, { config: { relay: false } });
});

test('posters are generated PNGs with ETag revalidation and 404s for unknown channels', async () => {
  await withApp(async ({ base }) => {
    const first = await fetch(`${base}/poster/alphaNewsHD01.png`);
    const png = Buffer.from(await first.arrayBuffer());
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'image/png');
    assert.equal(first.headers.get('cache-control'), 'public, max-age=86400');
    assertCors(first);
    const etag = first.headers.get('etag');
    assert.match(etag, /^"[A-Za-z0-9_-]+"$/);
    assert.equal(first.headers.get('content-length'), String(png.length));
    assert.deepEqual([...png.subarray(0, 8)], PNG_SIGNATURE);
    assert.ok(png.length > 1000);

    // Conditional requests with matching ETags get an empty 304.
    for (const value of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
      const cached = await fetch(`${base}/poster/alphaNewsHD01.png`, { headers: { 'If-None-Match': value } });
      assert.equal(cached.status, 304, value);
      assert.equal(cached.headers.get('etag'), etag);
      assert.equal(cached.headers.get('cache-control'), 'public, max-age=86400');
      assertCors(cached);
      assert.equal((await cached.arrayBuffer()).byteLength, 0);
    }
    const stale = await fetch(`${base}/poster/alphaNewsHD01.png`, { headers: { 'If-None-Match': '"not-it"' } });
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('etag'), etag);
    await stale.arrayBuffer();

    // The full addon id (URL-encoded colon) resolves to the same poster.
    const prefixed = await fetch(`${base}/poster/famelack%3AalphaNewsHD01.png`);
    assert.equal(prefixed.status, 200);
    assert.equal(prefixed.headers.get('etag'), etag);
    await prefixed.arrayBuffer();

    const head = await fetch(`${base}/poster/alphaNewsHD01.png`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('etag'), etag);
    assert.equal(head.headers.get('content-length'), String(png.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);

    for (const path of ['/poster/unknownNanoId.png', '/poster/alphaNewsHD01.jpg', '/poster/bad%20id.png', '/poster/.png']) {
      const missing = await fetch(base + path);
      assert.equal(missing.status, 404, path);
      assert.equal(missing.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(missing.headers.get('cache-control'), 'no-store');
      assertCors(missing);
      assert.equal(await missing.text(), 'Poster not found');
    }
  });
});

test('artwork and favicon routes serve PNG assets with long cache lifetimes', async () => {
  await withApp(async ({ base }) => {
    for (const name of ['logo', 'background', 'favicon']) {
      const res = await fetch(`${base}/artwork/${name}.png`);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(res.status, 200, name);
      assert.equal(res.headers.get('content-type'), 'image/png');
      assert.equal(res.headers.get('cache-control'), 'public, max-age=604800');
      assertCors(res);
      assert.deepEqual([...bytes.subarray(0, 8)], PNG_SIGNATURE);
      assert.ok(bytes.length > 500, name);
    }
    for (const path of ['/favicon.ico', '/favicon.png']) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), 'image/png');
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.deepEqual([...bytes.subarray(0, 8)], PNG_SIGNATURE);
    }
    const missing = await getJson(`${base}/artwork/nope.png`);
    assert.equal(missing.response.status, 404);
    assert.deepEqual(missing.body, { error: 'Artwork not found', code: 'not_found' });
    assert.equal(missing.response.headers.get('cache-control'), 'no-store');
    assertCors(missing.response);
  });
});

test('setup page is served at / and /setup with install links, stats and a CSP', async () => {
  await withApp(async ({ base }) => {
    const root = await fetch(`${base}/`);
    const html = await root.text();
    assert.equal(root.status, 200);
    assert.equal(root.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(root.headers.get('cache-control'), 'public, max-age=60');
    assertCors(root);
    const csp = root.headers.get('content-security-policy');
    assert.match(csp, /^default-src 'none';/);
    assert.match(csp, /img-src 'self' data:/);
    assert.match(csp, /script-src 'unsafe-inline'/);
    assert.equal(csp.includes('https:'), false);

    const manifestUrl = `${PUBLIC}/manifest.json`;
    const webUrl = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`;
    assert.ok(html.includes(`href="${webUrl.replace(/&/g, '&amp;')}"`));
    assert.ok(html.includes(`href="stremio://addon.example.test/manifest.json"`));
    assert.ok(html.includes(`href="nuvio://addon.example.test/manifest.json"`));
    assert.ok(html.includes('Copy manifest URL'));
    assert.ok(html.includes(`data-copy="${manifestUrl}"`));
    assert.ok(html.includes('Browser relay on'));
    // 7 channels, 6 HLS sources, 1 YouTube-only channel, 6 countries in the fixture directory.
    assert.ok(html.includes('>7</b><span>channels indexed</span>'));
    assert.ok(html.includes('>6</b><span>HLS sources on 5 channels</span>'));
    assert.ok(html.includes('>6</b><span>countries in the directory</span>'));
    // EPG defaults to off in the test config.
    assert.ok(html.includes('EPG off'));
    assert.ok(html.includes('>Off</b><span>EPG programme guide (disabled)</span>'));
    assert.ok(html.includes('Bulgarian TV'));
    assert.ok(html.includes('Unofficial project. Not affiliated with Famelack, Stremio or Nuvio.'));
    assert.equal(html.includes('<script src='), false);
    assert.equal(html.includes('<link rel="stylesheet"'), false);

    const setup = await fetch(`${base}/setup`);
    assert.equal(setup.status, 200);
    assert.equal(await setup.text(), html);

    const head = await fetch(`${base}/`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(html)));
    assert.equal(await head.text(), '');
  });
});

test('setup page adapts its deep links to HTTPS, sub-paths and plain HTTP', async () => {
  // Manifest hosted under a sub-path on HTTPS: Stremio links exist, Nuvio deep link does not.
  const subpath = renderSetupPage({
    baseUrl: 'https://example.com/tv',
    manifestUrl: 'https://example.com/tv/manifest.json',
    stats: { channels: 12345 }
  });
  assert.ok(subpath.includes('https://web.stremio.com/#/addons?addon=' + encodeURIComponent('https://example.com/tv/manifest.json')));
  assert.ok(subpath.includes('href="stremio://example.com/tv/manifest.json"'));
  assert.equal(subpath.includes('nuvio://'), false);
  assert.match(subpath, /sub-path/);
  assert.ok(subpath.includes('12,345'));

  // Plain HTTP: no custom-scheme links, and an explicit warning that Nuvio needs HTTPS.
  const plain = renderSetupPage({
    baseUrl: 'http://192.168.1.5:7000',
    manifestUrl: 'http://192.168.1.5:7000/manifest.json',
    stats: {},
    relayEnabled: false
  });
  assert.equal(plain.includes('stremio://'), false);
  assert.equal(plain.includes('nuvio://'), false);
  assert.ok(plain.includes('http://192.168.1.5:7000/manifest.json'));
  assert.match(plain, /Nuvio requires an <strong>HTTPS<\/strong> manifest URL/);
  assert.ok(plain.includes('Browser relay off'));
  assert.equal(plain.includes('Browser relay on'), false);
  assert.ok(plain.includes('>0</b><span>channels indexed</span>'));

  // HTTPS root: both deep links are offered and Nuvio's HTTPS note is reassuring.
  const https = renderSetupPage({
    baseUrl: 'https://tv.example.com',
    manifestUrl: 'https://tv.example.com/manifest.json',
    stats: { channels: 5 }
  });
  assert.ok(https.includes('href="nuvio://tv.example.com/manifest.json"'));
  assert.ok(https.includes('href="stremio://tv.example.com/manifest.json"'));
  assert.match(https, /installs the manifest over HTTPS/);

  // Every value interpolated into HTML is escaped.
  const hostile = renderSetupPage({
    baseUrl: 'https://evil.test/"><img src=x onerror=alert(1)>',
    manifestUrl: 'javascript:alert(1) <script>alert(1)</script>',
    stats: { channels: 1 },
    version: '<b>9</b>'
  });
  assert.equal(hostile.includes('<script>alert(1)</script>'), false);
  assert.equal(hostile.includes('<img src=x onerror=alert(1)>'), false);
  assert.equal(hostile.includes('<b>9</b>'), false);
  assert.ok(hostile.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(hostile.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(hostile.includes('&lt;b&gt;9&lt;/b&gt;'));
  // A non-HTTPS manifest URL never produces custom-scheme install links.
  assert.equal(hostile.includes('stremio://'), false);
  assert.equal(hostile.includes('nuvio://'), false);
});

test('setup page works when the directory is unavailable, and HTTP routes report 503', async () => {
  const { app } = createTestApp({
    overrides: { 'categories/all.json': () => new Response('down', { status: 500 }) }
  });
  const server = await listen(app);
  try {
    const setup = await fetch(`${server.base}/`);
    assert.equal(setup.status, 200);
    const html = await setup.text();
    assert.ok(html.includes('>0</b><span>channels indexed</span>'));

    for (const path of [
      '/catalog/tv/famelack-live.json',
      '/catalog/tv/famelack-live/genre=News.json',
      '/catalog/tv/famelack-countries/genre=United%20States.json',
      '/catalog/tv/famelack-countries.json',
      '/meta/tv/famelack:alphaNewsHD01.json',
      '/stream/tv/famelack:alphaNewsHD01.json'
    ]) {
      const res = await getJson(server.base + path);
      assert.equal(res.response.status, 503, path);
      assert.deepEqual(res.body, {
        error: 'Channel directory is temporarily unavailable. Try again shortly.',
        code: 'data_unavailable'
      });
      assert.equal(res.response.headers.get('cache-control'), 'no-store');
      assert.equal(res.response.headers.get('content-type'), 'application/json; charset=utf-8');
      assertCors(res.response);
    }

    // Routes that do not need the channel directory keep working during an outage.
    const manifest = await getJson(`${server.base}/manifest.json`);
    assert.equal(manifest.response.status, 200);
    assert.equal(manifest.body.id, 'unofficial.famelack.livetv');
    const wrongTypeMeta = await getJson(`${server.base}/meta/movie/anything.json`);
    assert.equal(wrongTypeMeta.response.status, 200);
    assert.deepEqual(wrongTypeMeta.body, { meta: null });
    const wrongTypeStream = await getJson(`${server.base}/stream/movie/anything.json`);
    assert.equal(wrongTypeStream.response.status, 200);
    assert.deepEqual(wrongTypeStream.body, { streams: [] });

    const health = await getJson(`${server.base}/health`);
    assert.equal(health.response.status, 503);
    assert.equal(health.body.status, 'degraded');
    assert.equal(health.body.version, VERSION);
    assert.equal(health.body.error, 'Channel directory is unavailable');
    assert.equal(health.body.code, 'data_unavailable');
    assert.equal(health.response.headers.get('cache-control'), 'no-store');
    assertCors(health.response);

    const poster = await fetch(`${server.base}/poster/alphaNewsHD01.png`);
    assert.equal(poster.status, 404);
    assert.equal(poster.headers.get('access-control-allow-origin'), '*');
    assert.equal(await poster.text(), 'Poster not found');
  } finally {
    await server.close();
  }
});

test('health reports directory stats, relay mode and public URL configuration', async () => {
  await withApp(async ({ base }) => {
    const res = await getJson(`${base}/health`);
    assert.equal(res.response.status, 200);
    assert.equal(res.response.headers.get('cache-control'), 'no-store');
    assert.equal(res.response.headers.get('content-type'), 'application/json; charset=utf-8');
    assertCors(res.response);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.version, VERSION);
    assert.equal(typeof res.body.uptimeSeconds, 'number');
    assert.ok(res.body.uptimeSeconds >= 0);
    assert.equal(res.body.channels, 7);
    assert.equal(res.body.hlsChannels, 5);
    assert.equal(res.body.hlsStreams, 6);
    assert.equal(res.body.youtubeOnlyChannels, 1);
    assert.equal(res.body.geoBlockedChannels, 1);
    assert.equal(res.body.countries, 6);
    assert.equal(res.body.categories, 29);
    assert.deepEqual(res.body.relay, { enabled: true });
    assert.deepEqual(res.body.epg, { enabled: false });
    assert.equal(res.body.publicUrlConfigured, true);
  });

  await withApp(async ({ base }) => {
    const res = await getJson(`${base}/health`);
    assert.equal(res.body.publicUrlConfigured, false);
    assert.deepEqual(res.body.relay, { enabled: true });
    assert.deepEqual(res.body.epg, { enabled: false });
  }, { config: { publicUrl: '' } });
});

test('errors are JSON with CORS: 404, 405, 400 and unexpected failures', async () => {
  await withApp(async ({ base, app }) => {
    const notFound = await getJson(`${base}/nope`);
    assert.equal(notFound.response.status, 404);
    assert.deepEqual(notFound.body, { error: 'Not found', code: 'not_found' });
    assert.equal(notFound.response.headers.get('cache-control'), 'no-store');
    assertCors(notFound.response);

    for (const [method, path] of [['POST', '/catalog/tv/famelack-live.json'], ['PUT', '/manifest.json'], ['DELETE', '/nope']]) {
      const res = await fetch(base + path, { method });
      assert.equal(res.status, 405, `${method} ${path}`);
      assert.equal(res.headers.get('allow'), 'GET, HEAD, OPTIONS');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assertCors(res);
      assert.deepEqual(await res.json(), { error: 'Method not allowed', code: 'method_not_allowed' });
    }

    // Malformed percent-encoding in a path segment is a 400, not a crash or a 404.
    for (const path of ['/meta/tv/%E0%A4%A.json', '/catalog/%E0%A4%A/famelack-live.json', '/poster/%E0%A4%A.png', '/stream/tv/%E0%A4%A.json']) {
      const res = await getJson(base + path);
      assert.equal(res.response.status, 400, path);
      assert.deepEqual(res.body, { error: 'Malformed URL encoding', code: 'bad_request' });
      assert.equal(res.response.headers.get('cache-control'), 'no-store');
      assertCors(res.response);
    }

    // An unexpected exception is logged and turned into a generic 500 without leaking details.
    const original = app.addon.meta.bind(app.addon);
    app.addon.meta = async () => {
      throw new TypeError('secret internal detail');
    };
    try {
      const res = await getJson(`${base}/meta/tv/famelack:alphaNewsHD01.json`);
      assert.equal(res.response.status, 500);
      assert.deepEqual(res.body, { error: 'Internal server error', code: 'internal_error' });
      assert.equal(res.response.headers.get('cache-control'), 'no-store');
      assert.equal(JSON.stringify(res.body).includes('secret internal detail'), false);
      assertCors(res.response);
    } finally {
      app.addon.meta = original;
    }

    // AddonError subclasses keep their status and code through the HTTP layer.
    app.addon.meta = async () => {
      throw new AddonError(418, 'teapot', 'Short and stout');
    };
    try {
      const res = await getJson(`${base}/meta/tv/famelack:alphaNewsHD01.json`);
      assert.equal(res.response.status, 418);
      assert.deepEqual(res.body, { error: 'Short and stout', code: 'teapot' });
      assertCors(res.response);
    } finally {
      app.addon.meta = original;
    }
  });
});

test('OPTIONS preflight answers 204 with CORS headers, including Private Network Access', async () => {
  await withApp(async ({ base }) => {
    const plain = await fetch(`${base}/manifest.json`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://web.stremio.com', 'Access-Control-Request-Method': 'GET' }
    });
    assert.equal(plain.status, 204);
    assert.equal(plain.headers.get('cache-control'), 'public, max-age=86400');
    assertCors(plain);
    assert.equal(plain.headers.get('access-control-allow-private-network'), null);
    assert.equal(await plain.text(), '');

    const pna = await fetch(`${base}/catalog/tv/famelack-live.json`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://web.stremio.com',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true'
      }
    });
    assert.equal(pna.status, 204);
    assert.equal(pna.headers.get('access-control-allow-private-network'), 'true');
    assertCors(pna);

    const notRequested = await fetch(`${base}/manifest.json`, {
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Private-Network': 'false' }
    });
    assert.equal(notRequested.status, 204);
    assert.equal(notRequested.headers.get('access-control-allow-private-network'), null);

    // Preflight works for unknown paths and for the relay too.
    for (const path of ['/relay/r/x/y/z.m3u8', '/nope']) {
      const res = await fetch(base + path, { method: 'OPTIONS' });
      assert.equal(res.status, 204, path);
      assertCors(res);
    }
  });
});

test('HEAD on API routes mirrors GET headers without a body', async () => {
  await withApp(async ({ base }) => {
    for (const [path, contentType] of [
      ['/manifest.json', 'application/json; charset=utf-8'],
      ['/catalog/tv/famelack-live/limit=2.json', 'application/json; charset=utf-8'],
      ['/meta/tv/famelack:alphaNewsHD01.json', 'application/json; charset=utf-8'],
      ['/stream/tv/famelack:alphaNewsHD01.json', 'application/json; charset=utf-8'],
      ['/health', 'application/json; charset=utf-8']
    ]) {
      const get = await getJson(base + path);
      const head = await fetch(base + path, { method: 'HEAD' });
      assert.equal(head.status, 200, path);
      assert.equal(head.headers.get('content-type'), contentType, path);
      assert.equal(head.headers.get('cache-control'), get.response.headers.get('cache-control'), path);
      assert.equal(head.headers.get('access-control-allow-origin'), '*', path);
      assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(get.text)), path);
      assert.equal(await head.text(), '', path);
    }

    const head404 = await fetch(`${base}/nope`, { method: 'HEAD' });
    assert.equal(head404.status, 404);
    assert.equal(head404.headers.get('content-type'), 'application/json; charset=utf-8');
    assertCors(head404);
    assert.equal(await head404.text(), '');
  });
});

test('warmup loads the directory and every category once, then serves from cache', async () => {
  const { app, famelack } = createTestApp();
  const snapshot = await app.warmup();
  assert.equal(snapshot.stats.channels, 7);
  const newsCalls = () => famelack.calls.filter((call) => call.name === 'categories/news.json').length;
  assert.equal(newsCalls(), 1);
  assert.equal(famelack.calls.filter((call) => call.name === 'categories/all.json').length, 1);
  // Missing categories in the fixture (religious, etc.) are attempted and skipped.
  assert.ok(famelack.calls.some((call) => call.name === 'categories/religious.json'));

  await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { genre: 'News' }, baseUrl: PUBLIC });
  await app.addon.catalog({ type: 'tv', id: 'famelack-live', extras: { genre: 'Top News' }, baseUrl: PUBLIC });
  assert.equal(newsCalls(), 1);
  assert.equal(famelack.calls.filter((call) => call.name === 'categories/all.json').length, 1);
});

test('startServer binds a port, runs warm-up and serves requests', async () => {
  const fake = createFamelackFetch();
  const logs = [];
  const logger = {
    info: (message) => logs.push(['info', message]),
    warn: (message) => logs.push(['warn', message]),
    error: (message) => logs.push(['error', message]),
    debug: () => {}
  };
  const config = testConfig({ port: 0, host: '127.0.0.1', publicUrl: '' });
  const app = await startServer(config, { logger, fetchImpl: fake.fetch, relaySecret: 'start-server-test' });
  try {
    const { port } = app.server.address();
    assert.ok(port > 0);
    const base = `http://127.0.0.1:${port}`;
    const health = await getJson(`${base}/health`);
    assert.equal(health.response.status, 200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.channels, 7);
    assert.equal(health.body.publicUrlConfigured, false);
    const manifest = await getJson(`${base}/manifest.json`);
    assert.equal(manifest.body.logo, `${base}/artwork/logo.png`);
    assert.ok(logs.some(([level, message]) => level === 'info' && message.includes('listening on http://127.0.0.1:')));
    assert.ok(logs.some(([level, message]) => level === 'info' && message.includes('manifest: http://127.0.0.1:')));
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test('startServer rejects cleanly when the port is already in use', async () => {
  const blocker = await startTestApp();
  const config = testConfig({ port: blocker.port, host: '127.0.0.1', publicUrl: '' });
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  try {
    await assert.rejects(startServer(config, { logger, fetchImpl: createFamelackFetch().fetch }), (error) => {
      assert.equal(error.code, 'EADDRINUSE');
      return true;
    });
  } finally {
    await blocker.close();
  }
});

async function withApp(fn, options = {}) {
  const ctx = await startTestApp(options);
  try {
    return await fn(ctx);
  } finally {
    await ctx.close();
  }
}
