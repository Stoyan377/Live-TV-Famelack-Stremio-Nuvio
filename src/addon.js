/**
 * Stremio / Nuvio protocol logic: manifest, catalog, meta, stream and poster
 * responses. HTTP routing lives in app.js; this file only knows about the
 * protocol objects and the Famelack directory.
 */
import { CATEGORY_DEFINITIONS } from './categories.js';
import { COUNTRY_OPTIONS } from './countries.js';
import { AddonError } from './errors.js';
import { parseGuideDate, utcDayStart } from './epg.js';
import { normalizeSearch, looseKey, searchScore } from './text.js';

export const ADDON_ID = 'unofficial.famelack.livetv';
export const CATALOG_BULGARIA = 'famelack-bulgaria';
export const CATALOG_LIVE = 'famelack-live';
export const CATALOG_COUNTRIES = 'famelack-countries';
export const ID_PREFIX = 'famelack:';
export const DEFAULT_PAGE_SIZE = 100;
export const MAX_PAGE_SIZE = 2000;
export const OTHER_GENRE = 'Other';
export const BULGARIA_COUNTRY = 'BG';

const CATEGORY_LABELS = CATEGORY_DEFINITIONS.map((category) => category.label);
const COUNTRY_LABELS = COUNTRY_OPTIONS.map((country) => country.label);

const CATALOGS = Object.freeze({
  [CATALOG_BULGARIA]: Object.freeze({
    id: CATALOG_BULGARIA,
    name: 'Bulgarian TV',
    kind: 'bulgaria',
    pageSize: DEFAULT_PAGE_SIZE
  }),
  [CATALOG_LIVE]: Object.freeze({
    id: CATALOG_LIVE,
    name: 'Live TV',
    kind: 'category',
    pageSize: DEFAULT_PAGE_SIZE
  }),
  [CATALOG_COUNTRIES]: Object.freeze({
    id: CATALOG_COUNTRIES,
    name: 'Live TV by Country',
    kind: 'country',
    pageSize: DEFAULT_PAGE_SIZE
  })
});

/** Map normalized spellings of every category label and id to the Famelack category id. */
const CATEGORY_LOOKUP = new Map();
for (const category of CATEGORY_DEFINITIONS) {
  CATEGORY_LOOKUP.set(normalizeSearch(category.label), category.id);
  CATEGORY_LOOKUP.set(looseKey(category.label), category.id);
  CATEGORY_LOOKUP.set(normalizeSearch(category.id), category.id);
  CATEGORY_LOOKUP.set(looseKey(category.id), category.id);
}

const COUNTRY_ALIASES = Object.freeze({
  gb: 'UK',
  usa: 'US',
  'united states of america': 'US',
  turkey: 'TR',
  'russian federation': 'RU',
  'south korea': 'KR',
  'republic of korea': 'KR',
  iran: 'IR',
  'islamic republic of iran': 'IR',
  vietnam: 'VN',
  'viet nam': 'VN',
  bolivia: 'BO',
  'bolivia plurinational state of': 'BO',
  venezuela: 'VE',
  'taiwan': 'TW'
});

export function resolveCategoryId(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return CATEGORY_LOOKUP.get(normalizeSearch(raw)) ?? CATEGORY_LOOKUP.get(looseKey(raw)) ?? null;
}

// One lookup map per country metadata map (a new snapshot gets a fresh map).
const COUNTRY_LOOKUPS = new WeakMap();

function countryLookupFor(countryNames) {
  const existing = COUNTRY_LOOKUPS.get(countryNames);
  if (existing) return existing;
  const lookup = new Map();
  const put = (key, code) => {
    if (key && !lookup.has(key)) lookup.set(key, code);
  };
  for (const [code, name] of countryNames.entries()) {
    put(normalizeSearch(code), code);
    put(looseKey(code), code);
    put(normalizeSearch(name), code);
    put(looseKey(name), code);
  }
  for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) {
    if (countryNames.size > 0 && !countryNames.has(code)) continue;
    put(normalizeSearch(alias), code);
    put(looseKey(alias), code);
  }
  COUNTRY_LOOKUPS.set(countryNames, lookup);
  return lookup;
}

/** Resolve a country label, ISO alpha-2 code or common alias to a Famelack country code. */
export function resolveCountryCode(value, countryNames) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const lookup = countryLookupFor(countryNames);
  return lookup.get(normalizeSearch(raw)) ?? lookup.get(looseKey(raw)) ?? null;
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareChannels(a, b) {
  return compareStrings(a.searchName, b.searchName) || compareStrings(a.name, b.name) || compareStrings(a.id, b.id);
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown host';
  }
}

function languageSummary(channel, limit = 4) {
  if (channel.languages.length === 0) return '';
  const shown = channel.languages.slice(0, limit).join(', ');
  return channel.languages.length > limit ? `${shown} +${channel.languages.length - limit} more` : shown;
}

function previewDescription(channel) {
  const language = languageSummary(channel, 3);
  return language ? `${channel.countryName} · ${language}` : channel.countryName;
}

function metaDescription(channel) {
  const lines = [];
  lines.push(languageSummary(channel) ? `${channel.countryName} · ${languageSummary(channel)}` : channel.countryName);
  const sources = [];
  if (channel.streams.length > 0) {
    sources.push(`${channel.streams.length} HLS ${channel.streams.length === 1 ? 'stream' : 'streams'}`);
  }
  if (channel.youtubeIds.length > 0) {
    sources.push(`${channel.youtubeIds.length} YouTube ${channel.youtubeIds.length === 1 ? 'source' : 'sources'}`);
  }
  if (sources.length > 0) lines.push(sources.join(' + '));
  if (channel.geoBlocked) {
    lines.push('Possibly geo-restricted: this channel is geo-blocked in some regions and may not play outside its home country.');
  }
  lines.push('Live channel from the public Famelack TV directory. Unofficial addon; not affiliated with Famelack, Stremio or Nuvio.');
  return lines.join('\n');
}

function parseInteger(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const number = Number.parseInt(String(value), 10);
  return Number.isFinite(number) ? number : null;
}

export class Addon {
  constructor({ directory, artwork, relay = null, version = '1.0.0', logger = null, epg = null, now = () => Date.now() }) {
    if (!directory) throw new TypeError('Addon needs a directory');
    if (!artwork) throw new TypeError('Addon needs an artwork service');
    this.directory = directory;
    this.artwork = artwork;
    this.relay = relay;
    this.version = version;
    this.logger = logger;
    this.epg = epg;
    this.now = now;
  }

  /** Manifest with every URL made absolute against the request's base URL. */
  manifest(baseUrl) {
    const extra = (name, options) => (options ? { name, options: [...options] } : { name });
    const withDate = (list) => (this.epg ? [...list, extra('date')] : list);
    const supported = (names) => (this.epg ? [...names, 'date'] : [...names]);
    const description = this.epg
      ? 'Unofficial live TV addon for Stremio and Nuvio, powered by the public Famelack TV directory. Browse free live channels by category or country, including a dedicated Bulgarian TV section, and play their HLS or YouTube sources. Programme guide (EPG) schedules come from free Open-EPG country guides where available. Channel availability, quality and geo-restrictions depend on the upstream broadcaster.'
      : 'Unofficial live TV addon for Stremio and Nuvio, powered by the public Famelack TV directory. Browse free live channels by category or country, including a dedicated Bulgarian TV section, and play their HLS or YouTube sources. Channel availability, quality and geo-restrictions depend on the upstream broadcaster. No EPG / programme guide.';
    return {
      id: ADDON_ID,
      version: this.version,
      name: 'Famelack Live TV',
      description,
      logo: `${baseUrl}/artwork/logo.png`,
      background: `${baseUrl}/artwork/background.png`,
      favicon: `${baseUrl}/artwork/favicon.png`,
      types: ['tv'],
      resources: ['catalog', 'meta', 'stream'],
      idPrefixes: [ID_PREFIX],
      ...(this.epg ? { behaviorHints: { epgProvider: true } } : {}),
      catalogs: [
        {
          type: 'tv',
          id: CATALOG_BULGARIA,
          name: CATALOGS[CATALOG_BULGARIA].name,
          pageSize: CATALOGS[CATALOG_BULGARIA].pageSize,
          showInHome: true,
          extraSupported: supported(['search', 'skip', 'limit']),
          extraRequired: [],
          extra: withDate([extra('search'), extra('skip'), extra('limit')])
        },
        {
          type: 'tv',
          id: CATALOG_LIVE,
          name: CATALOGS[CATALOG_LIVE].name,
          pageSize: CATALOGS[CATALOG_LIVE].pageSize,
          showInHome: true,
          genres: [...CATEGORY_LABELS],
          extraSupported: supported(['genre', 'search', 'skip', 'limit']),
          extraRequired: [],
          extra: withDate([extra('genre', CATEGORY_LABELS), extra('search'), extra('skip'), extra('limit')])
        },
        {
          type: 'tv',
          id: CATALOG_COUNTRIES,
          name: CATALOGS[CATALOG_COUNTRIES].name,
          pageSize: CATALOGS[CATALOG_COUNTRIES].pageSize,
          showInHome: true,
          genres: [...COUNTRY_LABELS],
          extraSupported: supported(['genre', 'skip', 'limit']),
          extraRequired: [],
          extra: withDate([extra('genre', COUNTRY_LABELS), extra('skip'), extra('limit')])
        }
      ]
    };
  }

  async #snapshot() {
    try {
      return await this.directory.getSnapshot();
    } catch (error) {
      this.logger?.warn?.(`[addon] directory unavailable: ${error.message}`);
      throw new AddonError(503, 'data_unavailable', 'Channel directory is temporarily unavailable. Try again shortly.', { cause: error });
    }
  }

  #channel(snapshot, id) {
    const raw = String(id ?? '').trim();
    if (!raw) return null;
    let nanoId = raw.startsWith(ID_PREFIX) ? raw.slice(ID_PREFIX.length) : raw;
    // Programme (EPG video) ids are "<channel id>:epg:<start>"; a stream
    // request for a guide entry still resolves to the channel itself.
    const epgAt = nanoId.indexOf(':epg:');
    if (epgAt >= 0) nanoId = nanoId.slice(0, epgAt);
    return snapshot.byNano.get(nanoId) || null;
  }

  #genreList(channel, genreLabels) {
    const labels = genreLabels?.get(channel.nanoId);
    return labels && labels.length > 0 ? [...labels] : [OTHER_GENRE];
  }

  #preview(channel, catalog, baseUrl, genreLabels) {
    const genres = catalog.kind === 'country' ? [channel.countryName] : this.#genreList(channel, genreLabels);
    return {
      id: channel.id,
      type: 'tv',
      name: channel.name,
      poster: `${baseUrl}/poster/${channel.nanoId}.png`,
      posterShape: 'square',
      genres,
      releaseInfo: 'LIVE',
      description: previewDescription(channel)
    };
  }

  #metaObject(channel, { baseUrl, genreLabels, videos = null }) {
    const meta = {
      id: channel.id,
      type: 'tv',
      name: channel.name,
      poster: `${baseUrl}/poster/${channel.nanoId}.png`,
      posterShape: 'square',
      description: metaDescription(channel),
      genres: this.#genreList(channel, genreLabels),
      releaseInfo: 'LIVE',
      country: channel.countryName,
      language: channel.languages.join(', ') || undefined
    };
    if (videos !== null) {
      meta.behaviorHints = { isLive: true, hasScheduledVideos: true };
      meta.videos = videos;
    }
    return meta;
  }

  /**
   * Catalog handler. `extras` is a plain object of extra names to values
   * (genre, search, skip, limit, date) already URL-decoded by the HTTP layer.
   * A non-empty `date` turns the request into a Stremio Native EPG / Nuvio
   * guide request, answered with full channel metas in `metasDetailed`.
   */
  async catalog({ type = 'tv', id, extras = {}, baseUrl }) {
    const catalog = CATALOGS[id];
    if (!catalog || type !== 'tv') {
      throw new AddonError(404, 'catalog_not_found', `Unknown catalog: ${type}/${id}`);
    }

    const snapshot = await this.#snapshot();
    const genreValue = typeof extras.genre === 'string' ? extras.genre.trim() : '';
    const searchValue = typeof extras.search === 'string' ? extras.search.trim() : '';
    const rawDate = typeof extras.date === 'string' ? extras.date.trim() : '';
    const guideMode = Boolean(this.epg) && rawDate.length > 0;

    let members;
    if (catalog.kind === 'category') {
      if (genreValue) {
        const categoryId = resolveCategoryId(genreValue);
        if (!categoryId) return { metas: [] };
        try {
          members = await this.directory.getCategory(categoryId, snapshot);
        } catch (error) {
          this.logger?.warn?.(`[addon] category "${categoryId}" unavailable: ${error.message}`);
          throw new AddonError(503, 'data_unavailable', 'Category data is temporarily unavailable. Try again shortly.', { cause: error });
        }
      } else {
        members = snapshot.channels;
      }
    } else if (catalog.kind === 'bulgaria') {
      // The dedicated Bulgarian section: every channel the directory lists
      // for Bulgaria (country code BG), independent of the category files.
      members = snapshot.byCountry.get(BULGARIA_COUNTRY) || [];
    } else {
      countryLookupFor(snapshot.countryNames);
      if (genreValue) {
        const code = resolveCountryCode(genreValue, snapshot.countryNames);
        if (!code) return { metas: [] };
        members = snapshot.byCountry.get(code) || [];
      } else {
        members = snapshot.channels;
      }
    }

    let ordered = members;
    const runSearch = (text) => {
      const query = normalizeSearch(text);
      const tokens = query.split(' ').filter(Boolean);
      const scored = [];
      for (const channel of members) {
        const name = channel.searchName;
        let matches = true;
        for (const token of tokens) {
          if (!name.includes(token)) {
            matches = false;
            break;
          }
        }
        if (!matches) continue;
        scored.push({ channel, score: searchScore(name, query) });
      }
      scored.sort((a, b) => b.score - a.score || compareChannels(a.channel, b.channel));
      return scored.map((entry) => entry.channel);
    };
    if (searchValue) {
      ordered = runSearch(searchValue);
      // Some clients use form encoding, where "+" means a space. Fall back to
      // that reading only when the literal query (e.g. "Canal+") has no hits.
      if (ordered.length === 0 && searchValue.includes('+')) {
        ordered = runSearch(searchValue.replace(/\+/g, ' '));
      }
    }

    const skipRaw = parseInteger(extras.skip);
    const skip = skipRaw !== null && skipRaw > 0 ? Math.min(skipRaw, 1_000_000) : 0;
    const limitRaw = parseInteger(extras.limit);
    const limit = limitRaw !== null && limitRaw > 0 ? Math.min(limitRaw, MAX_PAGE_SIZE) : catalog.pageSize;

    const page = ordered.slice(skip, skip + limit);
    // Country previews show the country name as their genre; channel metas and
    // guide rows show category labels, so load those for guide mode too.
    const genreLabels = catalog.kind === 'country' && !guideMode ? null : await this.directory.getGenreLabels(snapshot);

    if (guideMode) {
      // Malformed dates fall back to today's UTC day instead of failing.
      const dayStart = parseGuideDate(rawDate) ?? utcDayStart(this.now());
      const countries = new Set();
      for (const channel of page) {
        if (channel.country) countries.add(channel.country);
      }
      // Wait a bounded time for the guides of the countries on this page;
      // slow downloads keep running in the background for the next request.
      await this.epg.ensureCountries(countries, snapshot);
      const metasDetailed = page.map((channel) => this.#metaObject(channel, {
        baseUrl,
        genreLabels,
        videos: this.epg.videosForDay(channel, dayStart)
      }));
      return { metasDetailed, cacheMaxAge: 300 };
    }

    const metas = page.map((channel) => this.#preview(channel, catalog, baseUrl, genreLabels));
    return { metas };
  }

  /** Meta handler. Unknown channels yield `{ meta: null }` rather than an error. */
  async meta({ type = 'tv', id, baseUrl }) {
    if (type !== 'tv') return { meta: null };
    const snapshot = await this.#snapshot();
    const channel = this.#channel(snapshot, id);
    if (!channel) return { meta: null };
    const genreLabels = await this.directory.getGenreLabels(snapshot);
    if (!this.epg) {
      return { meta: this.#metaObject(channel, { baseUrl, genreLabels }) };
    }
    // Stremio Native EPG reads the channel's schedule from meta.videos.
    await this.epg.ensureCountries([channel.country], snapshot);
    const videos = this.epg.videosNear(channel, this.now());
    return { meta: this.#metaObject(channel, { baseUrl, genreLabels, videos }) };
  }

  /** Stream handler. Returns HLS sources (relayed or direct) and YouTube embeds. */
  async stream({ type = 'tv', id, baseUrl }) {
    if (type !== 'tv') return { streams: [] };
    const snapshot = await this.#snapshot();
    const channel = this.#channel(snapshot, id);
    if (!channel) return { streams: [] };

    const streams = [];
    const seen = new Set();

    channel.streams.forEach((upstream, index) => {
      let url = upstream;
      let relayed = false;
      if (this.relay) {
        try {
          url = `${baseUrl}${this.relay.relayPath(upstream, 'playlist')}`;
          relayed = true;
        } catch (error) {
          this.logger?.warn?.(`[addon] could not build relay URL for ${channel.id}: ${error.message}`);
          url = upstream;
        }
      }
      if (seen.has(url)) return;
      seen.add(url);
      const host = hostOf(upstream);
      const notes = [`Live HLS stream from ${host}.`];
      if (relayed) notes.push('Played through the add-on relay so browser players get CORS headers.');
      if (channel.geoBlocked) notes.push('May be geo-restricted outside its home country.');
      streams.push({
        name: index === 0 ? 'HLS' : `HLS ${index + 1}`,
        title: `HLS · ${host}`,
        description: notes.join(' '),
        url
      });
    });

    channel.youtubeIds.forEach((ytId, index) => {
      streams.push({
        name: index === 0 ? 'YouTube' : `YouTube ${index + 1}`,
        title: 'YouTube live source',
        description: `YouTube video ${ytId}. Plays in Stremio's built-in YouTube player where embeds are allowed; not every YouTube source is available in every client or region.`,
        ytId
      });
    });

    return { streams };
  }

  /** Generated poster for a channel (nanoid or full addon id). Null when unknown. */
  async poster(id) {
    const raw = String(id ?? '').trim();
    const nanoId = raw.startsWith(ID_PREFIX) ? raw.slice(ID_PREFIX.length) : raw;
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(nanoId)) return null;
    let snapshot;
    try {
      snapshot = await this.directory.getSnapshot();
    } catch {
      return null;
    }
    const channel = snapshot.byNano.get(nanoId);
    if (!channel) return null;
    return this.artwork.getPoster(channel, { countryName: channel.countryName });
  }
}
