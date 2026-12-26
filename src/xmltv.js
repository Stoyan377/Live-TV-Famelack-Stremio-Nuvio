/**
 * Streaming XMLTV reader and channel-name matcher for Open-EPG guides.
 *
 * Open-EPG country files are XMLTV documents with a `<channel>` section
 * followed by `<programme>` elements. Some of them (the United States guide
 * is ~330 MB uncompressed) are too large to buffer or to walk with a DOM
 * parser, so this module scans chunks incrementally, keeps only the
 * programmes of channels that match a Famelack channel, and never holds the
 * whole XML in memory.
 */
import { StringDecoder } from 'node:string_decoder';
import { normalizeSearch, transliterate } from './text.js';

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
});
const ENTITY_PATTERN = /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g;
const ATTR_PATTERN = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Decode the XML entities found in XMLTV files (named and numeric). */
export function decodeXmlEntities(value) {
  return String(value ?? '').replace(ENTITY_PATTERN, (match, entity) => {
    if (entity.charAt(0) === '#') {
      const hex = entity.charAt(1) === 'x' || entity.charAt(1) === 'X';
      const codePoint = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[entity] ?? match;
  });
}

const XMLTV_TIME_PATTERN = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*(?:(Z)|([+-])(\d{2}):?(\d{2})))?$/;

/**
 * Parse an XMLTV timestamp ("20261224230000 +0000") to UTC milliseconds.
 * Returns null for malformed or impossible dates.
 */
export function parseXmltvTime(value) {
  const match = XMLTV_TIME_PATTERN.exec(String(value ?? '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (match[8]) {
    const offsetHours = Number(match[9]);
    const offsetMins = Number(match[10]);
    if (offsetHours > 23 || offsetMins > 59) return null;
    offsetMinutes = (match[8] === '+' ? 1 : -1) * (offsetHours * 60 + offsetMins);
  }

  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(localAsUtc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return localAsUtc - offsetMinutes * 60_000;
}

/** Parse the attributes of an XML start tag. Attribute names are lowercased. */
export function parseXmltvAttributes(tag) {
  const attrs = {};
  for (const match of String(tag ?? '').matchAll(ATTR_PATTERN)) {
    attrs[match[1].toLowerCase()] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function cleanXmlText(value) {
  return decodeXmlEntities(String(value ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function elementText(inner, tagName) {
  const pattern = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = pattern.exec(inner);
  return match ? cleanXmlText(match[1]) : '';
}

function elementTexts(inner, tagName) {
  const pattern = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'gi');
  const values = [];
  for (const match of inner.matchAll(pattern)) {
    const text = cleanXmlText(match[1]);
    if (text) values.push(text);
  }
  return values;
}

function iconSource(inner) {
  const match = /<icon\b[^>]*>/i.exec(inner);
  if (!match) return '';
  return parseXmltvAttributes(match[0]).src || '';
}

function isTagBoundary(char) {
  return char === undefined || char === '>' || char === '/' || /\s/.test(char);
}

function findNextElement(buffer, from) {
  const find = (name) => {
    let at = buffer.indexOf(`<${name}`, from);
    while (at >= 0 && !isTagBoundary(buffer.charAt(at + name.length + 1))) {
      at = buffer.indexOf(`<${name}`, at + name.length + 1);
    }
    return at;
  };
  const channelAt = find('channel');
  const programmeAt = find('programme');
  if (channelAt < 0 && programmeAt < 0) return null;
  if (channelAt >= 0 && (programmeAt < 0 || channelAt < programmeAt)) {
    return { kind: 'channel', start: channelAt };
  }
  return { kind: 'programme', start: programmeAt };
}

/**
 * Parse an XMLTV document from a readable stream (Node stream, async
 * iterable, or web ReadableStream body). Callbacks are invoked synchronously
 * per complete channel / programme element.
 *
 * onChannel({ id, names: string[], icon })
 * onProgramme({ channel, start, stop, title, subTitle, description, categories, icon })
 *   where start/stop are UTC milliseconds (or null when malformed).
 *
 * Returns { channelCount, programmeCount }.
 */
export async function parseXmltvStream(stream, { onChannel = null, onProgramme = null } = {}) {
  const iterable = stream && typeof stream[Symbol.asyncIterator] === 'function'
    ? stream
    : (stream && typeof stream.getReader === 'function' ? streamFromWeb(stream) : null);
  if (!iterable) throw new TypeError('parseXmltvStream needs a readable stream');

  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let channelCount = 0;
  let programmeCount = 0;

  const drain = (final) => {
    let cursor = 0;
    while (cursor < buffer.length) {
      const next = findNextElement(buffer, cursor);
      if (!next) break;
      const tagEnd = buffer.indexOf('>', next.start);
      if (tagEnd < 0) break;
      const openTag = buffer.slice(next.start, tagEnd + 1);
      if (/\/>$/.test(openTag)) {
        // Self-closing elements carry no text; skip them.
        cursor = tagEnd + 1;
        continue;
      }
      const closeTag = next.kind === 'channel' ? '</channel>' : '</programme>';
      const closeAt = buffer.indexOf(closeTag, tagEnd + 1);
      if (closeAt < 0) break;
      const inner = buffer.slice(tagEnd + 1, closeAt);
      const attrs = parseXmltvAttributes(openTag);
      if (next.kind === 'channel') {
        if (attrs.id && onChannel) {
          onChannel({
            id: attrs.id,
            names: elementTexts(inner, 'display-name'),
            icon: iconSource(inner)
          });
        }
        channelCount += 1;
      } else {
        programmeCount += 1;
        if (onProgramme) {
          const title = elementText(inner, 'title');
          const subTitle = elementText(inner, 'sub-title');
          onProgramme({
            channel: attrs.channel || '',
            start: parseXmltvTime(attrs.start),
            stop: parseXmltvTime(attrs.stop),
            title: title || subTitle,
            subTitle,
            description: elementText(inner, 'desc'),
            categories: elementTexts(inner, 'category').slice(0, 8),
            icon: iconSource(inner)
          });
        }
      }
      cursor = closeAt + closeTag.length;
    }

    if (final) {
      buffer = '';
      return;
    }
    let keep = cursor;
    if (cursor < buffer.length) {
      const pending = findNextElement(buffer, cursor);
      if (pending) {
        keep = pending.start;
      } else {
        // Keep a partial tag that may still grow into a <channel>/<programme>
        // element (including one that starts exactly at the cursor).
        const lastOpen = buffer.lastIndexOf('<');
        keep = lastOpen >= cursor ? lastOpen : buffer.length;
      }
    }
    buffer = buffer.slice(keep);
  };

  for await (const chunk of iterable) {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    if (buffer.length > 0) drain(false);
  }
  buffer += decoder.end();
  drain(true);

  return { channelCount, programmeCount };
}

function streamFromWeb(webStream) {
  // Minimal adapter so the parser also accepts a raw fetch Response body.
  return {
    async *[Symbol.asyncIterator]() {
      const reader = webStream.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          if (value !== undefined) yield value;
        }
      } finally {
        reader.releaseLock();
      }
    }
  };
}

// Quality / region / backup markers that broadcasters tack onto channel names.
const QUALITY_TOKENS = new Set([
  'hd', 'fhd', 'uhd', 'sd', 'hq', '4k', '8k', 'hdr', 'h264', 'h265', 'hevc', 'avc', '60fps', '50fps',
  '240p', '360p', '480p', '540p', '576p', '720p', '1080p', '1440p', '2160p',
  '240', '360', '480', '540', '576', '720', '1080', '1440', '2160',
  'backup', 'vip', 'alt', 'raw', 'feed', 'test'
]);

// Generic broadcast words that carry no identity ("TV", "Channel", ...).
// "folk" is dropped too so "Tiankov Orient Folk" lines up with the guide's
// "Тянков Ориент" (the guide spells "Tiankov" as "Тянков").
const BROADCAST_TOKENS = new Set([
  'tv', 'channel', 'television', 'televizia', 'televiziya', 'kanal', 'tel', 'folk'
]);

const COUNTRY_SUFFIX_PATTERN = /\.[a-z]{2,3}$/i;

/**
 * Split a channel name into lowercase identity tokens: country suffixes are
 * dropped, Cyrillic/Greek is transliterated, accents are removed and
 * punctuation becomes a separator. Unicode letters keep non-Latin scripts
 * (Arabic, CJK, ...) intact so they can still be matched exactly.
 */
export function guideNameTokens(value) {
  const raw = String(value ?? '').trim().replace(COUNTRY_SUFFIX_PATTERN, '');
  if (!raw) return [];
  const text = normalizeSearch(transliterate(raw));
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function compactKey(tokens) {
  return tokens.join('');
}

/**
 * Matching keys for one channel name, from strict to loose:
 *   exact     - every token (case/punctuation/accents ignored)
 *   core      - quality markers such as HD, 4K, backup removed
 *   broadcast - "TV", "Channel", "Television" removed too
 * Returns null when the name has no usable letters/digits.
 */
export function channelKeys(name) {
  const tokens = guideNameTokens(name);
  if (tokens.length === 0) return null;
  const exact = compactKey(tokens);
  let coreTokens = tokens.filter((token) => !QUALITY_TOKENS.has(token));
  if (coreTokens.length === 0) coreTokens = tokens;
  const core = compactKey(coreTokens);
  let broadcastTokens = coreTokens.filter((token) => !BROADCAST_TOKENS.has(token));
  if (broadcastTokens.length === 0) broadcastTokens = coreTokens;
  const broadcast = compactKey(broadcastTokens);
  if (exact.length < 2) return null;
  // "Tyankov" (from Тянков) and "Tiankov" (Famelack) are the same Bulgarian name;
  // a last-resort tier folds the "ya" transliteration into "ia".
  const alt = (key) => (key.includes('ya') ? key.replace(/ya/g, 'ia') : key);
  return {
    exact,
    core,
    broadcast,
    exactAlt: alt(exact),
    coreAlt: alt(core),
    broadcastAlt: alt(broadcast)
  };
}

const MIN_KEY_LENGTH = 2;

/**
 * Bind Open-EPG guide channels to Famelack channels.
 *
 * Guide channel names look like "БНТ 1.bg" / id "BNT1.bg" while Famelack
 * calls the same channel "BNT 1". Both sides are reduced to the same keys
 * (see channelKeys) and matched tier by tier (exact, then without quality
 * markers, then without generic TV words). A guide channel usually serves
 * one Famelack channel; duplicate Famelack entries with the same name share
 * it. Unused guide channels are preferred so two different channels do not
 * end up on the same schedule when an alternative exists.
 */
const KEY_TIERS = ['exact', 'core', 'broadcast', 'exactAlt', 'coreAlt', 'broadcastAlt'];

export function createGuideMatcher(channels) {
  const tiers = KEY_TIERS.map(() => new Map());
  const guideChannels = new Map(); // guideId -> { icon }
  const binding = new Map(); // guideId -> nanoId[]
  const targets = [];
  const targetByNano = new Map();

  for (const channel of channels) {
    const target = {
      channel,
      keys: channelKeys(channel.name),
      nameKey: guideNameTokens(channel.name).join(''),
      guideId: null
    };
    targets.push(target);
    targetByNano.set(channel.nanoId, target);
  }

  function addKey(tier, key, guideId) {
    if (!key || key.length < MIN_KEY_LENGTH) return;
    const map = tiers[tier];
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    if (!list.includes(guideId)) list.push(guideId);
  }

  function addGuideChannel({ id, names = [], icon = '' }) {
    const guideId = String(id ?? '').trim();
    if (!guideId) return;
    const existing = guideChannels.get(guideId);
    if (existing) {
      if (!existing.icon && icon) existing.icon = icon;
      return;
    }
    guideChannels.set(guideId, { icon: icon || '' });
    for (const name of [guideId, ...names]) {
      const keys = channelKeys(name);
      if (!keys) continue;
      for (let tier = 0; tier < KEY_TIERS.length; tier += 1) {
        addKey(tier, keys[KEY_TIERS[tier]], guideId);
      }
    }
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    for (const target of targets) {
      if (!target.keys) continue;
      let chosen = null;
      for (let tier = 0; tier < KEY_TIERS.length && !chosen; tier += 1) {
        const key = target.keys[KEY_TIERS[tier]];
        if (!key) continue;
        const list = tiers[tier].get(key);
        if (!list || list.length === 0) continue;
        let fallback = null;
        for (const guideId of list) {
          const current = binding.get(guideId);
          if (!current || current.length === 0) {
            chosen = guideId;
            break;
          }
          if (!fallback) fallback = guideId;
          // Duplicate Famelack entries with the same name may share a guide channel.
          if (current.some((nanoId) => targetByNano.get(nanoId).nameKey === target.nameKey)) {
            chosen = guideId;
            break;
          }
        }
        if (!chosen) chosen = fallback;
      }
      if (!chosen) continue;
      target.guideId = chosen;
      let list = binding.get(chosen);
      if (!list) {
        list = [];
        binding.set(chosen, list);
      }
      list.push(target.channel.nanoId);
    }
  }

  return {
    addGuideChannel,
    bind,
    /** Map of guide channel id -> Famelack nanoIds that use its programmes. */
    binding,
    iconFor(guideId) {
      return guideChannels.get(guideId)?.icon || '';
    }
  };
}
