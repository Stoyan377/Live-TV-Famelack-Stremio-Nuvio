import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import {
  RelayService,
  relayBasename,
  rewritePlaylist,
  isPrivateAddress,
  isBlockedHostname
} from '../src/relay.js';
import { DATA_ROOT, createFamelackFetch, testConfig, PUBLIC_IP_LOOKUP, getJson } from '../test-support/fixtures.js';

const silentLogger = { error() {}, warn() {}, info() {}, debug() {} };

function responseFromScript(script) {
  if (typeof script === 'function') return script();
  if (script instanceof Response) return script.clone();
  const headers = { ...(script.headers || {}) };
  if (script.contentLength !== undefined) headers['content-length'] = String(script.contentLength);
  let body = script.body ?? '';
  if (typeof body === 'string' && script.contentType && !headers['content-type']) headers['content-type'] = script.contentType;
  if (typeof body === 'string' && headers['content-type']?.includes('mpegurl')) body = Buffer.from(body, 'utf8');
  return new Response(body, { status: script.status ?? 200, headers });
}

/**
 * Start the full addon with a routing fetch: Famelack JSON comes from the
 * fixture directory, everything else from `scripts` keyed by upstream URL.
 */
async function startRelayApp({
  scripts = {},
  lookupImpl = PUBLIC_IP_LOOKUP,
  config = {},
  relaySecret = undefined,
  wrapFetch = null
} = {}) {
  const famelack = createFamelackFetch();
  const upstreamCalls = [];
  const lookupCalls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith(DATA_ROOT)) return famelack.fetch(url, init);
    upstreamCalls.push({ url: target, init });
    if (wrapFetch) {
      const wrapped = await wrapFetch(target, init);
      if (wrapped !== undefined) return wrapped;
    }
    if (!Object.prototype.hasOwnProperty.call(scripts, target)) {
      return new Response('missing script', { status: 404 });
    }
    return responseFromScript(scripts[target]);
  };
  const lookup = async (hostname, options) => {
    lookupCalls.push({ hostname, options });
    return lookupImpl(hostname, options);
  };
  const app = createApp({
    config: testConfig(config),
    logger: silentLogger,
    fetchImpl,
    lookupImpl: lookup,
    ...(relaySecret !== undefined ? { relaySecret } : {})
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', () => {
      app.server.off('error', reject);
      resolve();
    });
  });
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;
  const close = () => new Promise((resolve) => app.server.close(resolve));
  return { app, base, port, famelack, upstreamCalls, lookupCalls, close };
}

function decodeRelayPath(relay, path) {
  const parts = path.split('/');
  assert.equal(parts[1], 'relay');
  assert.equal(parts[2], 'r');
  const [, , , sig, token, ...rest] = parts;
  const name = rest.join('/');
  const upstream = relay.verify(sig, token);
  return { upstream, name, sig, token };
}

function mediaPlaylist(lines) {
  return `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:1\n${lines.join('\n')}\n`;
}

test('isPrivateAddress classifies reserved, private and public IPv4/IPv6 addresses', () => {
  const blocked = [
    '0.0.0.0', '10.0.0.1', '100.64.0.1', '100.127.255.255', '127.0.0.1', '169.254.169.254',
    '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.1', '192.168.1.1', '198.18.0.1',
    '198.19.255.255', '198.51.100.1', '203.0.113.5', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:192.168.1.1', 'fc00::1', 'fd12:3456::1',
    'fe80::1', 'fec0::1', 'ff02::1', '2001:db8::1', '64:ff9b::127.0.0.1', '2002:7f00:0001::1',
    'example.com', ''
  ];
  for (const address of blocked) {
    assert.equal(isPrivateAddress(address), true, `${address} should be blocked`);
  }
  const allowed = [
    '1.1.1.1', '8.8.8.8', '9.9.9.9', '93.184.216.34', '100.63.255.255', '100.128.0.0',
    '172.15.255.255', '172.32.0.1', '192.169.0.1', '2606:4700:4700::1111', '2001:4860:4860::8888',
    '::ffff:8.8.8.8', '64:ff9b::8.8.8.8'
  ];
  for (const address of allowed) {
    assert.equal(isPrivateAddress(address), false, `${address} should be allowed`);
  }
});

test('isBlockedHostname blocks local names and private literals but allows public hosts', () => {
  for (const host of [
    '', 'localhost', 'LOCALHOST', 'api.localhost', 'printer.local', 'metadata.google.internal',
    'db.internal', 'nas.localdomain', 'foo.home.arpa', 'service.lan', 'intranet', 'metadata',
    '127.0.0.1', '10.0.0.1', '[::1]', '169.254.169.254', '::ffff:127.0.0.1'
  ]) {
    assert.equal(isBlockedHostname(host), true, `${host} should be blocked`);
  }
  for (const host of ['example.com', 'cdn.example.com', 'a.b.c.example.org', '8.8.8.8', '[2606:4700:4700::1111]']) {
    assert.equal(isBlockedHostname(host), false, `${host} should be allowed`);
  }
});

test('relayBasename produces safe, extension-aware names', () => {
  assert.equal(relayBasename('https://cdn.example.com/live/playlist.m3u8', 'playlist'), 'playlist.m3u8');
  assert.equal(relayBasename('https://cdn.example.com/live/master.m3u', 'playlist'), 'master.m3u8');
  assert.equal(relayBasename('https://cdn.example.com/live/stream', 'playlist'), 'stream.m3u8');
  assert.equal(relayBasename('https://cdn.example.com/', 'playlist'), 'index.m3u8');
  assert.equal(relayBasename('https://cdn.example.com/live/?token=1', 'playlist'), 'index.m3u8');
  assert.equal(relayBasename('https://cdn.example.com/seg/123.ts?x=1', 'segment'), '123.ts');
  assert.equal(relayBasename('https://cdn.example.com/seg/chunk', 'segment'), 'chunk.ts');
  assert.equal(relayBasename('https://cdn.example.com/seg/chunk', 'auto'), 'chunk');
  assert.equal(relayBasename('https://cdn.example.com/', 'segment'), 'segment.ts');
  assert.equal(relayBasename('https://cdn.example.com/keys/k1', 'key'), 'k1');
  assert.equal(relayBasename('https://cdn.example.com/', 'key'), 'key.bin');
  assert.equal(relayBasename('https://cdn.example.com/', 'auto'), 'resource.bin');
  assert.equal(relayBasename('https://cdn.example.com/a%20b/c:d*e.m3u8', 'playlist'), 'c_d_e.m3u8');
  assert.equal(relayBasename('https://cdn.example.com/%2e%2e/%2e%2e', 'playlist'), 'index.m3u8');
  const long = relayBasename(`https://cdn.example.com/${'x'.repeat(80)}.m3u8`, 'playlist');
  assert.ok(long.length <= 48);
  assert.ok(long.endsWith('.m3u8'));
});

test('rewritePlaylist rewrites every kind of URI in a master playlist', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",URI="audio/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="a"',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2400000',
    'https://cdn2.example.com/high/index.m3u8?token=a&b=1',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="iframe/index.m3u8"',
    '#EXT-X-SESSION-DATA:DATA-ID="com.example.title",URI="data.json"',
    ''
  ].join('\r\n');
  const calls = [];
  const output = rewritePlaylist(master, 'https://cdn.example.com/live/master/index.m3u8?x=1', (absolute, kind) => {
    calls.push([absolute, kind]);
    return `/relay/${calls.length}/${kind}`;
  });
  assert.equal(output.includes('\r'), false);
  assert.deepEqual(calls, [
    ['https://cdn.example.com/live/master/audio/en.m3u8', 'playlist'],
    ['https://cdn.example.com/live/master/low/index.m3u8', 'playlist'],
    ['https://cdn2.example.com/high/index.m3u8?token=a&b=1', 'playlist'],
    ['https://cdn.example.com/live/master/iframe/index.m3u8', 'playlist'],
    ['https://cdn.example.com/live/master/data.json', 'auto']
  ]);
  assert.match(output, /URI="\/relay\/1\/playlist"/);
  assert.match(output, /\n\/relay\/2\/playlist\n/);
  assert.match(output, /\n\/relay\/3\/playlist\n/);
  assert.match(output, /#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="\/relay\/4\/playlist"/);
  assert.match(output, /#EXT-X-SESSION-DATA:DATA-ID="com.example.title",URI="\/relay\/5\/auto"/);
  assert.match(output, /#EXT-X-VERSION:6/);
  assert.equal(output.endsWith('\n'), true);
});

test('rewritePlaylist handles segments, keys, init maps, parts and leaves non-HTTP URIs alone', () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-PART:DURATION=0.5,URI="parts/part1.m4s"',
    '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="parts/part2.m4s"',
    '#EXT-X-RENDITION-REPORT:URI="../low/index.m3u8",LAST-MSN=3',
    '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://fairplay-key",KEYFORMAT="com.apple.streamingkeydelivery"',
    '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="https://keys.example.com/session.key"',
    '#EXTINF:4.0,',
    'seg1.ts',
    '#EXTINF:4.0,',
    '//cdn2.example.com/seg2.ts',
    '#EXTINF:4.0,',
    'https://cdn3.example.com/seg3.ts?token=abc',
    '#EXT-X-ENDLIST'
  ].join('\n');
  const calls = [];
  const output = rewritePlaylist(media, 'https://cdn.example.com/live/channel/index.m3u8', (absolute, kind) => {
    calls.push([absolute, kind]);
    return `R${calls.length}`;
  });
  assert.deepEqual(calls, [
    ['https://cdn.example.com/live/channel/key.bin', 'key'],
    ['https://cdn.example.com/live/channel/init.mp4', 'segment'],
    ['https://cdn.example.com/live/channel/parts/part1.m4s', 'segment'],
    ['https://cdn.example.com/live/channel/parts/part2.m4s', 'segment'],
    ['https://cdn.example.com/live/low/index.m3u8', 'playlist'],
    ['https://keys.example.com/session.key', 'key'],
    ['https://cdn.example.com/live/channel/seg1.ts', 'segment'],
    ['https://cdn2.example.com/seg2.ts', 'segment'],
    ['https://cdn3.example.com/seg3.ts?token=abc', 'segment']
  ]);
  assert.match(output, /#EXT-X-KEY:METHOD=AES-128,URI="R1",IV=0x/);
  assert.match(output, /#EXT-X-MAP:URI="R2"/);
  assert.match(output, /URI="skd:\/\/fairplay-key"/);
  assert.match(output, /\nR7\n#EXTINF:4.0,\nR8\n/);
  assert.match(output, /#EXT-X-ENDLIST\n$/);
});

test('RelayService signs relay links and rejects tampering', () => {
  const relay = new RelayService({ secret: 's3cret', lookupImpl: PUBLIC_IP_LOOKUP });
  const upstream = 'https://cdn.example.com/live/alpha.m3u8?token=a&b=2';
  const path = relay.relayPath(upstream, 'playlist');
  assert.match(path, /^\/relay\/r\/[A-Za-z0-9_-]{22}\/[A-Za-z0-9_-]+\/alpha\.m3u8$/);
  const [, , , sig, token, name] = path.split('/');
  assert.equal(name, 'alpha.m3u8');
  assert.equal(relay.verify(sig, token), upstream);
  assert.equal(Buffer.from(token, 'base64url').toString('utf8'), upstream);
  assert.equal(relay.ephemeralSecret, false);

  assert.equal(relay.verify('A'.repeat(22), token), null);
  assert.equal(relay.verify(sig, `${token}x`), null);
  assert.equal(relay.verify(sig.slice(0, 21), token), null);
  assert.equal(relay.verify(sig, ''), null);
  assert.equal(relay.verify(sig, 'not+base64url'), null);
  assert.equal(relay.verify(null, token), null);

  const other = new RelayService({ secret: 'different', lookupImpl: PUBLIC_IP_LOOKUP });
  assert.equal(other.verify(sig, token), null);

  // The same configured secret yields the same signature (important across replicas).
  const twin = new RelayService({ secret: 's3cret', lookupImpl: PUBLIC_IP_LOOKUP });
  assert.equal(twin.relayPath(upstream, 'playlist'), path);

  // Without RELAY_SECRET every process gets its own secret.
  const a = new RelayService({ lookupImpl: PUBLIC_IP_LOOKUP });
  const b = new RelayService({ lookupImpl: PUBLIC_IP_LOOKUP });
  assert.equal(a.ephemeralSecret, true);
  const aPath = a.relayPath(upstream, 'playlist');
  const [, , , aSig, aToken] = aPath.split('/');
  assert.notEqual(a.verify(aSig, aToken), null);
  assert.equal(b.verify(aSig, aToken), null);

  // Non-HTTP targets never verify.
  const fileRelay = new RelayService({ secret: 's3cret', lookupImpl: PUBLIC_IP_LOOKUP });
  const filePath = fileRelay.relayPath('file:///etc/passwd', 'playlist');
  const fileParts = filePath.split('/');
  assert.equal(fileRelay.verify(fileParts[3], fileParts[4]), null);
});

test('relay serves a rewritten master playlist with exact headers and no-store caching', async () => {
  const upstreamUrl = 'https://cdn.example.com/live/alpha.m3u8?token=a&b=2';
  const master = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",URI="audio/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="a"',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2400000',
    'https://cdn2.example.com/high/index.m3u8?token=a&b=1',
    ''
  ].join('\r\n');
  const ctx = await startRelayApp({
    scripts: {
      [upstreamUrl]: {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl; charset=utf-8' },
        body: master
      }
    }
  });
  try {
    const path = ctx.app.relay.relayPath(upstreamUrl, 'playlist');
    const response = await fetch(ctx.base + path);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/vnd.apple.mpegurl');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('access-control-expose-headers'), /Content-Type/);
    assert.equal(body.includes('https://cdn.example.com'), false);
    assert.equal(body.includes('low/index.m3u8'), false);
    assert.equal(body.includes('\r'), false);
    assert.ok(Number(response.headers.get('content-length')) === Buffer.byteLength(body));

    const lines = body.split('\n');
    // Find the URI lines in the rewritten body.
    const uriLines = lines.filter((line) => line && !line.startsWith('#'));
    assert.equal(uriLines.length, 2);
    const first = decodeRelayPath(ctx.app.relay, uriLines[0]);
    assert.equal(first.upstream, 'https://cdn.example.com/live/low/index.m3u8');
    assert.equal(first.name, 'index.m3u8');
    const second = decodeRelayPath(ctx.app.relay, uriLines[1]);
    assert.equal(second.upstream, 'https://cdn2.example.com/high/index.m3u8?token=a&b=1');
    assert.equal(second.name, 'index.m3u8');

    const audioLine = lines.find((line) => line.startsWith('#EXT-X-MEDIA'));
    const audioUri = /URI="([^"]+)"/.exec(audioLine)[1];
    const audio = decodeRelayPath(ctx.app.relay, audioUri);
    assert.equal(audio.upstream, 'https://cdn.example.com/live/audio/en.m3u8');
    assert.equal(audio.name, 'en.m3u8');

    assert.equal(ctx.upstreamCalls.length, 1);
    assert.equal(ctx.upstreamCalls[0].init.redirect, 'manual');
    assert.equal(ctx.upstreamCalls[0].init.headers['user-agent'], 'TestAgent/1.0');
    assert.equal(ctx.upstreamCalls[0].init.headers['accept-encoding'], 'identity');
    assert.equal(ctx.upstreamCalls[0].init.headers.accept, '*/*');
  } finally {
    await ctx.close();
  }
});

test('HEAD on relay links is answered locally with the right content type', async () => {
  const ctx = await startRelayApp();
  try {
    const playlistPath = ctx.app.relay.relayPath('https://cdn.example.com/live/x.m3u8', 'playlist');
    const playlist = await fetch(ctx.base + playlistPath, { method: 'HEAD' });
    assert.equal(playlist.status, 200);
    assert.equal(playlist.headers.get('content-type'), 'application/vnd.apple.mpegurl');
    assert.equal(playlist.headers.get('cache-control'), 'no-store');
    assert.equal(playlist.headers.get('access-control-allow-origin'), '*');
    assert.equal((await playlist.arrayBuffer()).byteLength, 0);

    const cases = [
      ['https://cdn.example.com/seg/1.ts', 'segment', 'video/mp2t'],
      ['https://cdn.example.com/seg/init.mp4', 'segment', 'video/mp4'],
      ['https://cdn.example.com/seg/chunk', 'segment', 'video/mp2t'],
      ['https://cdn.example.com/keys/k.bin', 'key', 'application/octet-stream'],
      ['https://cdn.example.com/x/resource', 'auto', 'application/octet-stream']
    ];
    for (const [url, kind, expected] of cases) {
      const path = ctx.app.relay.relayPath(url, kind);
      const res = await fetch(ctx.base + path, { method: 'HEAD' });
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), expected, path);
      assert.equal((await res.arrayBuffer()).byteLength, 0);
    }
    // HEAD must never touch the upstream origin.
    assert.equal(ctx.upstreamCalls.length, 0);
  } finally {
    await ctx.close();
  }
});

test('relay streams segments through and forwards Range, length and range headers', async () => {
  const segUrl = 'https://cdn.example.com/seg/0001.ts';
  const rangedUrl = 'https://cdn.example.com/seg/0002.ts';
  const segmentBytes = Buffer.from([0x47, 0x40, 0x00, 0x10, 0xde, 0xad, 0xbe, 0xef]);
  const ctx = await startRelayApp({
    scripts: {
      [segUrl]: {
        status: 200,
        headers: { 'content-type': 'video/mp2t', 'accept-ranges': 'bytes' },
        contentLength: segmentBytes.length,
        body: Buffer.from(segmentBytes)
      },
      [rangedUrl]: {
        status: 206,
        headers: {
          'content-type': 'video/mp2t',
          'content-range': 'bytes 0-3/8',
          'accept-ranges': 'bytes',
          'content-length': '4'
        },
        body: Buffer.from(segmentBytes.subarray(0, 4))
      }
    }
  });
  try {
    const full = await fetch(ctx.base + ctx.app.relay.relayPath(segUrl, 'segment'));
    const fullBody = Buffer.from(await full.arrayBuffer());
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp2t');
    assert.equal(full.headers.get('content-length'), '8');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(full.headers.get('cache-control'), 'no-store');
    assert.equal(full.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(fullBody, segmentBytes);
    assert.equal(ctx.upstreamCalls[0].init.headers.range, undefined);

    const ranged = await fetch(ctx.base + ctx.app.relay.relayPath(rangedUrl, 'segment'), {
      headers: { Range: 'bytes=0-3' }
    });
    const rangedBody = Buffer.from(await ranged.arrayBuffer());
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-type'), 'video/mp2t');
    assert.equal(ranged.headers.get('content-range'), 'bytes 0-3/8');
    assert.equal(ranged.headers.get('accept-ranges'), 'bytes');
    assert.equal(ranged.headers.get('content-length'), '4');
    assert.equal(ranged.headers.get('cache-control'), 'no-store');
    assert.deepEqual(rangedBody, segmentBytes.subarray(0, 4));
    assert.equal(ctx.upstreamCalls.length, 2);
    assert.equal(ctx.upstreamCalls[1].init.headers.range, 'bytes=0-3');
    assert.equal(ctx.upstreamCalls[1].init.headers['accept-encoding'], 'identity');
  } finally {
    await ctx.close();
  }
});

test('relay redirects are followed manually only to public HTTP(S) hosts', async () => {
  const startUrl = 'https://cdn.example.com/start.m3u8';
  const finalUrl = 'https://cdn2.example.com/final/dir/index.m3u8?x=1';
  const playlist = mediaPlaylist(['#EXTINF:4.0,', 'seg.ts', '#EXTINF:4.0,', '../other.ts', '#EXT-X-ENDLIST']);
  const ctx = await startRelayApp({
    scripts: {
      [startUrl]: () => new Response(null, { status: 302, headers: { location: '../final/dir/index.m3u8?x=1' } }),
      'https://cdn.example.com/final/dir/index.m3u8?x=1': {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        body: playlist
      }
    }
  });
  try {
    // A relative Location header is resolved against the URL that was requested.
    const res = await fetch(ctx.base + ctx.app.relay.relayPath(startUrl, 'playlist'));
    assert.equal(res.status, 200);
    const lines = (await res.text()).split('\n');
    const uris = lines.filter((line) => line && !line.startsWith('#'));
    const first = decodeRelayPath(ctx.app.relay, uris[0]);
    assert.equal(first.upstream, 'https://cdn.example.com/final/dir/seg.ts');
    const second = decodeRelayPath(ctx.app.relay, uris[1]);
    assert.equal(second.upstream, 'https://cdn.example.com/final/other.ts');
    assert.deepEqual(ctx.upstreamCalls.map((call) => call.url), [startUrl, 'https://cdn.example.com/final/dir/index.m3u8?x=1']);
  } finally {
    await ctx.close();
  }

  // Absolute redirect to another public host; relative URIs resolve against the final URL.
  const ctx2 = await startRelayApp({
    scripts: {
      [startUrl]: { status: 301, headers: { location: finalUrl } },
      [finalUrl]: { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' }, body: playlist }
    }
  });
  try {
    const res = await fetch(ctx2.base + ctx2.app.relay.relayPath(startUrl, 'playlist'));
    assert.equal(res.status, 200);
    const uris = (await res.text()).split('\n').filter((line) => line && !line.startsWith('#'));
    assert.equal(decodeRelayPath(ctx2.app.relay, uris[0]).upstream, 'https://cdn2.example.com/final/dir/seg.ts');
    assert.equal(decodeRelayPath(ctx2.app.relay, uris[1]).upstream, 'https://cdn2.example.com/final/other.ts');
    assert.deepEqual(ctx2.upstreamCalls.map((call) => call.url), [startUrl, finalUrl]);
  } finally {
    await ctx2.close();
  }

  // A redirect to a private address is rejected before it is fetched.
  const ctx3 = await startRelayApp({
    scripts: {
      [startUrl]: { status: 302, headers: { location: 'http://127.0.0.1:7099/health' } }
    }
  });
  try {
    const res = await fetch(ctx3.base + ctx3.app.relay.relayPath(startUrl, 'playlist'));
    assert.equal(res.status, 403);
    assert.match(await res.text(), /not a public address/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(ctx3.upstreamCalls.length, 1);
  } finally {
    await ctx3.close();
  }

  // Redirect loops stop after the configured number of hops.
  const loopCtx = await startRelayApp({
    scripts: {
      'https://a.example.com/0': { status: 302, headers: { location: 'https://a.example.com/1' } },
      'https://a.example.com/1': { status: 302, headers: { location: 'https://a.example.com/2' } },
      'https://a.example.com/2': { status: 302, headers: { location: 'https://a.example.com/3' } },
      'https://a.example.com/3': { status: 302, headers: { location: 'https://a.example.com/4' } },
      'https://a.example.com/4': { status: 302, headers: { location: 'https://a.example.com/5' } },
      'https://a.example.com/5': { status: 302, headers: { location: 'https://a.example.com/6' } }
    }
  });
  try {
    const res = await fetch(loopCtx.base + loopCtx.app.relay.relayPath('https://a.example.com/0', 'playlist'));
    assert.equal(res.status, 502);
    assert.match(await res.text(), /redirected too many times/);
    assert.equal(loopCtx.upstreamCalls.length, 6);
  } finally {
    await loopCtx.close();
  }
});

test('relay blocks hostnames that resolve to private addresses and caches DNS decisions', async () => {
  const url = 'https://rebind.example.com/live/index.m3u8';
  let lookups = 0;
  const ctx = await startRelayApp({
    scripts: { [url]: { status: 200, contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n' } },
    lookupImpl: async (hostname, options) => {
      lookups += 1;
      assert.equal(options.all, true);
      return [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }];
    }
  });
  try {
    const path = ctx.app.relay.relayPath(url, 'playlist');
    const first = await fetch(ctx.base + path);
    assert.equal(first.status, 403);
    assert.match(await first.text(), /resolves to a non-public address/);
    assert.equal(ctx.upstreamCalls.length, 0);
    assert.equal(lookups, 1);
    assert.deepEqual(ctx.lookupCalls[0], { hostname: 'rebind.example.com', options: { all: true } });

    // The blocked decision is cached for a while.
    const second = await fetch(ctx.base + path);
    assert.equal(second.status, 403);
    assert.equal(lookups, 1);
    assert.equal(ctx.upstreamCalls.length, 0);
  } finally {
    await ctx.close();
  }

  // DNS failures produce a 502 and nothing is fetched.
  const failing = await startRelayApp({
    lookupImpl: async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    }
  });
  try {
    const res = await fetch(failing.base + failing.app.relay.relayPath(url, 'playlist'));
    assert.equal(res.status, 502);
    assert.match(await res.text(), /Could not resolve relay host/);
    assert.equal(failing.upstreamCalls.length, 0);
  } finally {
    await failing.close();
  }

  // Public DNS answers are accepted and remembered.
  let publicLookups = 0;
  const good = await startRelayApp({
    scripts: { [url]: { status: 200, contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n' } },
    lookupImpl: async () => {
      publicLookups += 1;
      return [{ address: '93.184.216.34', family: 4 }];
    }
  });
  try {
    const path = good.app.relay.relayPath(url, 'playlist');
    assert.equal((await fetch(good.base + path)).status, 200);
    assert.equal((await fetch(good.base + path)).status, 200);
    assert.equal(publicLookups, 1);
  } finally {
    await good.close();
  }
});

test('relay sends URL credentials as a Basic Authorization header and strips them from the URL', async () => {
  const url = 'https://user:p%40ss@cdn.example.com/auth/index.m3u8';
  let seenUrl = null;
  let seenAuth = null;
  const ctx = await startRelayApp({
    wrapFetch: async (target, init) => {
      seenUrl = target;
      seenAuth = init.headers.authorization;
      return new Response(mediaPlaylist(['#EXTINF:4.0,', 'seg.ts', '#EXT-X-ENDLIST']), {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' }
      });
    }
  });
  try {
    const res = await fetch(ctx.base + ctx.app.relay.relayPath(url, 'playlist'));
    assert.equal(res.status, 200);
    assert.equal(seenUrl, 'https://cdn.example.com/auth/index.m3u8');
    assert.equal(seenAuth, `Basic ${Buffer.from('user:p@ss', 'utf8').toString('base64')}`);
  } finally {
    await ctx.close();
  }
});

test('relay passes through upstream error statuses and rejects non-playlist responses', async () => {
  const ctx = await startRelayApp({
    scripts: {
      'https://cdn.example.com/forbidden.m3u8': { status: 403, body: 'denied' },
      'https://cdn.example.com/broken.m3u8': { status: 404, body: 'gone' },
      'https://cdn.example.com/notplaylist.m3u8': { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>nope</html>' },
      'https://cdn.example.com/empty.m3u8': { status: 200, contentType: 'application/vnd.apple.mpegurl', body: '' },
      'https://cdn.example.com/redirect-nowhere.m3u8': { status: 302 }
    }
  });
  try {
    for (const [file, expected] of [['forbidden.m3u8', 403], ['broken.m3u8', 404]]) {
      const res = await fetch(ctx.base + ctx.app.relay.relayPath(`https://cdn.example.com/${file}`, 'playlist'));
      assert.equal(res.status, expected);
      assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.match(await res.text(), new RegExp(`HTTP ${expected}`));
    }
    for (const file of ['notplaylist.m3u8', 'empty.m3u8']) {
      const res = await fetch(ctx.base + ctx.app.relay.relayPath(`https://cdn.example.com/${file}`, 'playlist'));
      assert.equal(res.status, 502, file);
      assert.match(await res.text(), /did not return an HLS playlist/);
    }
    const redirectNowhere = await fetch(ctx.base + ctx.app.relay.relayPath('https://cdn.example.com/redirect-nowhere.m3u8', 'playlist'));
    assert.equal(redirectNowhere.status, 502);
    assert.match(await redirectNowhere.text(), /Unexpected upstream response/);
  } finally {
    await ctx.close();
  }
});

test('relay rejects bad signatures, unknown routes, wrong methods and disabled mode', async () => {
  const ctx = await startRelayApp({
    scripts: { 'https://cdn.example.com/x.m3u8': { status: 200, contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n' } }
  });
  try {
    const good = ctx.app.relay.relayPath('https://cdn.example.com/x.m3u8', 'playlist');
    const badSig = good.replace(/\/r\/[^/]+\//, '/r/AAAAAAAAAAAAAAAAAAAAAA/');
    const res = await fetch(ctx.base + badSig);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(await res.text(), 'Invalid relay link');

    const shortSig = good.replace(/\/r\/[^/]+\//, '/r/abc/');
    assert.equal((await fetch(ctx.base + shortSig)).status, 403);

    const post = await fetch(ctx.base + good, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD, OPTIONS');
    assert.equal(post.headers.get('access-control-allow-origin'), '*');

    assert.equal((await fetch(ctx.base + '/relay')).status, 404);
    assert.equal((await fetch(ctx.base + '/relay/nope')).status, 404);
    assert.equal(ctx.upstreamCalls.length, 0);

    // A link signed for another URL cannot be reused for this one.
    const other = ctx.app.relay.relayPath('https://cdn.example.com/other.m3u8', 'playlist').split('/');
    const mix = `/relay/r/${other[3]}/${good.split('/')[4]}/x.m3u8`;
    assert.equal((await fetch(ctx.base + mix)).status, 403);
  } finally {
    await ctx.close();
  }

  const disabled = await startRelayApp({ config: { relay: false } });
  try {
    const res = await getJson(`${disabled.base}/relay/r/abc/def/index.m3u8`);
    assert.equal(res.response.status, 404);
    assert.deepEqual(res.body, { error: 'The relay is disabled on this server.', code: 'relay_disabled' });
    assert.equal(res.response.headers.get('access-control-allow-origin'), '*');
    const stream = await getJson(`${disabled.base}/stream/tv/famelack:alphaNewsHD01.json`);
    assert.equal(stream.response.status, 200);
    assert.equal(stream.body.streams[0].url, 'https://cdn.example.com/live/alpha.m3u8');
    assert.equal(stream.body.streams[0].url.includes('/relay/'), false);
    assert.equal(stream.body.streams.some((s) => s.description.includes('add-on relay')), false);
  } finally {
    await disabled.close();
  }
});

test('relay times out slow upstreams with 504', async () => {
  const ctx = await startRelayApp({
    config: { relayTimeoutMs: 25 },
    wrapFetch: (target, init) => new Promise((resolve, reject) => {
      const fail = () => reject(init.signal?.reason || new Error('aborted'));
      if (init.signal?.aborted) fail();
      else init.signal?.addEventListener('abort', fail, { once: true });
    })
  });
  try {
    const res = await fetch(ctx.base + ctx.app.relay.relayPath('https://cdn.example.com/slow.m3u8', 'playlist'));
    assert.equal(res.status, 504);
    assert.match(await res.text(), /did not respond in time/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
  } finally {
    await ctx.close();
  }
});

test('RelayService enforces the playlist size cap', async () => {
  const upstreamUrl = 'https://cdn.example.com/big.m3u8';
  const bigBody = `#EXTM3U\n${'#EXTINF:4.0,\nseg.ts\n'.repeat(20)}#EXT-X-ENDLIST\n`;
  const relay = new RelayService({
    secret: 'cap-test',
    userAgent: 'TestAgent/1.0',
    maxPlaylistBytes: 64,
    lookupImpl: PUBLIC_IP_LOOKUP,
    fetchImpl: async () => new Response(bigBody, {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl', 'content-length': String(Buffer.byteLength(bigBody)) }
    })
  });
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://internal.invalid');
    relay.handleRequest(req, res, { method: req.method, pathname });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(base + relay.relayPath(upstreamUrl, 'playlist'));
    assert.equal(res.status, 502);
    assert.match(await res.text(), /playlist is too large/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
