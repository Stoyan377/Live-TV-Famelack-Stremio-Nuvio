/**
 * HTTP layer: routing, CORS, caching headers and process wiring.
 *
 * Routes:
 *   GET  /                                  setup / landing page
 *   GET  /manifest.json                     addon manifest
 *   GET  /catalog/{type}/{id}.json          catalog page
 *   GET  /catalog/{type}/{id}/{extras}.json catalog page with extras
 *   GET  /meta/{type}/{id}.json             channel metadata
 *   GET  /stream/{type}/{id}.json           playable sources
 *   GET  /poster/{id}.png                   generated channel poster
 *   GET  /artwork/{logo|background|favicon}.png
 *   GET  /relay/r/...                       optional HLS relay (signed links)
 *   GET  /health                            JSON status
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { loadConfig, createLogger } from './config.js';
import { JsonCache, FamelackDirectory } from './famelack.js';
import { RelayService } from './relay.js';
import { ArtworkService } from './artwork.js';
import { EpgService } from './epg.js';
import { Addon } from './addon.js';
import { renderSetupPage } from './setup.js';
import { AddonError } from './errors.js';
import { applyCors, sendText } from './http.js';

export const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

const HOST_HEADER_PATTERN = /^[A-Za-z0-9.\-:[\]]+$/;

function firstHeaderValue(value) {
  if (Array.isArray(value)) value = value[0];
  if (typeof value !== 'string') return '';
  const comma = value.indexOf(',');
  return (comma >= 0 ? value.slice(0, comma) : value).trim();
}

/**
 * Public base URL for absolute links in responses: PUBLIC_URL when configured,
 * otherwise derived from the request (honouring reverse-proxy headers).
 */
export function getBaseUrl(req, config = {}) {
  if (config.publicUrl) return config.publicUrl;
  const headers = req.headers || {};
  const forwardedProto = firstHeaderValue(headers['x-forwarded-proto']).toLowerCase();
  const encrypted = Boolean(req.socket && req.socket.encrypted);
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : (encrypted ? 'https' : 'http');
  let host = firstHeaderValue(headers['x-forwarded-host']) || firstHeaderValue(headers.host);
  if (!host || host.length > 255 || !HOST_HEADER_PATTERN.test(host)) {
    host = `localhost:${config.port ?? 7000}`;
  }
  return `${proto}://${host}`;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Parse the raw extras path segment ("genre=Top%20News&skip=100") into an
 * object. Keys and values are decoded exactly once; "+" stays a literal plus.
 */
export function parseExtras(rawExtra) {
  const extras = {};
  if (typeof rawExtra !== 'string' || rawExtra.length === 0) return extras;
  for (const part of rawExtra.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const rawKey = eq >= 0 ? part.slice(0, eq) : part;
    const rawValue = eq >= 0 ? part.slice(eq + 1) : '';
    const key = safeDecode(rawKey).trim().toLowerCase();
    if (!key) continue;
    extras[key] = safeDecode(rawValue);
  }
  return extras;
}

function stripJsonSuffix(value) {
  return value.replace(/\.json$/i, '');
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new AddonError(400, 'bad_request', 'Malformed URL encoding');
  }
}

function parseRawPath(rawPath) {
  let path = rawPath || '/';
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  const rawSegments = path === '/' ? [] : path.slice(1).split('/');
  return { path, rawSegments, segments: rawSegments.map(decodeSegment) };
}

function send(req, res, status, headers, body) {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  const buffer = body === undefined || body === null
    ? Buffer.alloc(0)
    : (Buffer.isBuffer(body) ? body : Buffer.from(body));
  const finalHeaders = { ...headers };
  if (status !== 204 && status !== 304) finalHeaders['Content-Length'] = buffer.length;
  res.writeHead(status, finalHeaders);
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'HEAD' || status === 204 || status === 304) res.end();
  else res.end(buffer);
}

function sendJson(req, res, status, payload, { cacheControl = 'no-store', headers = {} } = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  send(req, res, status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    ...headers
  }, body);
}

function etagMatches(header, etag) {
  if (typeof header !== 'string' || !header) return false;
  return header.split(',').some((candidate) => {
    const trimmed = candidate.trim();
    return trimmed === '*' || trimmed === etag || trimmed === `W/${etag}`;
  });
}

const PAGE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/**
 * Build every service the addon needs and return the request handler.
 * Dependencies can be replaced for tests (fetchImpl, lookupImpl, relaySecret).
 */
export function createApp({
  config = loadConfig({}),
  logger = createLogger(config.logLevel),
  fetchImpl = globalThis.fetch,
  lookupImpl = null,
  relaySecret = undefined
} = {}) {
  const cache = new JsonCache({
    dataRoot: config.dataRoot,
    cacheDir: config.cacheDir,
    fetchImpl,
    fetchTimeoutMs: config.fetchTimeoutMs,
    defaultTtlMs: config.cacheTtlMs,
    logger
  });
  const directory = new FamelackDirectory({
    cache,
    cacheTtlMs: config.cacheTtlMs,
    metadataTtlMs: config.metadataTtlMs,
    logger
  });
  const artwork = new ArtworkService({ logger });
  const relay = config.relay
    ? new RelayService({
      secret: relaySecret !== undefined ? relaySecret : config.relaySecret,
      userAgent: config.relayUserAgent,
      timeoutMs: config.relayTimeoutMs,
      logger,
      fetchImpl,
      lookupImpl
    })
    : null;
  const epg = config.epg === false
    ? null
    : new EpgService({
      baseUrl: config.epgBaseUrl,
      cacheDir: config.epgCacheDir,
      ttlMs: config.epgTtlMs,
      timeoutMs: config.epgTimeoutMs,
      waitMs: config.epgWaitMs,
      retryMs: config.epgRetryMs,
      logger,
      fetchImpl
    });
  const addon = new Addon({ directory, artwork, relay, version: VERSION, logger, epg });

  async function renderSetup(req, res, baseUrl) {
    let stats = {};
    try {
      const snapshot = await directory.getSnapshot();
      stats = snapshot.stats;
    } catch (error) {
      logger.warn(`[http] setup page without live stats: ${error.message}`);
    }
    const manifestUrl = `${baseUrl}/manifest.json`;
    const html = renderSetupPage({
      baseUrl,
      manifestUrl,
      stats,
      relayEnabled: Boolean(relay),
      version: VERSION,
      epgEnabled: Boolean(epg),
      epg: epg ? epg.stats() : null
    });
    send(req, res, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      'Content-Security-Policy': PAGE_CSP
    }, html);
  }

  async function route(req, res, { url, rawPath, method, baseUrl }) {
    const { rawSegments, segments } = parseRawPath(rawPath);
    const head = segments[0];

    if (segments.length === 0 || (segments.length === 1 && head === 'setup')) {
      await renderSetup(req, res, baseUrl);
      return;
    }

    if (segments.length === 1 && head === 'manifest.json') {
      sendJson(req, res, 200, addon.manifest(baseUrl), { cacheControl: 'public, max-age=300' });
      return;
    }

    if (segments.length === 1 && head === 'health') {
      try {
        const snapshot = await directory.getSnapshot();
        sendJson(req, res, 200, {
          status: 'ok',
          version: VERSION,
          uptimeSeconds: Math.round(process.uptime()),
          ...snapshot.stats,
          relay: { enabled: Boolean(relay) },
          epg: epg ? epg.stats() : { enabled: false },
          publicUrlConfigured: Boolean(config.publicUrl)
        }, { cacheControl: 'no-store' });
      } catch (error) {
        sendJson(req, res, 503, {
          status: 'degraded',
          version: VERSION,
          error: 'Channel directory is unavailable',
          code: 'data_unavailable'
        }, { cacheControl: 'no-store' });
      }
      return;
    }

    if (segments.length === 1 && (head === 'favicon.ico' || head === 'favicon.png')) {
      const png = artwork.getAsset('favicon');
      send(req, res, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800' }, png);
      return;
    }

    if (segments.length === 2 && head === 'artwork') {
      const match = /^(logo|background|favicon)\.png$/.exec(segments[1]);
      if (!match) {
        sendJson(req, res, 404, { error: 'Artwork not found', code: 'not_found' });
        return;
      }
      const png = artwork.getAsset(match[1]);
      send(req, res, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800' }, png);
      return;
    }

    if (segments.length === 2 && head === 'poster') {
      const file = segments[1];
      if (!/\.png$/i.test(file)) {
        sendText(res, 404, 'Poster not found');
        return;
      }
      const entry = await addon.poster(file.slice(0, -4));
      if (!entry) {
        sendText(res, 404, 'Poster not found');
        return;
      }
      if (etagMatches(req.headers['if-none-match'], entry.etag)) {
        send(req, res, 304, { ETag: entry.etag, 'Cache-Control': 'public, max-age=86400' });
        return;
      }
      send(req, res, 200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=86400',
        ETag: entry.etag
      }, entry.png);
      return;
    }

    if (head === 'catalog') {
      // /catalog/{type}/{id}.json or /catalog/{type}/{id}/{extras}.json
      if (segments.length < 3 || segments.length > 4) {
        sendJson(req, res, 404, { error: 'Unknown catalog route', code: 'not_found' });
        return;
      }
      const type = segments[1].toLowerCase();
      const id = stripJsonSuffix(segments[2]);
      let extras = {};
      if (segments.length === 4) {
        const rawExtra = rawSegments[3].replace(/\.json$/i, '');
        extras = parseExtras(rawExtra);
      }
      // Query-string extras are a fallback for clients that send them that way.
      for (const [key, value] of url.searchParams) {
        const name = key.trim().toLowerCase();
        if (name && !(name in extras)) extras[name] = value;
      }
      const result = await addon.catalog({ type, id, extras, baseUrl });
      sendJson(req, res, 200, result, { cacheControl: 'public, max-age=300' });
      return;
    }

    if (head === 'meta' && segments.length === 3) {
      const type = segments[1].toLowerCase();
      const id = stripJsonSuffix(segments[2]);
      const result = await addon.meta({ type, id, baseUrl });
      sendJson(req, res, 200, result, { cacheControl: result.meta ? 'public, max-age=300' : 'public, max-age=60' });
      return;
    }

    if (head === 'stream' && segments.length === 3) {
      const type = segments[1].toLowerCase();
      const id = stripJsonSuffix(segments[2]);
      const result = await addon.stream({ type, id, baseUrl });
      sendJson(req, res, 200, result, { cacheControl: 'public, max-age=30' });
      return;
    }

    sendJson(req, res, 404, { error: 'Not found', code: 'not_found' });
  }

  async function handler(req, res) {
    applyCors(res);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    let url;
    try {
      url = new URL(req.url || '/', 'http://internal.invalid');
    } catch {
      sendText(res, 400, 'Bad request');
      return;
    }
    const method = (req.method || 'GET').toUpperCase();
    const rawPath = url.pathname || '/';

    try {
      if (method === 'OPTIONS') {
        // Chrome's Private Network Access preflight (public HTTPS page -> local addon).
        if (String(req.headers['access-control-request-private-network'] || '').toLowerCase() === 'true') {
          res.setHeader('Access-Control-Allow-Private-Network', 'true');
        }
        res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
        res.end();
        return;
      }
      if (rawPath === '/relay' || rawPath.startsWith('/relay/')) {
        if (relay) {
          await relay.handleRequest(req, res, { method, pathname: rawPath });
        } else {
          sendJson(req, res, 404, { error: 'The relay is disabled on this server.', code: 'relay_disabled' });
        }
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(req, res, 405, { error: 'Method not allowed', code: 'method_not_allowed' }, { headers: { Allow: 'GET, HEAD, OPTIONS' } });
        return;
      }
      const baseUrl = getBaseUrl(req, config);
      await route(req, res, { url, rawPath, method, baseUrl });
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) res.destroy();
        return;
      }
      if (error instanceof AddonError) {
        sendJson(req, res, error.status, { error: error.message, code: error.code }, { cacheControl: 'no-store' });
        return;
      }
      logger.error(`[http] ${method} ${rawPath} failed: ${error.stack || error.message}`);
      sendJson(req, res, 500, { error: 'Internal server error', code: 'internal_error' }, { cacheControl: 'no-store' });
    }
  }

  const server = http.createServer((req, res) => {
    handler(req, res).catch((error) => {
      logger.error(`[http] unhandled handler rejection: ${error.stack || error.message}`);
      if (!res.headersSent) sendText(res, 500, 'Internal server error');
      else res.destroy();
    });
  });
  // HLS playback keeps several segment requests open at once; generous keep-alive helps.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;

  /** Load the directory and category labels ahead of the first client request. */
  async function warmup() {
    const snapshot = await directory.getSnapshot();
    await directory.getGenreLabels(snapshot);
    return snapshot;
  }

  return { config, logger, cache, directory, artwork, relay, epg, addon, handler, server, warmup };
}

/** Create the app and start listening. Resolves with the app once the socket is bound. */
export function startServer(config = loadConfig(), { logger = createLogger(config.logLevel), ...rest } = {}) {
  const app = createApp({ config, logger, ...rest });
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    app.server.once('error', onError);
    app.server.listen(config.port, config.host, () => {
      app.server.off('error', onError);
      const address = app.server.address();
      const port = address && typeof address === 'object' ? address.port : config.port;
      const displayHost = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
      const shownBase = config.publicUrl || `http://${displayHost}:${port}`;
      logger.info(`[server] Famelack Live TV addon v${VERSION} listening on http://${displayHost}:${port}`);
      logger.info(`[server] manifest: ${shownBase}/manifest.json`);
      logger.info(`[server] relay: ${config.relay ? 'on' : 'off'} · EPG: ${app.epg ? 'on (Open-EPG, on demand)' : 'off'} · data TTL ${Math.round(config.cacheTtlMs / 60000)} min · disk cache: ${config.cacheDir || 'off'}`);
      if (app.relay?.ephemeralSecret) {
        logger.info('[server] RELAY_SECRET is not set; relay links are signed with a per-process secret.');
      }
      app.warmup()
        .then((snapshot) => logger.info(`[server] directory ready: ${snapshot.stats.channels} channels, ${snapshot.stats.countries} countries, ${snapshot.stats.hlsStreams} HLS sources`))
        .catch((error) => logger.warn(`[server] warm-up failed: ${error.message}`));
      resolve(app);
    });
  });
}
