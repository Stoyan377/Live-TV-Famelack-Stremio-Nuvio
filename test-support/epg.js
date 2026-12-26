/**
 * Helpers for building small XMLTV guides in tests.
 */
import { gzipSync } from 'node:zlib';

export function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const pad = (value, size = 2) => String(value).padStart(size, '0');

/**
 * Format a UTC instant as an XMLTV timestamp in the given timezone offset.
 * Pass the UTC milliseconds of the instant plus its local offset in minutes.
 */
export function xmltvStamp(ms, offsetMinutes = 0) {
  const date = new Date(ms + offsetMinutes * 60_000);
  const stamp = `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  const sign = offsetMinutes < 0 ? '-' : '+';
  const total = Math.abs(offsetMinutes);
  return `${stamp} ${sign}${pad(Math.floor(total / 60))}${pad(total % 60)}`;
}

function timeAttr(value, offsetMinutes) {
  if (value === undefined || value === null) return '';
  return typeof value === 'number' ? xmltvStamp(value, offsetMinutes) : String(value);
}

/**
 * Build a small XMLTV document from channel and programme descriptors.
 * Channel: { id, names?, icon? }
 * Programme: { channel, start?, stop?, title?, subTitle?, description?, categories?, icon? }
 * Numbers for start/stop are UTC milliseconds, rendered in `offsetMinutes`.
 */
export function buildXmltv({ channels = [], programmes = [], offsetMinutes = 0 } = {}) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE tv SYSTEM "xmltv.dtd">',
    '<tv generator-info-name="famelack-tests">'
  ];
  for (const channel of channels) {
    const children = [];
    for (const name of channel.names ?? []) {
      children.push(`    <display-name lang="bg">${xmlEscape(name)}</display-name>`);
    }
    if (channel.icon) children.push(`    <icon src="${xmlEscape(channel.icon)}"/>`);
    if (children.length === 0) {
      lines.push(`  <channel id="${xmlEscape(channel.id)}"/>`);
    } else {
      lines.push(`  <channel id="${xmlEscape(channel.id)}">`);
      lines.push(...children);
      lines.push('  </channel>');
    }
  }
  for (const programme of programmes) {
    const attrs = [];
    const start = timeAttr(programme.start, offsetMinutes);
    const stop = timeAttr(programme.stop, offsetMinutes);
    if (start) attrs.push(`start="${xmlEscape(start)}"`);
    if (stop) attrs.push(`stop="${xmlEscape(stop)}"`);
    if (programme.channel) attrs.push(`channel="${xmlEscape(programme.channel)}"`);
    const children = [];
    if (programme.title) children.push(`    <title lang="bg">${xmlEscape(programme.title)}</title>`);
    if (programme.subTitle) children.push(`    <sub-title lang="bg">${xmlEscape(programme.subTitle)}</sub-title>`);
    if (programme.description) children.push(`    <desc lang="bg">${xmlEscape(programme.description)}</desc>`);
    for (const category of programme.categories ?? []) {
      children.push(`    <category lang="bg">${xmlEscape(category)}</category>`);
    }
    if (programme.icon) children.push(`    <icon src="${xmlEscape(programme.icon)}"/>`);
    if (children.length === 0) {
      lines.push(`  <programme ${attrs.join(' ')}/>`);
    } else {
      lines.push(`  <programme ${attrs.join(' ')}>`);
      lines.push(...children);
      lines.push('  </programme>');
    }
  }
  lines.push('</tv>');
  return lines.join('\n');
}

/** Gzipped XMLTV body for fixture maps. */
export function gzipXml(xml) {
  return gzipSync(Buffer.from(xml, 'utf8'));
}

/** UTC day string ("YYYY-MM-DD") for a millisecond timestamp. */
export function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Wait until `predicate()` is true (for async in-flight assertions). */
export async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 5 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/**
 * Minimal Open-EPG fetch double for EpgService tests.
 * files maps a guide file ("bulgaria") to either an entry object or a handler
 * function (url, init, call) => Response|Promise<Response>.
 * Entry: { body, etag?, lastModified?, status?, contentType?, error?, ignoreConditional? }
 * The default etag is `"<file>-v1"`; pass etag: null to serve Last-Modified only.
 */
export function createEpgFetch(files = {}, { onRequest = null } = {}) {
  const calls = [];
  async function fetchImpl(url, init = {}) {
    const target = String(url);
    const call = { url: target, init, headers: init.headers ?? {} };
    calls.push(call);
    if (onRequest) await onRequest(call, calls.length);
    const file = decodeURIComponent(target.slice(target.lastIndexOf('/') + 1)).replace(/\.xml\.gz$/, '');
    const entry = files[file];
    if (typeof entry === 'function') return entry(target, init, call);
    if (!entry) return new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } });
    if (entry.error) throw entry.error;
    const headers = init.headers ?? {};
    const etag = entry.etag === undefined ? `"${file}-v1"` : entry.etag;
    const lastModified = entry.lastModified === undefined ? 'Fri, 25 Dec 2026 06:32:03 GMT' : entry.lastModified;
    const responseHeaders = { 'content-type': entry.contentType ?? 'application/gzip' };
    if (etag) responseHeaders.etag = etag;
    if (lastModified) responseHeaders['last-modified'] = lastModified;
    const ifNoneMatch = headers['if-none-match'];
    const ifModifiedSince = headers['if-modified-since'];
    const status = entry.status ?? 200;
    // Validators only produce 304 for a successful representation.
    const notModified = status === 200 && !entry.ignoreConditional
      && ((etag && ifNoneMatch === etag) || (!ifNoneMatch && lastModified && ifModifiedSince === lastModified));
    if (notModified || status === 304) return new Response(null, { status: 304, headers: responseHeaders });
    const body = entry.body;
    if (body === undefined || body === null) return new Response(null, { status, headers: responseHeaders });
    return new Response(body, { status, headers: responseHeaders });
  }
  return { fetchImpl, calls, files };
}

export const FIXED_NOW = Date.UTC(2026, 11, 26, 12, 0, 0); // 2026-12-26T12:00:00Z
export const FIXED_DAY_START = Date.UTC(2026, 11, 26, 0, 0, 0);
export const HOUR_MS = 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;

/** Famelack-shaped channels for fixed-clock EPG tests. */
export const FIXED_CHANNELS = [
  { nanoId: 'bnt1', name: 'BNT 1', country: 'BG' },
  { nanoId: 'bnt3', name: 'BNT 3', country: 'BG' },
  { nanoId: 'tiankov', name: 'Tiankov Orient Folk', country: 'BG' },
  { nanoId: 'magic', name: 'Magic TV', country: 'BG' },
  { nanoId: 'zz1', name: 'No Guide TV', country: 'ZZ' }
];

/** Snapshot subset consumed by EpgService. */
export function fixedSnapshot() {
  const byCountry = new Map();
  for (const channel of FIXED_CHANNELS) {
    const list = byCountry.get(channel.country) ?? [];
    list.push({ ...channel, id: `famelack:${channel.nanoId}` });
    byCountry.set(channel.country, list);
  }
  return { byCountry };
}

const at = (hours, minutes = 0) => FIXED_DAY_START + hours * HOUR_MS + minutes * MINUTE_MS;

/**
 * Bulgarian guide around FIXED_NOW. Expected kept programmes (8 total):
 *   bnt1     Crosses midnight, Новини, Long (Short is a duplicate start), Вечерна, End boundary, Tomorrow
 *   bnt3     Спорт
 *   tiankov  Ориент
 * Magic TV English, Някой си and the too-old programme must be ignored.
 */
export function fixedGuideXml() {
  return buildXmltv({
    channels: [
      { id: 'BNT1.bg', names: ['БНТ 1.bg'], icon: 'https://img.example/bnt1-guide.png' },
      { id: 'BNT3.bg', names: ['БНТ 3'], icon: 'https://img.example/bnt3.png' },
      { id: 'TyankovOrient.bg', names: ['Тянков Ориент.bg'], icon: 'https://img.example/tyankov.png' },
      { id: 'MagicTVEn.bg', names: ['Magic TV English.bg'], icon: 'https://img.example/magic-en.png' },
      { id: 'Other.bg', names: ['Някой си.bg'] }
    ],
    programmes: [
      { channel: 'BNT1.bg', start: Date.UTC(2026, 11, 25, 10, 0), stop: Date.UTC(2026, 11, 25, 11, 0), title: 'Too old' },
      { channel: 'BNT1.bg', start: Date.UTC(2026, 11, 25, 23, 30), stop: at(0, 30), title: 'Crosses midnight' },
      {
        channel: 'BNT1.bg',
        start: at(1),
        stop: at(1, 30),
        title: 'Новини',
        description: 'Новинарска емисия',
        categories: ['Новини', 'News', 'Новини', 'Общество', 'Спорт', 'Излишно'],
        icon: 'https://img.example/news.png'
      },
      { channel: 'BNT1.bg', start: at(9), stop: at(9, 30), title: 'Short' },
      { channel: 'BNT1.bg', start: at(9), stop: at(10), title: 'Long' },
      { channel: 'BNT1.bg', start: at(11), stop: at(12, 30), title: 'Вечерна' },
      { channel: 'BNT1.bg', start: at(23, 30), stop: at(24, 30), title: 'End boundary' },
      { channel: 'BNT1.bg', start: at(39), stop: at(40), title: 'Tomorrow' },
      { channel: 'BNT3.bg', start: at(10), stop: at(11), title: 'Спорт' },
      { channel: 'TyankovOrient.bg', start: at(11), stop: at(12), title: 'Ориент' },
      { channel: 'MagicTVEn.bg', start: at(11), stop: at(12), title: 'Magic Show' },
      { channel: 'Other.bg', start: at(11), stop: at(12), title: 'Unrelated' }
    ]
  });
}
