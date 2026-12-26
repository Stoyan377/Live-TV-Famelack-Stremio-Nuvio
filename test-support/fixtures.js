/**
 * Small synthetic Famelack directory used by the tests. Shapes mirror the
 * real files under https://data.famelack.com/tv/.
 */
import { gzipSync } from 'node:zlib';
import { createApp } from '../src/app.js';

export const DATA_ROOT = 'https://data.example.test/tv/';
export const EPG_BASE = 'https://epg.example.test/';

export const COUNTRIES = {
  US: { country: 'United States', region: 'Americas' },
  UK: { country: 'United Kingdom', region: 'Europe' },
  TR: { country: 'Türkiye', region: 'Asia' },
  FR: { country: 'France', region: 'Europe' },
  ES: { country: 'Spain', region: 'Europe' },
  DO: { country: 'Dominican Republic', region: 'Americas' }
};

export const LANGUAGES = {
  eng: { name: 'English' },
  spa: { name: 'Spanish' },
  tur: { name: 'Turkish' },
  fra: { name: 'French' }
};

export const CHANNELS = [
  {
    nanoid: 'alphaNewsHD01',
    name: 'Alpha News HD',
    country: 'US',
    languages: ['eng'],
    isGeoBlocked: true,
    sources: {
      streams: [
        'https://cdn.example.com/live/alpha.m3u8',
        'https://cdn.example.com/live/alpha.m3u8',
        'https://cdn2.example.com/alpha/index.m3u8?token=abc',
        'rtmp://cdn.example.com/live/alpha',
        'not a url'
      ],
      youtube: [
        'https://www.youtube.com/embed/abcdefghijk',
        'https://www.youtube.com/embed/abcdefghijk'
      ]
    }
  },
  {
    nanoid: 'betaSport001',
    name: 'Beta Sports',
    country: 'UK',
    languages: ['eng'],
    isGeoBlocked: false,
    sources: { streams: ['https://cdn.example.com/beta/master.m3u8'] }
  },
  {
    nanoid: 'gammaKids01',
    name: 'Gamma Kids',
    country: 'TR',
    languages: ['tur'],
    isGeoBlocked: false,
    sources: { youtube: ['https://www.youtube.com/live/ABCDEFGHIJK'] }
  },
  {
    nanoid: 'deltaMovie1',
    name: 'Cinéma Delta',
    country: 'FR',
    languages: ['fra', 'eng'],
    isGeoBlocked: false,
    sources: { streams: ['http://cdn.example.com/delta.m3u8'] }
  },
  {
    nanoid: 'epsilonTv01',
    name: 'Épsilon TV',
    country: 'ES',
    languages: ['spa'],
    isGeoBlocked: false,
    sources: {
      streams: ['https://cdn.example.com/epsilon/live.m3u8'],
      youtube: [
        'https://youtu.be/zyxwvutsrqp',
        'https://www.youtube.com/watch?v=12345678901',
        'https://www.youtube.com/watch?v=12345678901'
      ]
    }
  },
  {
    nanoid: 'zetaHlsOnly',
    name: 'Zeta HLS Only',
    country: 'DO',
    languages: ['spa'],
    isGeoBlocked: false,
    sources: { streams: ['https://cdn.example.com/zeta.m3u8'] }
  },
  {
    nanoid: 'etaEmpty001',
    name: 'Eta Empty',
    country: 'US',
    languages: [],
    isGeoBlocked: false,
    sources: { streams: ['ftp://cdn.example.com/eta.m3u8'], youtube: ['https://example.com/video'] }
  },
  // Duplicate nanoid: must be skipped in favour of the first entry.
  {
    nanoid: 'alphaNewsHD01',
    name: 'Duplicate Alpha',
    country: 'US',
    languages: ['eng'],
    isGeoBlocked: false,
    sources: { streams: ['https://cdn.example.com/duplicate.m3u8'] }
  },
  // Invalid entries that must be ignored.
  { name: 'Missing Id', country: 'US', sources: {} },
  null
];

export const CATEGORIES = {
  general: ['epsilonTv01'],
  news: ['epsilonTv01', 'alphaNewsHD01', 'betaSport001'],
  sports: ['betaSport001'],
  kids: ['gammaKids01'],
  movies: ['deltaMovie1', 'epsilonTv01'],
  entertainment: ['epsilonTv01'],
  music: ['epsilonTv01'],
  'top-news': ['alphaNewsHD01'],
  // Unknown ids are skipped while loading category members.
  comedy: ['unknownNanoId', 'alphaNewsHD01']
};

function members(channels, nanoIds) {
  const byId = new Map(channels.filter(Boolean).map((channel) => [channel.nanoid, channel]));
  return nanoIds.map((nanoId) => byId.get(nanoId) ?? { nanoid: nanoId, name: 'Ghost', country: 'US', sources: {} });
}

function normalizeEpgEntry(file, value) {
  const isObjectBody = value !== null && typeof value === 'object' && !Buffer.isBuffer(value) && !(value instanceof Uint8Array);
  const options = isObjectBody && 'body' in value ? value : { body: value };
  const body = options.body ?? '';
  let gzipBody;
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    const buffer = Buffer.from(body);
    gzipBody = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b ? buffer : gzipSync(buffer);
  } else {
    gzipBody = gzipSync(Buffer.from(String(body), 'utf8'));
  }
  return {
    body: gzipBody,
    etag: options.etag === undefined ? `"epg-${file}"` : options.etag,
    lastModified: options.lastModified === undefined ? 'Fri, 25 Dec 2026 06:32:03 GMT' : options.lastModified
  };
}

/**
 * Fake fetch for Famelack JSON files and Open-EPG guides. `overrides` can
 * replace a file's payload with a function `(url, callIndex, init) => Response|throw`;
 * EPG override keys look like `epg:bulgaria.xml.gz`.
 */
export function createFamelackFetch({ overrides = {}, onRequest = null, epgFiles = {}, directory = null } = {}) {
  const files = new Map();
  const channels = directory?.channels ?? CHANNELS;
  const countries = directory?.countries ?? COUNTRIES;
  const languages = directory?.languages ?? LANGUAGES;
  const categories = directory?.categories ?? CATEGORIES;
  files.set('categories/all.json', channels);
  files.set('countries_metadata.json', countries);
  files.set('languages_metadata.json', languages);
  for (const [id, ids] of Object.entries(categories)) {
    files.set(`categories/${id}.json`, members(channels, ids));
  }
  const epg = new Map();
  for (const [file, value] of Object.entries(epgFiles)) epg.set(file, normalizeEpgEntry(file, value));
  const calls = [];

  async function applyOverride(name, url, init) {
    if (!Object.prototype.hasOwnProperty.call(overrides, name)) return null;
    const value = overrides[name];
    return typeof value === 'function' ? await value(url, calls.length, init) : value;
  }

  async function fakeEpgFetch(target, init) {
    const rest = target.slice(EPG_BASE.length);
    const match = /^files\/([a-z0-9_-]+)\.xml\.gz$/i.exec(rest);
    const file = match ? match[1] : rest;
    const name = `epg:${file}.xml.gz`;
    const call = { url: target, name, init };
    calls.push(call);
    if (onRequest) onRequest(call, calls.length);
    const overridden = await applyOverride(name, target, init);
    if (overridden !== null) {
      if (overridden instanceof Response) return overridden;
      return new Response(String(overridden ?? ''), { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    const entry = epg.get(file);
    if (!entry) return new Response('not found', { status: 404 });
    const headers = (init && init.headers) || {};
    const ifNoneMatch = headers['if-none-match'] ?? headers['If-None-Match'];
    const ifModifiedSince = headers['if-modified-since'] ?? headers['If-Modified-Since'];
    const notModified = (entry.etag && ifNoneMatch === entry.etag)
      || (!ifNoneMatch && entry.lastModified && ifModifiedSince === entry.lastModified);
    const responseHeaders = { 'last-modified': entry.lastModified };
    if (entry.etag) responseHeaders.etag = entry.etag;
    if (notModified) return new Response(null, { status: 304, headers: responseHeaders });
    return new Response(entry.body, {
      status: 200,
      headers: { ...responseHeaders, 'content-type': 'application/gzip' }
    });
  }

  async function fakeFetch(url, init = {}) {
    const target = String(url);
    if (target.startsWith(EPG_BASE)) return fakeEpgFetch(target, init);
    const name = target.slice(DATA_ROOT.length);
    const call = { url: target, name, init };
    calls.push(call);
    if (onRequest) onRequest(call, calls.length);
    const overridden = await applyOverride(name, target, init);
    if (overridden !== null) {
      if (overridden instanceof Response) return overridden;
      return new Response(JSON.stringify(overridden), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (!files.has(name)) {
      return new Response('not found', { status: 404 });
    }
    return new Response(JSON.stringify(files.get(name)), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }

  return { fetch: fakeFetch, calls, files, epg };
}

/** Config with no disk cache, no external network and deterministic public URL. */
export function testConfig(overrides = {}) {
  return {
    port: 0,
    host: '127.0.0.1',
    publicUrl: 'https://addon.example.test',
    dataRoot: DATA_ROOT,
    cacheDir: null,
    cacheTtlMs: 30 * 60 * 1000,
    metadataTtlMs: 12 * 60 * 60 * 1000,
    fetchTimeoutMs: 2000,
    epg: false,
    epgBaseUrl: EPG_BASE,
    epgCacheDir: null,
    epgTtlMs: 12 * 60 * 60 * 1000,
    epgTimeoutMs: 2000,
    epgWaitMs: 1500,
    epgRetryMs: 60 * 1000,
    relay: true,
    relaySecret: 'test-secret',
    relayUserAgent: 'TestAgent/1.0',
    relayTimeoutMs: 2000,
    logLevel: 'silent',
    ...overrides
  };
}

export const PUBLIC_IP_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

export function createTestApp({
  config = {},
  fetch = null,
  overrides = {},
  epgFiles = {},
  directory = null,
  lookupImpl = PUBLIC_IP_LOOKUP,
  fetchOnRequest = null,
  logger = null
} = {}) {
  const fake = createFamelackFetch({ overrides, onRequest: fetchOnRequest, epgFiles, directory });
  const app = createApp({
    config: testConfig(config),
    logger: logger ?? { error() {}, warn() {}, info() {}, debug() {} },
    fetchImpl: fetch ?? fake.fetch,
    lookupImpl
  });
  return { app, famelack: fake };
}

/** Start an app on an ephemeral loopback port. */
export async function listen(app) {
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', () => {
      app.server.off('error', reject);
      resolve();
    });
  });
  const { port } = app.server.address();
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => app.server.close(resolve))
  };
}

/** Start an app and return the base URL of the running server. */
export async function startTestApp(options = {}) {
  const { app, famelack } = createTestApp(options);
  const server = await listen(app);
  return { app, famelack, ...server };
}

export async function getJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { response, body, text };
}
