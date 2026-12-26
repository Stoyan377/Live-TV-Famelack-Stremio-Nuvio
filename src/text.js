/**
 * Text helpers shared by the catalog, search, and artwork code.
 */

const SPECIAL_LATIN = new Map([
  ['ß', 'ss'],
  ['æ', 'ae'],
  ['œ', 'oe'],
  ['ø', 'o'],
  ['ł', 'l'],
  ['đ', 'd'],
  ['ð', 'd'],
  ['þ', 'th'],
  ['ı', 'i']
]);

// Cyrillic -> Latin, good enough for channel names on generated cards.
const CYRILLIC = new Map(Object.entries({
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'ye', ґ: 'g', ў: 'u', ј: 'j', љ: 'lj',
  њ: 'nj', ћ: 'c', џ: 'dz', ђ: 'dj',
  // Non-Slavic Cyrillic letters used in Central Asian languages.
  ә: 'a', ғ: 'g', қ: 'q', ң: 'n', ө: 'o', ұ: 'u', ү: 'u', һ: 'h'
}));

const GREEK = new Map(Object.entries({
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k',
  λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't',
  υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o'
}));

/** Trim, collapse whitespace, and drop control characters. */
export function cleanName(value, maxLength = 160) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Case- and accent-insensitive text used for matching. "Cinéma" and
 * "cinema" become the same string, which makes search friendlier.
 */
export function normalizeSearch(value) {
  let text = String(value ?? '').toLowerCase();
  for (const [from, to] of SPECIAL_LATIN) {
    text = text.split(from).join(to);
  }
  return text
    .normalize('NFKD')
    .replace(/\p{Diacritic}+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Coarse key that also ignores spaces and punctuation: "Top News" -> "topnews". */
export function looseKey(value) {
  return normalizeSearch(value).replace(/[^a-z0-9]+/g, '');
}

/** Replace Cyrillic and Greek letters with Latin look-alikes, keeping everything else. */
export function transliterate(value) {
  let out = '';
  for (const char of String(value ?? '')) {
    const lower = char.toLowerCase();
    let mapped = CYRILLIC.get(lower) ?? GREEK.get(lower);
    if (mapped === undefined && /\p{Script=Greek}/u.test(lower)) {
      // Accented Greek (ά, έ, ϊ, ...) shares the base letter's sound.
      mapped = GREEK.get(lower.normalize('NFKD').replace(/\p{Diacritic}+/gu, ''));
    }
    if (mapped === undefined) {
      out += char;
    } else if (char !== lower && mapped.length === 1) {
      out += mapped.toUpperCase();
    } else if (char !== lower) {
      out += mapped.charAt(0).toUpperCase() + mapped.slice(1);
    } else {
      out += mapped;
    }
  }
  return out;
}

/**
 * Best-effort Latin uppercase text for the pixel font used on generated
 * channel cards. Non-Latin scripts that are not transliterated produce an
 * empty string, so callers should provide a fallback.
 */
export function toAsciiText(value) {
  let text = transliterate(value);
  for (const [from, to] of SPECIAL_LATIN) {
    text = text.split(from).join(to);
  }
  text = text
    .normalize('NFKD')
    .replace(/\p{Diacritic}+/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9+&\-.'!?: ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

/**
 * Score a channel name against a normalized search query.
 * Returns -1 when any query token is missing; higher is a better match.
 */
export function searchScore(name, query) {
  if (!query) return 0;
  const tokens = query.split(' ').filter(Boolean);
  if (tokens.length === 0) return 0;

  let score = 0;
  for (const token of tokens) {
    const index = name.indexOf(token);
    if (index < 0) return -1;
    if (index === 0) score += 4;
    else if (/[\s\-_:|/.()]/.test(name[index - 1])) score += 3;
    else score += 1;
  }

  if (name === query) score += 20;
  else if (name.startsWith(query)) score += 12;
  else if (name.includes(query)) score += 4;

  // Prefer tighter matches: "news" in "Sky News" beats "news" in "Newsroom International".
  score -= Math.min(3, Math.floor(name.length / 40));
  return score;
}
