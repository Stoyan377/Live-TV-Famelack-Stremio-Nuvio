/**
 * Optional HLS relay.
 *
 * Browsers (Stremio Web, Stremio Desktop 5, Nuvio's web player) can only play
 * an HLS stream when every playlist, key and segment is served with CORS
 * headers. Many IPTV origins do not send them. The relay fixes that: it
 * proxies playlists and segments through this addon and rewrites playlist
 * URIs so every follow-up request comes back through the relay too.
 *
 * Relay links are stateless and signed: /relay/r/{sig}/{base64url(url)}/{name}.
 * The server only proxies URLs it has signed itself (channel streams from
 * Famelack plus URIs found inside playlists it already served), so it cannot
 * be used as an open proxy. Private and loopback targets are rejected.
 */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { RelayError } from './errors.js';
import { applyCors, sendText } from './http.js';

const MAX_URL_LENGTH = 4096;
const MAX_REDIRECTS = 5;
const SIGNATURE_LENGTH = 22;
const DEFAULT_MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const PLAYLIST_CONTENT_TYPE = 'application/vnd.apple.mpegurl';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
  'kubernetes',
  'kubernetes.default',
  'kubernetes.default.svc'
]);

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.lan',
  '.intranet',
  '.corp',
  '.test',
  '.invalid',
  '.example'
];

function normalizeHostname(hostname) {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .replace(/%.*$/, '')
    .replace(/\.$/, '');
}

function parseIPv6(address) {
  const text = address.split('%')[0];
  const doubleIndex = text.indexOf('::');
  const parseGroups = (part) => (part ? part.split(':').map((group) => Number.parseInt(group, 16)) : []);
  let head;
  let tail;
  if (doubleIndex >= 0) {
    head = parseGroups(text.slice(0, doubleIndex));
    tail = parseGroups(text.slice(doubleIndex + 2));
    if (head.length + tail.length > 7) return null;
  } else {
    head = parseGroups(text);
    tail = [];
    if (head.length !== 8) return null;
  }
  const groups = [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail];
  if (groups.length !== 8 || groups.some((group) => !Number.isInteger(group) || group < 0 || group > 0xffff)) return null;
  return groups;
}

function embeddedIPv4(high, low) {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/**
 * True for loopback, private, link-local, carrier-grade NAT, multicast,
 * documentation and other reserved addresses that a public relay must never
 * talk to.
 */
export function isPrivateAddress(address) {
  const ip = normalizeHostname(address);
  const version = net.isIP(ip);

  if (version === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true; // multicast, reserved and broadcast
    return false;
  }

  if (version === 6) {
    let normalized = ip;
    const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
    if (dotted) {
      const octets = dotted[1].split('.').map(Number);
      const high = ((octets[0] << 8) | octets[1]).toString(16);
      const low = ((octets[2] << 8) | octets[3]).toString(16);
      normalized = `${ip.slice(0, -dotted[1].length)}${high}:${low}`;
    }
    const groups = parseIPv6(normalized);
    if (!groups) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

    if (groups.every((group) => group === 0)) return true; // ::
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true; // ::1
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return isPrivateAddress(embeddedIPv4(g6, g7)); // ::ffff:0:0/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateAddress(embeddedIPv4(g6, g7)); // ::/96
    if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateAddress(embeddedIPv4(g6, g7)); // NAT64
    if (g0 === 0x2002) return isPrivateAddress(embeddedIPv4(g1, g2)); // 6to4
    if (g0 === 0x2001 && g1 === 0x0000) return true; // Teredo
    if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
    if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0) return true; // benchmarking
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard-only
    if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
    if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link-local / site-local
    if ((g0 & 0xff00) === 0xff00) return true; // multicast
    return false;
  }

  // Not an IP address at all; callers only pass resolved or literal IPs.
  return true;
}

/** Is this hostname obviously internal? DNS answers are checked separately. */
export function isBlockedHostname(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (net.isIP(host)) return isPrivateAddress(host);
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (!host.includes('.')) return true; // single-label names only resolve on local networks
  return false;
}

function isPlaylistName(name) {
  return /\.m3u8?$/i.test(String(name || ''));
}

function sanitizeBasename(raw) {
  let base = String(raw || '');
  try {
    base = decodeURIComponent(base);
  } catch {
    // keep the raw text when it is not valid percent-encoding
  }
  base = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '');
  if (base.length > 48) base = base.slice(-48);
  return base;
}

/**
 * Cosmetic file name for a relayed resource. hls.js and Stremio's player look
 * at extensions, so playlists always end in .m3u8 and segments keep whatever
 * the origin called them.
 */
export function relayBasename(upstreamUrl, kind = 'auto') {
  let base = '';
  try {
    const parsed = new URL(upstreamUrl);
    const pathname = parsed.pathname || '/';
    // "/live/" is a directory index, not a resource named "live".
    const segment = pathname.endsWith('/') ? '' : pathname.split('/').pop() || '';
    base = sanitizeBasename(segment);
  } catch {
    base = '';
  }

  const playlistKind = kind === 'playlist' || (kind === 'auto' && isPlaylistName(base));
  if (playlistKind) {
    if (/\.m3u8$/i.test(base)) return base;
    if (/\.m3u$/i.test(base)) return `${base}8`;
    return base ? `${base}.m3u8` : 'index.m3u8';
  }
  if (kind === 'key') return base || 'key.bin';
  if (kind === 'segment') {
    if (!base) return 'segment.ts';
    return base.includes('.') ? base : `${base}.ts`;
  }
  if (base) return base;
  return 'resource.bin';
}

function attributeKind(tag) {
  switch (tag) {
    case '#EXT-X-KEY':
    case '#EXT-X-SESSION-KEY':
      return 'key';
    case '#EXT-X-MEDIA':
    case '#EXT-X-I-FRAME-STREAM-INF':
    case '#EXT-X-RENDITION-REPORT':
      return 'playlist';
    case '#EXT-X-MAP':
    case '#EXT-X-PART':
    case '#EXT-X-PRELOAD-HINT':
      return 'segment';
    default:
      return 'auto';
  }
}

/**
 * Rewrite every URI in an HLS playlist (variant playlists, segments, keys,
 * init maps, alternative renditions) through `toRelayPath(absoluteUrl, kind)`.
 * Non-HTTP URIs (skd://, data:, ...) are left untouched.
 */
export function rewritePlaylist(text, playlistUrl, toRelayPath) {
  const lines = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const isMaster = lines.some((line) => line.startsWith('#EXT-X-STREAM-INF'));

  const convert = (uri, kind) => {
    const trimmed = String(uri).trim();
    if (!trimmed) return uri;
    let absolute;
    try {
      absolute = new URL(trimmed, playlistUrl);
    } catch {
      return uri;
    }
    if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') return uri;
    return toRelayPath(absolute.toString(), kind);
  };

  const out = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      out.push('');
      continue;
    }
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT') && line.includes('URI="')) {
        const colon = line.indexOf(':');
        const tag = colon >= 0 ? line.slice(0, colon) : line;
        const kind = attributeKind(tag);
        out.push(line.replace(/URI="([^"]*)"/g, (match, uri) => `URI="${convert(uri, kind)}"`));
      } else {
        out.push(line);
      }
      continue;
    }
    out.push(convert(line, isMaster ? 'playlist' : 'segment'));
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.length > 0 ? `${out.join('\n')}\n` : '';
}

function parseRelayRoute(pathname) {
  const parts = String(pathname || '').split('/');
  // ['', 'relay', 'r', sig, token, name...]
  if (parts.length < 5 || parts[1] !== 'relay' || parts[2] !== 'r') return null;
  const sig = parts[3];
  const token = parts[4];
  const name = parts.length > 5 ? parts[parts.length - 1] : '';
  return { sig, token, name };
}

function guessContentType(name, upstreamUrl) {
  const lower = String(name || '').toLowerCase();
  if (isPlaylistName(lower)) return PLAYLIST_CONTENT_TYPE;
  if (lower.endsWith('.ts')) return 'video/mp2t';
  if (lower.endsWith('.mp4') || lower.endsWith('.m4s') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.key')) return 'application/octet-stream';
  try {
    if (isPlaylistName(new URL(upstreamUrl).pathname)) return PLAYLIST_CONTENT_TYPE;
  } catch {
    // ignore
  }
  return 'application/octet-stream';
}

export class RelayService {
  constructor({
    secret = '',
    userAgent,
    timeoutMs = 15_000,
    logger = null,
    fetchImpl = globalThis.fetch,
    lookupImpl = null,
    dnsCacheMs = 5 * 60 * 1000,
    now = () => Date.now(),
    maxPlaylistBytes = DEFAULT_MAX_PLAYLIST_BYTES
  } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('RelayService needs a fetch implementation');
    const provided = secret === undefined || secret === null ? '' : String(secret);
    const rawSecret = provided.length > 0 ? provided : crypto.randomBytes(32).toString('hex');
    this.ephemeralSecret = provided.length === 0;
    this.key = crypto.createHash('sha256').update(rawSecret, 'utf8').digest();
    this.userAgent = userAgent;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.lookupImpl = lookupImpl || ((hostname, options) => dns.lookup(hostname, options));
    this.dnsCacheMs = dnsCacheMs;
    this.now = now;
    this.maxPlaylistBytes = maxPlaylistBytes;
    this.dnsCache = new Map();
  }

  signature(token) {
    return crypto.createHmac('sha256', this.key).update(token).digest('base64url').slice(0, SIGNATURE_LENGTH);
  }

  /** Path (without the addon's base URL) that proxies `upstreamUrl`. */
  relayPath(upstreamUrl, kind = 'auto') {
    const token = Buffer.from(String(upstreamUrl), 'utf8').toString('base64url');
    const sig = this.signature(token);
    return `/relay/r/${sig}/${token}/${relayBasename(upstreamUrl, kind)}`;
  }

  /** Validate a signed relay link and return the upstream URL, or null. */
  verify(sig, token) {
    if (typeof sig !== 'string' || typeof token !== 'string') return null;
    if (sig.length !== SIGNATURE_LENGTH || token.length === 0 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
    const expected = this.signature(token);
    const given = Buffer.from(sig, 'utf8');
    const wanted = Buffer.from(expected, 'utf8');
    if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
    let raw;
    try {
      raw = Buffer.from(token, 'base64url').toString('utf8');
    } catch {
      return null;
    }
    if (raw.length === 0 || raw.length > MAX_URL_LENGTH) return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  }

  /** Rewrite a playlist so all of its URIs point back at this relay. */
  rewritePlaylist(text, playlistUrl) {
    return rewritePlaylist(text, playlistUrl, (absoluteUrl, kind) => this.relayPath(absoluteUrl, kind));
  }

  /**
   * Handle /relay/* requests. Always responds (including errors) and returns true.
   */
  async handleRequest(req, res, { method, pathname }) {
    applyCors(res);
    try {
      const route = parseRelayRoute(pathname);
      if (!route) {
        sendText(res, 404, 'Unknown relay route');
        return true;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method not allowed', { Allow: 'GET, HEAD, OPTIONS' });
        return true;
      }
      const upstreamUrl = this.verify(route.sig, route.token);
      if (!upstreamUrl) {
        sendText(res, 403, 'Invalid relay link');
        return true;
      }
      if (method === 'HEAD') {
        // Stremio's player probes stream.url with HEAD to pick a playback engine.
        res.writeHead(200, {
          'Content-Type': guessContentType(route.name, upstreamUrl),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end();
        return true;
      }
      await this.#proxy(req, res, upstreamUrl, route.name);
    } catch (error) {
      if (res.writableEnded || res.destroyed) return true;
      if (error instanceof RelayError) {
        sendText(res, error.status, error.message);
        return true;
      }
      this.logger?.warn?.(`[relay] unexpected error: ${error.message}`);
      sendText(res, 502, 'Relay error');
    }
    return true;
  }

  /**
   * Fetch an upstream resource, following redirects by hand so every hop is
   * checked against the SSRF rules (fetch's own redirect handling would not).
   */
  async #openUpstream(initialUrl, headers, signal, state) {
    let current = new URL(initialUrl);
    for (let hop = 0; ; hop += 1) {
      await this.#assertFetchable(current);
      const requestUrl = new URL(current.toString());
      const hopHeaders = { ...headers };
      if (requestUrl.username || requestUrl.password) {
        let credentials = `${requestUrl.username}:${requestUrl.password}`;
        try {
          credentials = `${decodeURIComponent(requestUrl.username)}:${decodeURIComponent(requestUrl.password)}`;
        } catch {
          // keep percent-encoded credentials as they are
        }
        hopHeaders.authorization = `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`;
        requestUrl.username = '';
        requestUrl.password = '';
      }

      let response;
      try {
        response = await this.fetchImpl(requestUrl.toString(), {
          method: 'GET',
          headers: hopHeaders,
          redirect: 'manual',
          signal
        });
      } catch (error) {
        if (state.clientClosed) return { aborted: true };
        if (state.timedOut) throw new RelayError(504, 'upstream_timeout', 'Upstream server did not respond in time');
        const reason = error?.cause?.code || error?.code || error?.message || 'network error';
        throw new RelayError(502, 'upstream_unreachable', `Could not reach the upstream server (${reason})`);
      }

      const location = [301, 302, 303, 307, 308].includes(response.status)
        ? response.headers.get('location')
        : null;
      if (location) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        if (hop >= MAX_REDIRECTS) {
          throw new RelayError(502, 'too_many_redirects', 'Upstream server redirected too many times');
        }
        let next;
        try {
          next = new URL(location, requestUrl);
        } catch {
          throw new RelayError(502, 'bad_redirect', 'Upstream server sent an invalid redirect');
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new RelayError(502, 'bad_redirect', 'Upstream server redirected to an unsupported protocol');
        }
        current = next;
        continue;
      }
      return { upstream: response, finalUrl: requestUrl.toString() };
    }
  }

  async #proxy(req, res, upstreamUrl, name) {
    const controller = new AbortController();
    const state = { clientClosed: false, timedOut: false };
    const onClose = () => {
      if (!res.writableEnded) {
        state.clientClosed = true;
        controller.abort(new Error('client closed connection'));
      }
    };
    res.on('close', onClose);

    const headers = { 'user-agent': this.userAgent, accept: '*/*', 'accept-encoding': 'identity' };
    if (req.headers && typeof req.headers.range === 'string') headers.range = req.headers.range;

    const headerTimer = setTimeout(() => {
      state.timedOut = true;
      controller.abort(new Error('upstream headers timed out'));
    }, this.timeoutMs);

    let opened;
    try {
      opened = await this.#openUpstream(upstreamUrl, headers, controller.signal, state);
    } finally {
      clearTimeout(headerTimer);
    }
    if (opened.aborted) {
      res.off('close', onClose);
      controller.abort(new Error('client closed connection'));
      return;
    }
    const { upstream, finalUrl: upstreamFinal } = opened;

    try {
      const status = upstream.status;
      if (status >= 400) {
        try {
          await upstream.body?.cancel();
        } catch {
          // ignore
        }
        if (!res.headersSent && !res.destroyed) {
          sendText(res, status, `Upstream server responded with HTTP ${status}`);
        }
        return;
      }
      if (status !== 200 && status !== 206) {
        try {
          await upstream.body?.cancel();
        } catch {
          // ignore
        }
        throw new RelayError(502, 'upstream_bad_status', `Unexpected upstream response (HTTP ${status})`);
      }

      const upstreamType = String(upstream.headers.get('content-type') || '').toLowerCase();
      let upstreamPathname = '';
      try {
        upstreamPathname = new URL(upstreamFinal).pathname;
      } catch {
        upstreamPathname = '';
      }
      const looksLikePlaylist = upstreamType.includes('mpegurl')
        || isPlaylistName(name)
        || isPlaylistName(upstreamPathname);

      if (looksLikePlaylist) {
        let buffer;
        const bodyTimer = setTimeout(() => {
          state.timedOut = true;
          controller.abort(new Error('upstream playlist body timed out'));
        }, this.timeoutMs);
        try {
          buffer = await this.#readLimited(upstream, this.maxPlaylistBytes);
        } catch (error) {
          if (error instanceof RelayError) throw error;
          if (state.clientClosed) return;
          if (state.timedOut) throw new RelayError(504, 'upstream_timeout', 'Upstream server did not finish sending the playlist in time');
          throw new RelayError(502, 'upstream_read_failed', 'Could not read the playlist from the upstream server');
        } finally {
          clearTimeout(bodyTimer);
        }
        const text = buffer.toString('utf8');
        if (!/^\uFEFF?\s*#EXTM3U/.test(text)) {
          throw new RelayError(502, 'not_a_playlist', 'Upstream did not return an HLS playlist');
        }
        const body = Buffer.from(this.rewritePlaylist(text, upstreamFinal), 'utf8');
        if (res.destroyed) return;
        res.writeHead(200, {
          // Stremio's player compares this header to the exact string below.
          'Content-Type': PLAYLIST_CONTENT_TYPE,
          'Content-Length': body.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(body);
        return;
      }

      const responseHeaders = {
        'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      };
      const encoding = String(upstream.headers.get('content-encoding') || '').trim().toLowerCase();
      const length = upstream.headers.get('content-length');
      if (encoding && encoding !== 'identity') responseHeaders['Content-Encoding'] = upstream.headers.get('content-encoding');
      else if (length) responseHeaders['Content-Length'] = length;
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) responseHeaders['Content-Range'] = contentRange;
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) responseHeaders['Accept-Ranges'] = acceptRanges;

      if (res.destroyed) {
        try {
          await upstream.body?.cancel();
        } catch {
          // ignore
        }
        return;
      }
      res.writeHead(status, responseHeaders);
      if (!upstream.body) {
        res.end();
        return;
      }
      try {
        await pipeline(Readable.fromWeb(upstream.body), res);
      } catch (error) {
        if (!clientClosed) this.logger?.debug?.(`[relay] upstream stream ended early: ${error.message}`);
        if (!res.writableEnded) res.destroy();
      }
    } finally {
      res.off('close', onClose);
    }
  }

  async #readLimited(upstream, limit) {
    const declared = Number(upstream.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) {
      try {
        await upstream.body?.cancel();
      } catch {
        // ignore
      }
      throw new RelayError(502, 'playlist_too_large', 'Upstream playlist is too large');
    }
    if (!upstream.body) return Buffer.alloc(0);
    const reader = upstream.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        throw new RelayError(502, 'playlist_too_large', 'Upstream playlist is too large');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  }

  async #assertFetchable(url) {
    const host = normalizeHostname(url.hostname);
    if (!host) throw new RelayError(400, 'bad_url', 'Relay target has no host');
    if (net.isIP(host)) {
      if (isPrivateAddress(host)) throw new RelayError(403, 'blocked_host', 'Relay target is not a public address');
      return;
    }
    if (isBlockedHostname(host)) throw new RelayError(403, 'blocked_host', 'Relay target host is not allowed');

    const now = this.now();
    const cached = this.dnsCache.get(host);
    if (cached && cached.expiresAt > now) {
      if (!cached.ok) throw new RelayError(403, 'blocked_host', 'Relay target resolves to a non-public address');
      return;
    }

    let addresses;
    try {
      addresses = await this.lookupImpl(host, { all: true });
    } catch (error) {
      throw new RelayError(502, 'dns_failed', `Could not resolve relay host ${host}`);
    }
    const list = Array.isArray(addresses) ? addresses : [addresses];
    const ok = list.length > 0 && list.every((entry) => {
      const address = typeof entry === 'string' ? entry : entry?.address;
      return typeof address === 'string' && net.isIP(normalizeHostname(address)) !== 0 && !isPrivateAddress(address);
    });
    if (this.dnsCache.size > 500) this.dnsCache.clear();
    this.dnsCache.set(host, { ok, expiresAt: now + this.dnsCacheMs });
    if (!ok) throw new RelayError(403, 'blocked_host', 'Relay target resolves to a non-public address');
  }
}
