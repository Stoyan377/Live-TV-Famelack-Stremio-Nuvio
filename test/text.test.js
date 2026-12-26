import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, normalizeSearch, looseKey, transliterate, toAsciiText, searchScore } from '../src/text.js';
import { loadConfig, normalizePublicUrl, createLogger, DEFAULT_RELAY_USER_AGENT } from '../src/config.js';

test('cleanName trims, collapses whitespace and strips control characters', () => {
  assert.equal(cleanName('  Alpha\u0000  News\n HD  '), 'Alpha News HD');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName('x'.repeat(300)).length, 160);
});

test('normalizeSearch is case- and accent-insensitive and keeps non-Latin scripts', () => {
  assert.equal(normalizeSearch('  Épsilon   TV '), 'epsilon tv');
  assert.equal(normalizeSearch('Cinéma'), 'cinema');
  assert.equal(normalizeSearch('Türkiye'), 'turkiye');
  assert.equal(normalizeSearch('Straße'), 'strasse');
  assert.equal(normalizeSearch('Новости'), 'новости');
  assert.equal(normalizeSearch('قناة'), 'قناة');
});

test('looseKey removes spaces and punctuation', () => {
  assert.equal(looseKey('Top News'), 'topnews');
  assert.equal(looseKey('Top-News!'), 'topnews');
  assert.equal(looseKey('  '), '');
});

test('transliterate handles Cyrillic and Greek and preserves case', () => {
  assert.equal(transliterate('Россия 1'), 'Rossiya 1');
  assert.equal(transliterate('Первый канал'), 'Pervyy kanal');
  assert.equal(transliterate('Ελλάδα'), 'Ellada');
  assert.equal(transliterate('Alpha'), 'Alpha');
});

test('toAsciiText produces uppercase Latin text for the pixel font', () => {
  assert.equal(toAsciiText('Cinéma Delta'), 'CINEMA DELTA');
  assert.equal(toAsciiText('Россия 1'), 'ROSSIYA 1');
  assert.equal(toAsciiText('Straße & Söhne'), 'STRASSE & SOHNE');
  assert.equal(toAsciiText('余姚姚江文化'), '');
  assert.equal(toAsciiText('قناة'), '');
});

test('searchScore ranks exact and prefix matches above loose ones', () => {
  const query = 'news';
  const exact = searchScore('news', query);
  const prefix = searchScore('news max', query);
  const contains = searchScore('alpha news hd', query);
  assert.ok(exact > prefix, `${exact} > ${prefix}`);
  assert.ok(prefix > contains, `${prefix} > ${contains}`);
  assert.equal(searchScore('beta sports', query), -1);
  assert.equal(searchScore('newsroom international', query) > 0, true);
});

test('normalizePublicUrl accepts clean http(s) origins and paths only', () => {
  assert.equal(normalizePublicUrl('https://Addon.Example.com/'), 'https://addon.example.com');
  assert.equal(normalizePublicUrl('http://localhost:7000/base/'), 'http://localhost:7000/base');
  assert.equal(normalizePublicUrl('https://example.com/?x=1'), '');
  assert.equal(normalizePublicUrl('https://user:pass@example.com'), '');
  assert.equal(normalizePublicUrl('ftp://example.com'), '');
  assert.equal(normalizePublicUrl('not a url'), '');
  assert.equal(normalizePublicUrl(''), '');
});

test('loadConfig applies defaults and parses overrides', () => {
  const defaults = loadConfig({});
  assert.equal(defaults.port, 7000);
  assert.equal(defaults.host, '0.0.0.0');
  assert.equal(defaults.publicUrl, '');
  assert.equal(defaults.relay, true);
  assert.equal(defaults.relaySecret, '');
  assert.equal(defaults.relayUserAgent, DEFAULT_RELAY_USER_AGENT);
  assert.equal(defaults.cacheDir.endsWith('.cache\\famelack') || defaults.cacheDir.endsWith('.cache/famelack'), true);

  const custom = loadConfig({
    PORT: '8080',
    HOST: '127.0.0.1',
    PUBLIC_URL: 'https://tv.example.com/',
    RELAY: 'off',
    RELAY_SECRET: 's3cret',
    RELAY_USER_AGENT: 'MyAgent/2.0',
    RELAY_TIMEOUT_MS: '5000',
    CACHE_TTL_MS: '60000',
    METADATA_TTL_MS: '120000',
    FETCH_TIMEOUT_MS: '5000',
    DISABLE_DISK_CACHE: '1',
    LOG_LEVEL: 'DEBUG'
  });
  assert.equal(custom.port, 8080);
  assert.equal(custom.host, '127.0.0.1');
  assert.equal(custom.publicUrl, 'https://tv.example.com');
  assert.equal(custom.relay, false);
  assert.equal(custom.relaySecret, 's3cret');
  assert.equal(custom.relayUserAgent, 'MyAgent/2.0');
  assert.equal(custom.relayTimeoutMs, 5000);
  assert.equal(custom.cacheTtlMs, 60000);
  assert.equal(custom.metadataTtlMs, 120000);
  assert.equal(custom.fetchTimeoutMs, 5000);
  assert.equal(custom.cacheDir, null);
  assert.equal(custom.logLevel, 'debug');
});

test('loadConfig picks up platform public URLs and sanitises bad values', () => {
  assert.equal(loadConfig({ RENDER_EXTERNAL_URL: 'https://famelack-tv.onrender.com/' }).publicUrl, 'https://famelack-tv.onrender.com');
  assert.equal(loadConfig({ RAILWAY_PUBLIC_DOMAIN: 'famelack-tv.up.railway.app' }).publicUrl, 'https://famelack-tv.up.railway.app');
  // PUBLIC_URL wins over platform variables.
  assert.equal(
    loadConfig({ PUBLIC_URL: 'https://custom.example.com', RENDER_EXTERNAL_URL: 'https://ignored.onrender.com' }).publicUrl,
    'https://custom.example.com'
  );
  assert.equal(loadConfig({ PUBLIC_URL: 'javascript:alert(1)', RENDER_EXTERNAL_URL: 'https://ok.onrender.com' }).publicUrl, 'https://ok.onrender.com');
  assert.equal(loadConfig({ PORT: '99999', CACHE_TTL_MS: '5' }).port, 65535);
  assert.equal(loadConfig({ CACHE_TTL_MS: '5' }).cacheTtlMs, 1000);
  assert.equal(loadConfig({ CACHE_DIR: '' }).cacheDir, null);
});

test('createLogger respects the configured level', () => {
  const lines = [];
  const target = {
    error: (...args) => lines.push(['error', ...args]),
    warn: (...args) => lines.push(['warn', ...args]),
    info: (...args) => lines.push(['info', ...args]),
    debug: (...args) => lines.push(['debug', ...args])
  };
  const logger = createLogger('warn', target);
  logger.debug('d');
  logger.info('i');
  logger.warn('w');
  logger.error('e');
  assert.deepEqual(lines, [['warn', 'w'], ['error', 'e']]);
  const silent = createLogger('silent', target);
  silent.error('nope');
  assert.equal(lines.length, 2);
});
