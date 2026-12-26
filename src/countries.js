/**
 * The country filters advertised in the manifest.
 *
 * Stremio and Nuvio show these as a genre filter, and Nuvio's Live TV importer
 * turns every option into a group, so the list stays at the 30 countries with
 * the most channels (about 78% of the directory). The catalog handler itself
 * resolves any country name from Famelack's metadata, not only these.
 *
 * Order matches channel counts in the Famelack directory (most first).
 */
export const COUNTRY_OPTIONS = Object.freeze([
  { code: 'US', label: 'United States' },
  { code: 'IN', label: 'India' },
  { code: 'RU', label: 'Russia' },
  { code: 'UK', label: 'United Kingdom' },
  { code: 'IT', label: 'Italy' },
  { code: 'ES', label: 'Spain' },
  { code: 'DO', label: 'Dominican Republic' },
  { code: 'TR', label: 'Türkiye' },
  { code: 'CL', label: 'Chile' },
  { code: 'FR', label: 'France' },
  { code: 'BR', label: 'Brazil' },
  { code: 'CA', label: 'Canada' },
  { code: 'DE', label: 'Germany' },
  { code: 'AR', label: 'Argentina' },
  { code: 'MX', label: 'Mexico' },
  { code: 'PE', label: 'Peru' },
  { code: 'NL', label: 'Netherlands' },
  { code: 'RO', label: 'Romania' },
  { code: 'ID', label: 'Indonesia' },
  { code: 'CO', label: 'Colombia' },
  { code: 'CN', label: 'China' },
  { code: 'IL', label: 'Israel' },
  { code: 'KR', label: 'South Korea' },
  { code: 'PL', label: 'Poland' },
  { code: 'VN', label: 'Vietnam' },
  { code: 'BO', label: 'Bolivia' },
  { code: 'IR', label: 'Iran' },
  { code: 'GR', label: 'Greece' },
  { code: 'EC', label: 'Ecuador' },
  { code: 'PK', label: 'Pakistan' }
]);

export const COUNTRY_LABELS = Object.freeze(COUNTRY_OPTIONS.map((country) => country.label));
