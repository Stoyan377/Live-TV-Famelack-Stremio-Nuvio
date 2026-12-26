/**
 * Small HTTP helpers shared by the addon server and the HLS relay.
 */
export const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, Origin, X-Requested-With, If-None-Match, If-Modified-Since',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag, Cache-Control',
  'Access-Control-Max-Age': '86400'
});

/** Set every CORS header on a ServerResponse. Safe to call more than once. */
export function applyCors(res) {
  for (const [name, value] of Object.entries(CORS_HEADERS)) {
    res.setHeader(name, value);
  }
}

/** A plain-text response with the headers the relay needs. */
export function sendText(res, status, message, extraHeaders = {}) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = Buffer.from(String(message), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}
