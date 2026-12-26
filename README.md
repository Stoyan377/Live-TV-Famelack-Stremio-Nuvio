# Famelack Live TV — unofficial Stremio & Nuvio addon

An unofficial Stremio/Nuvio addon for watching free live TV channels listed in the public
[Famelack TV directory](https://famelack.com/tv).

**Live instance:** <https://famelack-live-tv.onrender.com/> — manifest:
`https://famelack-live-tv.onrender.com/manifest.json`. It is hosted on Render's free plan, so the
first request after a period of inactivity may take up to a minute while the service wakes up.

It is a small, self-contained Node.js server with **zero npm dependencies**:

- three TV catalogs — **Bulgarian TV** (every Bulgarian channel in one list, first in the
  addon), **Live TV** (all channels, filterable by 29 categories, searchable) and
  **Live TV by Country** (filterable by the 30 countries with the most channels);
- a **programme guide (EPG)** built from free
  [Open-EPG](https://www.open-epg.com/app/guides.php) country XMLTV guides, working with
  Stremio Native EPG and Nuvio's add-on guide loader;
- channel metadata with generated poster art for every channel;
- **HLS** streams (each source Famelack lists) and **YouTube** live embeds as backup/source;
- an optional **HLS relay** that rewrites playlists and proxies segments with CORS headers, so
  streams play in browser-based players (Stremio Web, Stremio Desktop 5, Nuvio) even when the
  broadcaster's CDN sends no CORS headers or rejects non-browser clients;
- a setup / landing page with install buttons, live stats and a copyable manifest URL.

Famelack's data is used as-is: the addon does not host, transcode or record any video. Famelack
publishes no schedule data, so when EPG is enabled (the default) programme schedules come from
the third-party Open-EPG public guide files and are matched to channels by name. Channels that
cannot be matched, or whose country Open-EPG does not cover, stay listed without programmes.

> Unofficial project. Not affiliated with Famelack, Stremio or Nuvio. Streams belong to their
> respective broadcasters.

## Quick start

Requirements: **Node.js 20 or newer** (no `npm install` needed — there are no dependencies).

```bash
node server.js
# or
npm start
```

Open <http://localhost:7000/> for the setup page, or <http://localhost:7000/manifest.json> for the
manifest. The first start downloads the Famelack directory (about 7,000 channels) and takes a
couple of seconds; later starts reuse the disk cache in `.cache/famelack`. Open-EPG guides are
not downloaded at startup: `.cache/open-epg` fills up only for the countries people open.

To load variables from a file: `node --env-file=.env server.js` (Node 20.6+) after copying
`.env.example` to `.env`.

## Installing

### Stremio

- **Stremio Web:** open the setup page and click *Install in Stremio Web*, or paste
  `https://<your-host>/manifest.json` into the addon search on
  [web.stremio.com](https://web.stremio.com/#/addons).
- **Stremio Desktop 5 / mobile / TV:** click *Open in Stremio app* on the setup page (only shown
  when the page is served over HTTPS), or use *Add addon* → *Add addon* and paste the manifest URL.
- Channels show up under **Discover → TV** in the three catalogs — **Bulgarian TV** first, then
  **Live TV** and **Live TV by Country**. Genre filters use the category or country list; the
  *Bulgarian TV* and *Live TV* catalogs also have a search box.
- With EPG enabled the addon advertises `epgProvider: true` and a `date` extra on every catalog.
  Stremio Native EPG can then request a dated catalog for a given UTC day and shows each
  channel's programmes from its meta `videos` (on-now and the next 26 hours). Pressing play on a
  programme plays the live channel.
- When you press play, the source picker lists `HLS`, `HLS 2`, … first and `YouTube` sources after.
  YouTube sources rely on Stremio's built-in YouTube player (`ytId`) and may not work in every
  client or region.

### Nuvio

Nuvio only installs addons from an **HTTPS** manifest URL at the root of the host
(`https://<host>/manifest.json`). Plain HTTP (localhost / LAN) works in Stremio but not in Nuvio.

- **As an addon:** deploy behind HTTPS, open the setup page and click *Open in Nuvio*
  (`nuvio://<host>/manifest.json`), or add `https://<host>/manifest.json` as an addon manually.
  When EPG is enabled (default), the manifest advertises `epgProvider: true` and the `date` extra
  on every catalog, so Nuvio builds with the add-on guide loader can load schedules through it.
- **As a Live TV playlist (IPTV importer):** open **Live TV**, add a playlist from an **add-on**,
  pick **Famelack Live TV**, then choose a list:
  - **Bulgarian TV** — every Bulgarian channel in one flat list (no genre groups); first in the
    catalog order;
  - **Live TV** — groups by category (the 29 categories plus *Other*);
  - **Live TV by Country** — groups by country, covering every country in the directory.

  Prefer a single list rather than *All lists*. Nuvio's importer de-duplicates channels across
  catalogs in manifest order: **Bulgarian TV** is read first and claims all Bulgarian channels,
  **Live TV** then claims every non-Bulgarian channel, and **Live TV by Country** adds nothing in
  *All lists* mode. Choosing **Bulgarian TV** gives a single group with exactly the Bulgarian
  channels.

How the addon is tailored to Nuvio's importer (verified against its `IptvAddonClient.kt` source):

| Nuvio behaviour | What the addon does |
| --- | --- |
| Sends `limit` only when the catalog declares it; expects up to 2000 items per page | Declares an option-less `limit` extra (invisible in Stremio's filter UI) and serves up to 2000 items per page |
| Treats an item as live when `releaseInfo` is `live` (or a hint phrase appears) | Sets `releaseInfo: "LIVE"` on every catalog item |
| Drops streams whose text mentions donations / "support us" etc. | Stream text avoids those phrases |
| Skips catalogs whose name/id smells like events or VOD | Catalog ids/names are `famelack-bulgaria` ("Bulgarian TV"), `famelack-live` ("Live TV") and `famelack-countries` ("Live TV by Country") |
| Sends extras URL-encoded (`%20`, `%26`, `%2B`) | Extras are decoded exactly once; `+` stays a literal plus |

Nuvio's Live TV channels are built from catalog metadata and may show without channel icons; the
full addon view uses the generated posters.

## Programme guide (EPG)

EPG is **on by default** (`EPG=on`). Schedules come from the free country XMLTV guides published
on [Open-EPG](https://www.open-epg.com/app/guides.php), mapped to Famelack country codes in
`src/epg-guides.js` (106 guides: Bulgaria, the United States, the United Kingdom, Germany, …).
Nothing is downloaded at startup: a country's guide is fetched only when a guide or meta request
actually needs a channel from that country.

- **Guide requests.** A catalog request with a non-empty `date` extra
  (`/catalog/tv/famelack-bulgaria/date=2026-12-26.json`, or the same as `?date=...`) is answered
  with `{ metasDetailed, cacheMaxAge: 300 }` instead of `{ metas }`: full channel metas for that
  page whose `videos` are the programmes overlapping that UTC day (`00:00–24:00`). Dates are UTC
  `YYYY-MM-DD`; a malformed date falls back to today's UTC day. Without `date` — or with an
  empty/blank date — catalogs behave exactly as before and never touch EPG.
- **Channel meta.** `/meta/tv/famelack:<channel>.json` adds `videos` for the channel's on-now
  and upcoming programmes (`now − 2 h` to `now + 26 h`) and
  `behaviorHints: { isLive: true, hasScheduledVideos: true }`. Programme ids are
  `famelack:<channel>:epg:<start ISO>`; `meta` and `stream` resolve them back to the live
  channel, so pressing play on a programme plays the channel's stream.
- **Channel matching.** Guide channel names are matched to Famelack channel names tier by tier:
  exact, then ignoring quality markers (`HD`, `4K`, …), then also ignoring generic broadcast
  words (`TV`, `Channel`, …), and finally the same three tiers with the Bulgarian `ya` → `ia`
  transliteration folded (Cyrillic is transliterated, so `БНТ 1` matches `BNT 1`). Unused guide
  channels are preferred so two different channels do not share a schedule when an alternative
  exists; duplicate Famelack entries with the same name may share one guide channel. Extra
  qualifiers are significant: `Magic TV` does not match `Magic TV English` or `Magic TV Cyrillic`.
- **Caching and revalidation.** Guides are parsed as a stream and immediately reduced to the
  programmes of Famelack channels (the full XMLTV is never kept). The reduced guide is cached in
  memory and as gzip-compressed JSON in `.cache/open-epg/` (or `EPG_CACHE_DIR`). After
  `EPG_TTL_MS` (12 h) it is revalidated with `If-None-Match` / `If-Modified-Since`; a `304`
  keeps the cached copy. If a refresh fails the stale guide keeps being served, and a failed
  download is retried only after `EPG_RETRY_MS` (5 min).
- **On demand and bounded.** Only the countries that appear on the requested catalog page (or
  the one channel being viewed) are loaded. At most 3 downloads run at once, concurrent requests
  for the same guide share one download, and a request waits at most `EPG_WAIT_MS` (20 s) before
  answering with whatever is cached. The download keeps going in the background, so the next
  request finds the guide ready. A slow or failing guide never fails a catalog or meta request:
  rows are still returned, with empty `videos`.
- **Turning it off.** `EPG=off` removes `behaviorHints.epgProvider` and the `date` extra from the
  manifest, ignores `date` on catalog requests, returns plain channel metas without `videos`,
  and never requests anything from Open-EPG. Guide-shaped ids still resolve to their channel, so
  previously issued links keep playing.

Open-EPG builds its guides about twice a day and asks consumers to download each file at most
once a day (about 20 downloads per file per day). The 12-hour TTL plus conditional revalidation
stays well inside that, the disk cache survives restarts, and only countries people actually open
are fetched. Some guides are very large — the United States one is several hundred MB compressed
— and take a while to stream and parse the first time; that is what the wait budget is for. The
first guide request for a country can therefore come back without programmes and show them on
the next refresh. Open-EPG is a third-party service: guides exist only for the countries it
covers, and changes to its guide list or channel names on that side can drop programmes for
affected channels until `src/epg-guides.js` or the matcher is updated.

## Configuration

All settings are environment variables (see [`.env.example`](.env.example)).

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `7000` | HTTP port. |
| `HOST` | `0.0.0.0` | Interface to bind. |
| `PUBLIC_URL` | *(empty)* | Public base URL, e.g. `https://tv.example.com`. Used in manifest artwork links, poster/stream/relay URLs and install buttons. When empty it is derived from each request (`X-Forwarded-Proto` / `X-Forwarded-Host` / `Host`, with validation). `RENDER_EXTERNAL_URL`, `RAILWAY_PUBLIC_DOMAIN` and `FLY_APP_NAME` are detected automatically. |
| `FAMELACK_DATA_ROOT` | `https://data.famelack.com/tv/` | Base URL of the Famelack data files. |
| `CACHE_TTL_MS` | `1800000` (30 min) | How long the directory and category files stay fresh. |
| `METADATA_TTL_MS` | `43200000` (12 h) | How long country/language metadata stays fresh. |
| `FETCH_TIMEOUT_MS` | `20000` | Timeout for downloading Famelack JSON. |
| `CACHE_DIR` | `./.cache/famelack` | Disk cache folder for downloaded JSON. Empty value disables it. |
| `DISABLE_DISK_CACHE` | `0` | `1`/`true` disables the disk cache (both Famelack JSON and Open-EPG guides). |
| `EPG` | `on` | `on`/`off` (also `1/0`, `true/false`, `yes/no`). Enables the Open-EPG programme guide: manifest `epgProvider` hint and `date` extra, dated guide catalogs, meta `videos` and on-demand guide downloads. `off` removes all of it. |
| `EPG_BASE_URL` | `https://www.open-epg.com/` | Base URL for Open-EPG guide files (`{base}files/{file}.xml.gz`). |
| `EPG_CACHE_DIR` | `./.cache/open-epg` | Disk cache folder for reduced guides (gzip JSON). Defaults to the sibling `open-epg` folder of `CACHE_DIR`; an empty value or `DISABLE_DISK_CACHE=1` keeps guides in memory only. |
| `EPG_TTL_MS` | `43200000` (12 h) | How long a downloaded guide stays fresh before it is revalidated with `ETag`/`Last-Modified`. |
| `EPG_TIMEOUT_MS` | `120000` | Timeout for downloading one guide file (large country guides take a while). |
| `EPG_WAIT_MS` | `20000` | How long a catalog or meta request waits for guide downloads before answering with what is cached (`0`–`110000`). `0` answers immediately; downloads continue in the background. |
| `EPG_RETRY_MS` | `300000` (5 min) | Back-off before retrying a guide download that failed. |
| `RELAY` | `on` | `on`/`off` (also `1/0`, `true/false`, `yes/no`). Controls the HLS relay. |
| `RELAY_SECRET` | *(empty)* | Key used to sign relay links (HMAC-SHA256). **Set this in production.** Empty means a random secret per process: links break on restart and replicas can't verify each other's links. |
| `RELAY_USER_AGENT` | desktop Chrome UA | User-Agent sent to HLS origins (many reject Node-like clients). |
| `RELAY_TIMEOUT_MS` | `15000` | Upstream connect/header timeout and playlist read timeout for the relay. |
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, `debug` or `silent`. |

If the Famelack API is down and a cached copy exists (memory or disk), the addon keeps serving the
last good copy and retries the origin after a short pause. Without any cached copy, catalog, meta
and stream routes answer `503` with `{"error": "...", "code": "data_unavailable"}` and `/health`
reports `503 degraded`.

EPG failures are handled separately and never fail a request: a slow or failing Open-EPG
download leaves the affected rows with empty `videos`, a stale cached guide keeps being served,
and `/health` reports the guide counters under `epg` (`guidesLoaded`, `guidesLoading`,
`guidesFailed`, `programmes`, `lastUpdatedAt`).

## How the relay works

When the relay is enabled (default), the stream handler returns signed links such as
`https://<host>/relay/r/<signature>/<base64url(upstream-url)>/<name>.m3u8` instead of the
broadcaster's URL.

- Links are stateless and signed with HMAC-SHA256 using `sha256(RELAY_SECRET)`. Changing the
  secret (or restarting without `RELAY_SECRET`) invalidates all previously issued links.
- Playlists (master and media) are fetched, rewritten so every variant, segment, key, init-map and
  rendition URI goes back through the relay, and returned as `application/vnd.apple.mpegurl`
  (the exact MIME type Stremio requires) with `Cache-Control: no-store` and CORS `*`.
- Segments are streamed through unchanged. `Range` requests are forwarded and `206`, `Content-Range`,
  `Accept-Ranges` and the upstream `Content-Type` are preserved. `HEAD` on a relay link is answered
  locally with the right content type and never touches the origin.
- Relative and protocol-relative URIs are resolved against the final URL after redirects. Redirects
  are followed manually (max 5), and the target is re-checked on every hop. Non-HTTP(S) URIs
  (`skd://`, `data:` …) are left untouched.
- Credentials embedded in an upstream URL are sent as a Basic `Authorization` header and stripped
  from the request URL.
- Upstream 4xx/5xx statuses are passed back with a short `text/plain` body; playlists larger than
  4 MB and non-playlist responses are rejected with `502`; slow origins time out with `504`.
- **SSRF protection:** only `http:`/`https:` targets are accepted; internal hostnames
  (`localhost`, `*.local`, `*.internal`, single-label names, …) and private/reserved IPv4 and IPv6
  literals are blocked; hostnames are resolved and *every* resolved address must be public
  (DNS answers are cached for about 5 minutes). A redirect to a private address is rejected
  before it is fetched.

Things to know before enabling it in production:

- **Bandwidth:** every viewer's video segments flow through your server (roughly the stream's
  bitrate, e.g. 1–4 GB per hour for a 2–8 Mbps channel). The addon does not transcode, so CPU load
  is low, but hosting bandwidth is not. Use `RELAY=off` if you only use native players that can
  fetch upstream URLs directly.
- **Geo-blocking:** relayed requests come from the *server's* IP address, not the viewer's. That
  can make a channel playable or unplayable depending on where the server is hosted. The direct
  (non-relay) links use the viewer's IP.
- **Open proxy surface:** anyone who can reach the addon can call `/stream/...` and receive signed
  relay links, which is inherent to how Stremio addons work. Only public HLS origins can be reached
  through it; consider putting the addon behind a reverse proxy with rate limiting if it is public.
- **No link expiry:** relay links remain valid as long as the secret is unchanged and the addon is
  running.

## HTTP routes

| Route | Purpose |
| --- | --- |
| `GET /` or `/setup` | Setup / landing page with install buttons and live stats. |
| `GET /manifest.json` | Addon manifest (cached 300 s). |
| `GET /catalog/{type}/{id}.json` | Catalog page. `id` is `famelack-bulgaria`, `famelack-live` or `famelack-countries`. |
| `GET /catalog/{type}/{id}/{extras}.json` | Catalog with extras: `genre`, `search`, `skip`, `limit`, `date` joined with `&`, e.g. `/catalog/tv/famelack-live/genre=Top%20News&skip=0&limit=100.json` or `/catalog/tv/famelack-bulgaria/date=2026-12-26.json`. Query-string extras are accepted as a fallback. A non-empty `date` (EPG on) returns `{ metasDetailed, cacheMaxAge: 300 }` for that UTC day. |
| `GET /meta/{type}/{id}.json` | Channel metadata (`{ "meta": null }` for unknown channels). With EPG on it includes on-now/upcoming `videos` and live `behaviorHints`; programme ids resolve to their channel. |
| `GET /stream/{type}/{id}.json` | Playable sources (`{ "streams": [] }` for unknown channels). Programme ids resolve to their channel's stream. |
| `GET /poster/{id}.png` | Generated channel poster (ETag + `304` supported; `id` with or without `famelack:` prefix). |
| `GET /artwork/{logo,background,favicon}.png`, `/favicon.ico` | Branding artwork. |
| `GET /relay/r/...` | Signed HLS relay (playlists, segments, keys). |
| `GET /health` | JSON status: channel/HLS counts, relay mode, EPG guide counters, version. |

Details:

- Channel ids are `famelack:<nanoid>`; programme (guide video) ids are
  `famelack:<nanoid>:epg:<start ISO>`. `type` must be `tv`; other types yield empty results (or
  `404 catalog_not_found` for catalogs).
- Catalog responses are cached `public, max-age=300`; meta is `300` (`60` for a miss) and stream
  is `30`. All responses (including errors and `HEAD`/`OPTIONS`) carry CORS headers
  (`Access-Control-Allow-Origin: *`). `OPTIONS` preflights answer `204` and echo Chrome's
  Private Network Access header. Errors from these routes are JSON
  `{ "error": "...", "code": "..." }` (relay errors are plain text, as described above).
- Guide catalog rows are full channel metas (category labels as `genres`, `videos` with
  `startTime`/`endTime` and optional `overview`, `genres`, `thumbnail`, plus
  `behaviorHints: { isLive: true, hasScheduledVideos: true }` and no `defaultVideoId`), even when
  a channel has no programmes. Pages are sliced before EPG is touched, so only the guides for
  countries present on that page are downloaded. Dates are UTC (`YYYY-MM-DD`, day window
  `00:00–24:00` with overlap); a malformed non-empty date falls back to today's UTC day, while a
  missing or blank date returns the normal `{ metas }` catalog without touching EPG.
- Unknown `genre` values return `{ "metas": [] }` (also in guide mode) without downloading
  guides. Country catalog previews keep the country name as `genres`; channel metas and guide
  rows use Famelack category labels (unknown categories become `Other`).
- `limit` defaults to 100 and is capped at 2000; `skip` is applied after filtering/search.
- `genre` accepts category labels or ids (`Top News`, `top-news`, `topnews`, `News`, `news`, …)
  and country names, ISO alpha-2 codes or common aliases (`United Kingdom`, `UK`, `GB`,
  `Türkiye`, `Turkey`, `TR`, `USA`, …). Unknown genres return `{ "metas": [] }`. The catalog
  handler resolves any country from Famelack's metadata, not only the 30 advertised options.
- Search is accent- and case-insensitive, every token must match, and exact/prefix matches rank
  first. If a query containing `+` has no literal matches, it is retried with `+` as a space for
  clients that use form encoding.
- Input tags in the setup page are HTML-escaped; the page is served with a strict
  `Content-Security-Policy` and no external resources.

## Deploying

The addon is a single stateless Node process. Pick whatever you like:

### Docker

```bash
docker build -t famelack-tv-addon .
docker run -d --name famelack-tv -p 7000:7000 \
  -e RELAY_SECRET="$(openssl rand -hex 32)" \
  -v famelack-cache:/app/.cache \
  famelack-tv-addon
```

Put it behind an HTTPS reverse proxy (Caddy, nginx, Traefik, a tunnel, …) and either set
`PUBLIC_URL=https://your.domain` or make sure the proxy forwards `Host` and `X-Forwarded-Proto`.
HTTPS is required for the Nuvio deep link and for Stremio Web to reach the addon without mixed-content
blocking when served from `https://web.stremio.com`.

The `/app/.cache` volume keeps both the Famelack JSON cache (`.cache/famelack`) and the reduced
Open-EPG guides (`.cache/open-epg`) between restarts. The host needs outbound HTTPS access to
`data.famelack.com` and, unless `EPG=off`, `www.open-epg.com`.

Minimal nginx snippet:

```nginx
location / {
    proxy_pass http://127.0.0.1:7000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off;          # keeps HLS segments streaming smoothly
    proxy_read_timeout 60s;
}
```

### Render

[`render.yaml`](render.yaml) is a Render Blueprint: create a new Blueprint from the repository.
It sets `RELAY_SECRET` to a generated value, uses `/health` as the health check and relies on
`RENDER_EXTERNAL_URL` for the public URL. Render's free plan sleeps after inactivity and has an
ephemeral filesystem, so the Famelack directory and any loaded Open-EPG guides are fetched again
on wake-up.

### Railway

Create a project from the repository (Railway detects Node via `package.json` and runs
`npm start`). Set `RELAY_SECRET` to a long random value. `RAILWAY_PUBLIC_DOMAIN` is picked up
automatically for the public URL. If you scale to more than one replica, give every replica the
same `RELAY_SECRET`.

### Fly.io

`fly launch` detects Node; `FLY_APP_NAME` is used automatically for the public URL set
`RELAY_SECRET` with `fly secrets set RELAY_SECRET=...`. One `shared-cpu-1x` machine with 256 MB RAM
is enough.

### Running locally for Stremio only

```bash
npm start
# then open http://localhost:7000/ and click "Install in Stremio Web"
```

## Testing

```bash
npm test          # unit + HTTP integration tests (node:test, no network, no dependencies)
npm run smoke     # end-to-end check that starts the addon and hits the real Famelack data
SMOKE_URL=https://your-addon.example.com npm run smoke   # same checks against a deployment
```

- `npm test` runs 128 tests covering text normalisation/search, the Famelack cache (TTL, retries,
  stale fallback, disk cache), catalog/meta/stream/poster logic, relay signing, playlist rewriting,
  redirect handling, SSRF blocking, `HEAD`/`Range`/segment streaming, HTTP routing, CORS, caching
  headers, error codes and the setup page — plus the EPG stack: the Open-EPG guide table and
  config defaults, UTC day parsing, streaming XMLTV parsing and channel matching (Cyrillic
  transliteration, tier order, ambiguous names), on-demand guide loading, ETag/Last-Modified
  revalidation, stale-on-error fallback, retry back-off, download coalescing and concurrency,
  the wait budget, the gzip disk cache, and the EPG behaviour of the manifest, catalogs, meta and
  stream routes (all with synthetic fixtures, no network). It takes about five seconds.
- `npm run smoke` starts the addon on a random local port, checks every route, verifies the
  manifest and the first **Bulgarian TV** page, and requests a dated Bulgarian guide catalog
  (when EPG is on): rows must be guide-shaped, and when Open-EPG has programmes for Bulgaria the
  check also follows a programme id through `meta` and `stream` to confirm it plays the channel.
  The guide step is reported as `skip` when EPG is disabled on the server or Open-EPG has no
  guide ready yet (for example while a first download is still running in the background). The
  smoke script also tries a real HLS chain (master → variant → segment) through the relay; that
  step is reported as `skip` if no upstream among the first few channels answers (broadcasters go
  offline) or if the relay is disabled. `SMOKE_RELAY_PROBES` controls how many channels are tried
  (default 4). Guide downloads are cached in `.cache/open-epg` for 12 hours, so repeated local
  smoke runs revalidate cheaply.

## Limitations

- **EPG coverage depends on Open-EPG.** Programmes exist only for the 106 countries Open-EPG
  publishes a guide for, and only for channels the name matcher can bind. Unmatched channels and
  channels without programmes for the requested day are still listed, just without a schedule.
  Open-EPG is a third-party service: if it is unreachable, cached guides keep being served and
  otherwise channels come back without programmes; catalogs and streams keep working.
- **The first guide load can be slow or come back empty.** Guides download on demand. A guide
  request waits at most `EPG_WAIT_MS` (20 s) and then answers with whatever is cached while the
  download continues in the background; a very large guide (the United States one is several
  hundred MB compressed) can take minutes to download and parse the first time.
- **No catch-up or recording.** Programmes point at the live channel stream; past programmes are
  not playable on demand and nothing is recorded.
- **Channel availability is up to broadcasters.** Some channels are offline, change URLs or are
  geo-restricted at any time. Channels that Famelack flags as geo-blocked carry a note in the
  stream description; the flag is advisory.
- **YouTube-only channels depend on the client.** About 600 channels are YouTube live embeds with
  no HLS source. They are returned as Stremio `ytId` streams and need a client with a working
  YouTube player (Stremio Desktop typically does; other clients may not).
- **Browser players need the relay.** Without `RELAY=on`, browser-based players can only play
  origins that send CORS headers on every playlist and segment.
- **Nuvio needs HTTPS** at `/manifest.json` at the root of the host for its install link; sub-path
  hosting works when the manifest URL is pasted manually.
- **Famelack dependency.** If Famelack changes its data layout or goes offline for longer than the
  cache lifetime, catalogs become empty (cached data continues to be served while available).
- **Counts change.** At the time of writing the directory had 7,338 channels (6,736 with HLS /
  8,132 HLS sources, 602 YouTube-only), 175 countries and 29 categories; the numbers on the setup
  page and `/health` are live.

## Project structure

```
server.js              entry point (loads config, starts server, graceful shutdown)
src/
  app.js               HTTP routing, CORS/cache headers, base URL handling
  addon.js             manifest, catalog, meta, stream and poster protocol logic
  epg.js               EPG service: on-demand Open-EPG guides, cache, programme videos
  epg-guides.js        Open-EPG country guide table (106 guides, frozen)
  xmltv.js             streaming XMLTV parser and channel-name matcher
  famelack.js          JSON cache, directory index, category files, label maps
  relay.js             signed HLS relay: playlist rewriting, SSRF checks, streaming
  setup.js             setup / landing page HTML
  artwork.js           generated posters and brand artwork
  png.js, font.js      dependency-free PNG encoder and pixel font
  text.js              search normalisation, transliteration, scoring
  categories.js        Famelack category labels used in the manifest
  countries.js         30 country options used in the manifest
  config.js            environment variable parsing
  http.js, errors.js   small HTTP / error helpers
scripts/smoke.js       end-to-end smoke test against real data
test/                  node:test suites
test-support/          shared synthetic Famelack and EPG fixtures for the tests
Dockerfile, render.yaml, .env.example
```

## License

[MIT](LICENSE)
