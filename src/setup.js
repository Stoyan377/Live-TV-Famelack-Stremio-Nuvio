/**
 * Landing / setup page served at "/". Self-contained HTML with inline CSS and
 * a tiny copy-to-clipboard script; everything that comes from the request
 * (the base URL) is HTML-escaped before it is embedded.
 */

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderSetupPage({ baseUrl, manifestUrl, stats = {}, relayEnabled = true, version = '1.0.0', epgEnabled = false, epg = null }) {
  const number = new Intl.NumberFormat('en-US');
  let parsedManifest;
  try {
    parsedManifest = new URL(manifestUrl);
  } catch {
    parsedManifest = null;
  }
  const isHttps = Boolean(parsedManifest && parsedManifest.protocol === 'https:');
  const manifestHref = escapeHtml(manifestUrl);
  const stremioWebUrl = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`;
  const stremioAppUrl = isHttps ? `stremio://${manifestUrl.replace(/^https?:\/\//, '')}` : '';
  const isRootManifest = Boolean(parsedManifest && parsedManifest.pathname === '/manifest.json');
  const nuvioUrl = isHttps && isRootManifest && parsedManifest ? `nuvio://${parsedManifest.host}/manifest.json` : '';

  const channels = number.format(stats.channels ?? 0);
  const hlsChannels = number.format(stats.hlsChannels ?? 0);
  const hlsStreams = number.format(stats.hlsStreams ?? 0);
  const countries = number.format(stats.countries ?? 0);
  const youtubeOnly = number.format(stats.youtubeOnlyChannels ?? 0);
  const categories = number.format(stats.categories ?? 29);

  const epgLoaded = Number(epg?.guidesLoaded) || 0;
  const epgProgrammes = number.format(epg?.programmes ?? 0);
  const epgLoading = Number(epg?.guidesLoading) || 0;
  const epgBadge = epgEnabled
    ? '<span class="chip chip-good"><span class="dot"></span>EPG on</span>'
    : '<span class="chip chip-plain">EPG off</span>';
  const epgStatValue = epgEnabled ? epgProgrammes : 'Off';
  const epgStatLabel = epgEnabled
    ? `EPG programmes from ${number.format(epgLoaded)} cached Open-EPG guide${epgLoaded === 1 ? '' : 's'}${epgLoading > 0 ? ` (${number.format(epgLoading)} loading)` : ''}`
    : 'EPG programme guide (disabled)';
  const epgNote = epgEnabled
    ? '<li><strong>Programme guide.</strong> Schedules come from free <a href="https://www.open-epg.com/app/guides.php" target="_blank" rel="noopener noreferrer">Open-EPG</a> country guides. A guide downloads on demand the first time a channel from that country needs it, is cached for 12 hours, and channels without a guide stay listed without programmes. No catch-up or recording.</li>'
    : '<li><strong>Programme guide off.</strong> EPG is disabled on this server (<code>EPG=off</code>); the catalogs and streams work without schedules.</li>';
  const epgHero = epgEnabled ? ' Programme schedules come from free Open-EPG guides where available.' : '';

  const relayBadge = relayEnabled
    ? '<span class="chip chip-good"><span class="dot"></span>Browser relay on</span>'
    : '<span class="chip chip-warn"><span class="dot"></span>Browser relay off</span>';

  const relayNote = relayEnabled
    ? 'HLS links are proxied through this addon with CORS headers, so they can play in Stremio Web, Stremio Desktop 5 and other browser-based players. Video segments count against this server\'s bandwidth.'
    : 'RELAY is disabled: players receive the original upstream HLS links. This works in native players, but browser players (Stremio Web / Desktop 5) will only play origins that send CORS headers on every playlist and segment.';

  const stremioAppButton = stremioAppUrl
    ? `<a class="btn" href="${escapeHtml(stremioAppUrl)}">Open in Stremio app</a>`
    : '';

  const nuvioButton = nuvioUrl
    ? `<a class="btn primary" href="${escapeHtml(nuvioUrl)}">Open in Nuvio</a>`
    : '';

  const nuvioHttpsNote = isHttps
    ? (nuvioUrl
      ? 'The button opens Nuvio and installs the manifest over HTTPS. You can also paste the manifest URL manually.'
      : 'Nuvio needs an HTTPS manifest URL at the root of the host. The deep-link button is unavailable for a manifest hosted under a sub-path; paste the manifest URL manually instead.')
    : 'Nuvio requires an <strong>HTTPS</strong> manifest URL, so it cannot install an addon served from plain HTTP (localhost / LAN). Deploy the addon behind HTTPS (or a tunnel), then open this page on that address.';

  const copyButton = (label, value) => `<button class="btn copy" type="button" data-copy="${escapeHtml(value)}" data-label="${escapeHtml(label)}">${escapeHtml(label)}</button>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Famelack Live TV · Unofficial Stremio &amp; Nuvio addon</title>
<meta name="description" content="Unofficial Stremio and Nuvio addon for watching live TV channels from the public Famelack directory, with a dedicated Bulgarian TV section and a free Open-EPG programme guide.">
<link rel="icon" type="image/png" href="/artwork/favicon.png">
<meta property="og:title" content="Famelack Live TV">
<meta property="og:description" content="Unofficial live TV addon for Stremio and Nuvio, powered by the public Famelack TV directory, with Bulgarian TV and Open-EPG schedules.">
<meta property="og:image" content="${escapeHtml(baseUrl)}/artwork/background.png">
<meta property="og:type" content="website">
<style>
:root {
  --bg: #0a0c1c;
  --bg-2: #140f33;
  --card: rgba(255, 255, 255, 0.055);
  --card-strong: rgba(255, 255, 255, 0.09);
  --line: rgba(255, 255, 255, 0.12);
  --text: #f4f5fb;
  --muted: #a9aec9;
  --accent: #8b6cff;
  --accent-2: #38bdf8;
  --good: #4ade80;
  --warn: #fbbf24;
  --radius: 18px;
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  min-height: 100vh;
  color: var(--text);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.55;
  background-color: var(--bg);
  background-image:
    radial-gradient(900px 620px at 90% 0%, rgba(139, 108, 255, 0.34), transparent 62%),
    radial-gradient(760px 560px at -5% 22%, rgba(56, 189, 248, 0.16), transparent 60%),
    linear-gradient(165deg, var(--bg) 0%, var(--bg-2) 48%, #0c0f27 100%);
  background-repeat: no-repeat;
  background-size: 100% 100%;
}
a { color: #c9bcff; }
.wrap { width: min(1080px, 100% - 40px); margin: 0 auto; padding: 28px 0 56px; }
.topbar { display: flex; align-items: center; gap: 12px; margin-bottom: 26px; }
.topbar img { width: 40px; height: 40px; border-radius: 11px; }
.topbar .name { font-weight: 700; letter-spacing: 0.2px; }
.topbar .ver { margin-left: auto; color: var(--muted); font-size: 13px; }
.hero { display: grid; grid-template-columns: 132px 1fr; gap: 28px; align-items: center; margin-bottom: 26px; }
.hero .logo { width: 132px; height: 132px; border-radius: 30px; box-shadow: 0 22px 50px rgba(0, 0, 0, 0.45); }
.hero h1 { margin: 0 0 8px; font-size: clamp(30px, 5vw, 48px); line-height: 1.08; letter-spacing: -0.02em; }
.hero p { margin: 0; color: var(--muted); font-size: 17px; max-width: 62ch; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
.chip {
  display: inline-flex; align-items: center; gap: 7px;
  padding: 6px 12px; border-radius: 999px; font-size: 13px; font-weight: 600;
  background: var(--card); border: 1px solid var(--line); color: var(--text); white-space: nowrap;
}
.chip .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
.chip-good { color: var(--good); border-color: rgba(74, 222, 128, 0.35); background: rgba(74, 222, 128, 0.08); }
.chip-warn { color: var(--warn); border-color: rgba(251, 191, 36, 0.35); background: rgba(251, 191, 36, 0.08); }
.chip-plain { color: var(--muted); }
.grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.card {
  background: var(--card); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 22px; backdrop-filter: blur(6px);
}
.card h2 { margin: 0 0 4px; font-size: 21px; letter-spacing: -0.01em; }
.card .sub { color: var(--muted); margin: 0 0 16px; font-size: 14px; }
.card h3 { margin: 20px 0 8px; font-size: 14px; text-transform: uppercase; letter-spacing: 0.09em; color: var(--muted); }
.actions { display: flex; flex-wrap: wrap; gap: 10px; margin: 14px 0 12px; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 42px; padding: 9px 16px; border-radius: 12px; border: 1px solid var(--line);
  background: var(--card-strong); color: var(--text); font: inherit; font-weight: 650; font-size: 14.5px;
  text-decoration: none; cursor: pointer; transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease;
}
.btn:hover { transform: translateY(-1px); border-color: rgba(255, 255, 255, 0.3); background: rgba(255, 255, 255, 0.13); }
.btn:focus-visible { outline: 2px solid var(--accent-2); outline-offset: 2px; }
.btn.primary {
  border-color: transparent; color: #fff;
  background: linear-gradient(135deg, #7c5cff 0%, #5b8cff 55%, #38bdf8 100%);
  box-shadow: 0 10px 26px rgba(91, 108, 255, 0.35);
}
.btn.primary:hover { background: linear-gradient(135deg, #8a6dff 0%, #6a98ff 55%, #4cc6fb 100%); }
.btn.copy.done { border-color: rgba(74, 222, 128, 0.5); color: var(--good); }
code.url {
  display: block; width: 100%; padding: 10px 12px; border-radius: 10px;
  background: rgba(0, 0, 0, 0.32); border: 1px solid var(--line);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 12.5px; color: #d7dcff; overflow-wrap: anywhere; user-select: all;
}
ol.steps, ul.plain { margin: 0; padding-left: 20px; color: var(--muted); font-size: 14.5px; }
ol.steps li, ul.plain li { margin: 5px 0; }
ol.steps strong, ul.plain strong { color: var(--text); font-weight: 650; }
.note {
  margin-top: 12px; padding: 11px 13px; border-radius: 12px; font-size: 13.5px; color: var(--muted);
  background: rgba(56, 189, 248, 0.07); border: 1px solid rgba(56, 189, 248, 0.22);
}
.note.warn { background: rgba(251, 191, 36, 0.07); border-color: rgba(251, 191, 36, 0.25); }
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-top: 18px; }
.stat { padding: 14px 16px; border-radius: 14px; background: var(--card); border: 1px solid var(--line); }
.stat b { display: block; font-size: 22px; letter-spacing: -0.01em; }
.stat span { color: var(--muted); font-size: 12.5px; }
.wide { grid-column: 1 / -1; }
.two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 26px; }
footer { margin-top: 28px; color: var(--muted); font-size: 13px; text-align: center; }
footer a { color: #c9bcff; }
@media (max-width: 820px) {
  .grid, .two-col { grid-template-columns: 1fr; }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .hero { grid-template-columns: 84px 1fr; gap: 18px; }
  .hero .logo { width: 84px; height: 84px; border-radius: 20px; }
}
</style>
</head>
<body>
<div class="wrap">
  <div class="topbar">
    <img src="/artwork/logo.png" alt="">
    <span class="name">Famelack Live TV</span>
    <span class="ver">v${escapeHtml(version)} · unofficial addon</span>
  </div>

  <section class="hero">
    <img class="logo" src="/artwork/logo.png" alt="Famelack Live TV logo" width="132" height="132">
    <div>
      <h1>Live TV for Stremio &amp; Nuvio</h1>
      <p>Browse free live TV channels from the public <a href="https://famelack.com/tv" target="_blank" rel="noopener noreferrer">Famelack</a> directory, organised by category and country, with a dedicated <strong>Bulgarian TV</strong> section up front. Play HLS streams directly in your player, with an optional built-in relay that makes browser playback work even when the origin sends no CORS headers.${escapeHtml(epgHero)}</p>
      <div class="chips">
        <span class="chip">${channels} channels</span>
        <span class="chip">${countries} countries</span>
        <span class="chip">${categories} categories</span>
        <span class="chip">${hlsChannels} with HLS</span>
        <span class="chip">${youtubeOnly} YouTube-only</span>
        ${relayBadge}
        ${epgBadge}
      </div>
    </div>
  </section>

  <div class="grid">
    <section class="card" aria-labelledby="stremio-title">
      <h2 id="stremio-title">Stremio</h2>
      <p class="sub">Stremio Web, Stremio Desktop 5, mobile and TV.</p>
      <div class="actions">
        <a class="btn primary" href="${escapeHtml(stremioWebUrl)}" target="_blank" rel="noopener noreferrer">Install in Stremio Web</a>
        ${stremioAppButton}
        ${copyButton('Copy manifest URL', manifestUrl)}
      </div>
      <code class="url">${manifestHref}</code>
      <h3>Manual install</h3>
      <ol class="steps">
        <li>Open <strong>Addons</strong> in Stremio.</li>
        <li>Click <strong>Add addon</strong> and paste the manifest URL above.</li>
        <li>Confirm with <strong>Install</strong>. The catalogs appear under <strong>Discover → TV</strong>.</li>
      </ol>
    </section>

    <section class="card" aria-labelledby="nuvio-title">
      <h2 id="nuvio-title">Nuvio</h2>
      <p class="sub">Nuvio addons, catalog browsing and the Live TV playlist importer.</p>
      <div class="actions">
        ${nuvioButton}
        ${copyButton('Copy manifest URL', manifestUrl)}
      </div>
      <code class="url">${manifestHref}</code>
      <div class="note${isHttps ? '' : ' warn'}">${nuvioHttpsNote}</div>
      <h3>Live TV groups</h3>
      <ol class="steps">
        <li>Open <strong>Live TV</strong> and add a playlist from an <strong>add-on</strong>.</li>
        <li>Pick <strong>Famelack Live TV</strong>. Pick <strong>Bulgarian TV</strong> on its own for a single Bulgarian playlist; choose <strong>All lists</strong> for groups by category, with Bulgarian channels collected under <strong>Bulgarian TV</strong> first; or pick <strong>Live TV</strong> / <strong>Live TV by Country</strong> on their own.</li>
        ${epgEnabled ? '<li>When your Nuvio build supports add-on guides, the <strong>Guide</strong> tab loads schedules automatically through the catalogs\' <code>date</code> extra (Open-EPG country guides).</li>' : ''}
      </ol>
    </section>

    <section class="card wide" aria-labelledby="use-title">
      <h2 id="use-title">Using the addon</h2>
      <div class="two-col">
        <div>
          <h3>Catalogs</h3>
          <ul class="plain">
            <li><strong>Bulgarian TV</strong> — every Bulgarian channel in the directory in one list, first in the catalog order${epgEnabled ? ', with its programme guide' : ''}.</li>
            <li><strong>Live TV</strong> — all ${channels} channels, filterable by ${categories} categories and searchable by name.</li>
            <li><strong>Live TV by Country</strong> — filter by the 30 countries with the most channels; the unfiltered list covers every country.</li>
          </ul>
          <h3>Streams</h3>
          <ul class="plain">
            <li><strong>HLS</strong> — each HLS source Famelack lists for the channel${relayEnabled ? ', delivered through the relay.' : ' (direct upstream link).'}</li>
            <li><strong>YouTube</strong> — channels or backup sources that only exist as a YouTube live embed. These play in clients with a working YouTube player.</li>
          </ul>
        </div>
        <div>
          <h3>Good to know</h3>
          <ul class="plain">
            ${epgNote}
            <li><strong>Upstream decides.</strong> Some channels are offline, geo-blocked or change URLs at any time. Geo-blocked channels are flagged in the stream description.</li>
            <li><strong>Relay bandwidth.</strong> ${relayNote}</li>
          </ul>
        </div>
      </div>
      <div class="stats" aria-label="Addon statistics">
        <div class="stat"><b>${channels}</b><span>channels indexed</span></div>
        <div class="stat"><b>${hlsStreams}</b><span>HLS sources on ${hlsChannels} channels</span></div>
        <div class="stat"><b>${countries}</b><span>countries in the directory</span></div>
        <div class="stat"><b>${epgStatValue}</b><span>${epgStatLabel}</span></div>
      </div>
    </section>
  </div>

  <footer>
    Data source: <a href="https://famelack.com/tv" target="_blank" rel="noopener noreferrer">famelack.com/tv</a>${epgEnabled ? ' · EPG data: <a href="https://www.open-epg.com/app/guides.php" target="_blank" rel="noopener noreferrer">Open-EPG</a>' : ''} · Manifest: <a href="/manifest.json">/manifest.json</a> · <a href="/health">status</a><br>
    Unofficial project. Not affiliated with Famelack, Stremio or Nuvio. Streams belong to their respective broadcasters.
  </footer>
</div>
<script>
(function () {
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        if (document.execCommand('copy')) resolve(); else reject(new Error('copy failed'));
      } catch (error) {
        reject(error);
      } finally {
        document.body.removeChild(area);
      }
    });
  }
  document.querySelectorAll('button[data-copy]').forEach(function (button) {
    var label = button.getAttribute('data-label') || button.textContent;
    var timer = null;
    button.addEventListener('click', function () {
      copyText(button.getAttribute('data-copy') || '').then(function () {
        button.textContent = 'Copied!';
        button.classList.add('done');
      }).catch(function () {
        button.textContent = 'Press Ctrl+C to copy';
      }).finally(function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          button.textContent = label;
          button.classList.remove('done');
        }, 1800);
      });
    });
  });
})();
</script>
</body>
</html>
`;
}
