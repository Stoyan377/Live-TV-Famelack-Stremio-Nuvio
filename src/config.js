import path from 'node:path';

/** A current desktop Chrome User-Agent. Many IPTV origins reject unknown or Node-like clients. */
export const DEFAULT_RELAY_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function parsePositiveInt(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const number = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return fallback;
}

export function normalizePublicUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (url.username || url.password || url.search || url.hash) return '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function normalizeBaseUrl(value, fallback) {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  try {
    const url = new URL(raw.endsWith('/') ? raw : `${raw}/`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fallback;
    if (url.username || url.password || url.search || url.hash) return fallback;
    return url.toString();
  } catch {
    return fallback;
  }
}

function platformPublicUrl(env) {
  if (env.RENDER_EXTERNAL_URL) return normalizePublicUrl(env.RENDER_EXTERNAL_URL);
  if (env.RAILWAY_PUBLIC_DOMAIN) {
    return normalizePublicUrl(`https://${env.RAILWAY_PUBLIC_DOMAIN}`);
  }
  if (env.FLY_APP_NAME) return normalizePublicUrl(`https://${env.FLY_APP_NAME}.fly.dev`);
  return '';
}

export function loadConfig(env = process.env) {
  const diskCacheDisabled = parseBoolean(env.DISABLE_DISK_CACHE, false);
  const cacheDirValue = env.CACHE_DIR === undefined ? path.join(process.cwd(), '.cache', 'famelack') : env.CACHE_DIR;
  const cacheDir = diskCacheDisabled || !cacheDirValue ? null : path.resolve(cacheDirValue);
  // EPG guides live next to the Famelack cache by default (./.cache/open-epg).
  const epgCacheDirValue = env.EPG_CACHE_DIR === undefined
    ? (cacheDir ? path.join(path.dirname(cacheDir), 'open-epg') : '')
    : env.EPG_CACHE_DIR;
  const epgCacheDir = diskCacheDisabled || !epgCacheDirValue ? null : path.resolve(epgCacheDirValue);

  return {
    port: parsePositiveInt(env.PORT, 7000, { max: 65535 }),
    host: env.HOST || '0.0.0.0',
    publicUrl: normalizePublicUrl(env.PUBLIC_URL) || platformPublicUrl(env),
    dataRoot: env.FAMELACK_DATA_ROOT || 'https://data.famelack.com/tv/',
    cacheDir,
    cacheTtlMs: parsePositiveInt(env.CACHE_TTL_MS, 30 * 60 * 1000, { min: 1000 }),
    metadataTtlMs: parsePositiveInt(env.METADATA_TTL_MS, 12 * 60 * 60 * 1000, { min: 1000 }),
    fetchTimeoutMs: parsePositiveInt(env.FETCH_TIMEOUT_MS, 20 * 1000, { min: 500, max: 120 * 1000 }),
    epg: parseBoolean(env.EPG, true),
    epgBaseUrl: normalizeBaseUrl(env.EPG_BASE_URL, 'https://www.open-epg.com/'),
    epgCacheDir,
    epgTtlMs: parsePositiveInt(env.EPG_TTL_MS, 12 * 60 * 60 * 1000, { min: 1000 }),
    epgTimeoutMs: parsePositiveInt(env.EPG_TIMEOUT_MS, 120 * 1000, { min: 500, max: 600 * 1000 }),
    epgWaitMs: parsePositiveInt(env.EPG_WAIT_MS, 20 * 1000, { min: 0, max: 110 * 1000 }),
    epgRetryMs: parsePositiveInt(env.EPG_RETRY_MS, 5 * 60 * 1000, { min: 1000 }),
    relay: parseBoolean(env.RELAY, true),
    relaySecret: env.RELAY_SECRET ? String(env.RELAY_SECRET) : '',
    relayUserAgent: env.RELAY_USER_AGENT || DEFAULT_RELAY_USER_AGENT,
    relayTimeoutMs: parsePositiveInt(env.RELAY_TIMEOUT_MS, 15 * 1000, { min: 1000, max: 120 * 1000 }),
    logLevel: String(env.LOG_LEVEL || 'info').toLowerCase()
  };
}

export function createLogger(level = 'info', target = console) {
  const levels = { silent: -1, error: 0, warn: 1, info: 2, debug: 3 };
  const threshold = levels[level] ?? levels.info;
  return {
    error: (...args) => { if (threshold >= levels.error) target.error(...args); },
    warn: (...args) => { if (threshold >= levels.warn) target.warn(...args); },
    info: (...args) => { if (threshold >= levels.info) target.info(...args); },
    debug: (...args) => { if (threshold >= levels.debug) target.debug(...args); }
  };
}
