/**
 * Open-EPG public country guides (https://www.open-epg.com/app/guides.php).
 *
 * Each entry maps a Famelack country code to one free XMLTV guide file:
 *   {EPG_BASE_URL}files/{file}.xml.gz
 * Generated from the guide list published on the Open-EPG guides page.
 * The guides are built about twice a day; download each at most once a day.
 */
export const EPG_SOURCE_URL = 'https://www.open-epg.com/app/guides.php';
export const EPG_FILES_BASE = 'https://www.open-epg.com/files/';
export const EPG_GUIDES = Object.freeze([
  Object.freeze({ code: "AL", slug: "albania", file: "albania", name: "Albania" }),
  Object.freeze({ code: "AR", slug: "argentina", file: "argentina", name: "Argentina" }),
  Object.freeze({ code: "AU", slug: "australia", file: "australia", name: "Australia" }),
  Object.freeze({ code: "AT", slug: "austria", file: "austria", name: "Austria" }),
  Object.freeze({ code: "BB", slug: "barbados", file: "barbados", name: "Barbados" }),
  Object.freeze({ code: "BE", slug: "belgium", file: "belgium", name: "Belgium" }),
  Object.freeze({ code: "BO", slug: "bolivia", file: "bolivia", name: "Bolivia" }),
  Object.freeze({ code: "BA", slug: "bosnia", file: "bosnia", name: "Bosnia" }),
  Object.freeze({ code: "BR", slug: "brazil", file: "brazil", name: "Brazil" }),
  Object.freeze({ code: "BG", slug: "bulgaria", file: "bulgaria", name: "Bulgaria" }),
  Object.freeze({ code: "CA", slug: "canada", file: "canada", name: "Canada" }),
  Object.freeze({ code: "CL", slug: "chile", file: "chile", name: "Chile" }),
  Object.freeze({ code: "CN", slug: "china", file: "china", name: "China" }),
  Object.freeze({ code: "CO", slug: "colombia", file: "colombia", name: "Colombia" }),
  Object.freeze({ code: "CR", slug: "costa rica", file: "costarica", name: "Costa Rica" }),
  Object.freeze({ code: "HR", slug: "croatia", file: "croatia", name: "Croatia" }),
  Object.freeze({ code: "CY", slug: "cyprus", file: "cyprus", name: "Cyprus" }),
  Object.freeze({ code: "CZ", slug: "czech", file: "czech", name: "Czech" }),
  Object.freeze({ code: "DK", slug: "denmark", file: "denmark", name: "Denmark" }),
  Object.freeze({ code: "DO", slug: "dominican", file: "dominican", name: "Dominican" }),
  Object.freeze({ code: "EC", slug: "ecuador", file: "ecuador", name: "Ecuador" }),
  Object.freeze({ code: "EG", slug: "egypt", file: "egypt", name: "Egypt" }),
  Object.freeze({ code: "SV", slug: "el salvador", file: "elsalvador", name: "El Salvador" }),
  Object.freeze({ code: "EE", slug: "estonia", file: "estonia", name: "Estonia" }),
  Object.freeze({ code: "FI", slug: "finland", file: "finland", name: "Finland" }),
  Object.freeze({ code: "FR", slug: "france", file: "france", name: "France" }),
  Object.freeze({ code: "GE", slug: "georgia", file: "georgia", name: "Georgia" }),
  Object.freeze({ code: "DE", slug: "germany", file: "germany", name: "Germany" }),
  Object.freeze({ code: "GH", slug: "ghana", file: "ghana", name: "Ghana" }),
  Object.freeze({ code: "GR", slug: "greece", file: "greece", name: "Greece" }),
  Object.freeze({ code: "GT", slug: "guatemala", file: "guatemala", name: "Guatemala" }),
  Object.freeze({ code: "HN", slug: "honduras", file: "honduras", name: "Honduras" }),
  Object.freeze({ code: "HK", slug: "hong kong", file: "hongkong", name: "Hong Kong" }),
  Object.freeze({ code: "HU", slug: "hungary", file: "hungary", name: "Hungary" }),
  Object.freeze({ code: "IS", slug: "iceland", file: "iceland", name: "Iceland" }),
  Object.freeze({ code: "IN", slug: "india", file: "india", name: "India" }),
  Object.freeze({ code: "ID", slug: "indonesia", file: "indonesia", name: "Indonesia" }),
  Object.freeze({ code: "IE", slug: "ireland", file: "ireland", name: "Ireland" }),
  Object.freeze({ code: "IL", slug: "israel", file: "israel", name: "Israel" }),
  Object.freeze({ code: "IT", slug: "italy", file: "italy", name: "Italy" }),
  Object.freeze({ code: "CI", slug: "ivory coast", file: "ivorycoast", name: "Ivory Coast" }),
  Object.freeze({ code: "JM", slug: "jamaica", file: "jamaica", name: "Jamaica" }),
  Object.freeze({ code: "JP", slug: "japan", file: "japan", name: "Japan" }),
  Object.freeze({ code: "KE", slug: "kenya", file: "kenya", name: "Kenya" }),
  Object.freeze({ code: "KR", slug: "korea", file: "korea", name: "Korea" }),
  Object.freeze({ code: "LV", slug: "latvia", file: "latvia", name: "Latvia" }),
  Object.freeze({ code: "LT", slug: "lithuania", file: "lithuania", name: "Lithuania" }),
  Object.freeze({ code: "LU", slug: "luxembourg", file: "luxembourg", name: "Luxembourg" }),
  Object.freeze({ code: "MO", slug: "macau", file: "macau", name: "Macau" }),
  Object.freeze({ code: "MK", slug: "macedonia", file: "macedonia", name: "Macedonia" }),
  Object.freeze({ code: "MG", slug: "madagascar", file: "madagascar", name: "Madagascar" }),
  Object.freeze({ code: "MW", slug: "malawi", file: "malawi", name: "Malawi" }),
  Object.freeze({ code: "MY", slug: "malaysia", file: "malaysia", name: "Malaysia" }),
  Object.freeze({ code: "MT", slug: "malta", file: "malta", name: "Malta" }),
  Object.freeze({ code: "MU", slug: "mauritius", file: "mauritius", name: "Mauritius" }),
  Object.freeze({ code: "MX", slug: "mexico", file: "mexico", name: "Mexico" }),
  Object.freeze({ code: "MD", slug: "moldova", file: "moldova", name: "Moldova" }),
  Object.freeze({ code: "MN", slug: "mongolia", file: "mongolia", name: "Mongolia" }),
  Object.freeze({ code: "ME", slug: "montenegro", file: "montenegro", name: "Montenegro" }),
  Object.freeze({ code: "MA", slug: "morocco", file: "morocco", name: "Morocco" }),
  Object.freeze({ code: "MZ", slug: "mozambique", file: "mozambique", name: "Mozambique" }),
  Object.freeze({ code: "NA", slug: "namibia", file: "namibia", name: "Namibia" }),
  Object.freeze({ code: "NL", slug: "netherlands", file: "netherlands", name: "Netherlands" }),
  Object.freeze({ code: "NC", slug: "new caledonia", file: "newcaledonia", name: "New Caledonia" }),
  Object.freeze({ code: "NZ", slug: "new zealand", file: "newzealand", name: "New Zealand" }),
  Object.freeze({ code: "NG", slug: "nigeria", file: "nigeria", name: "Nigeria" }),
  Object.freeze({ code: "NO", slug: "norway", file: "norway", name: "Norway" }),
  Object.freeze({ code: "PK", slug: "pakistan", file: "pakistan", name: "Pakistan" }),
  Object.freeze({ code: "PS", slug: "palestine", file: "palestine", name: "Palestine" }),
  Object.freeze({ code: "PA", slug: "panama", file: "panama", name: "Panama" }),
  Object.freeze({ code: "PY", slug: "paraguay", file: "paraguay", name: "Paraguay" }),
  Object.freeze({ code: "PE", slug: "peru", file: "peru", name: "Peru" }),
  Object.freeze({ code: "PH", slug: "philippines", file: "philippines", name: "Philippines" }),
  Object.freeze({ code: "PL", slug: "poland", file: "poland", name: "Poland" }),
  Object.freeze({ code: "PT", slug: "portugal", file: "portugal", name: "Portugal" }),
  Object.freeze({ code: "PR", slug: "puerto rico", file: "puertorico", name: "Puerto Rico" }),
  Object.freeze({ code: "QA", slug: "qatar", file: "qatar", name: "Qatar" }),
  Object.freeze({ code: "RE", slug: "reunion", file: "reunion", name: "Reunion" }),
  Object.freeze({ code: "RO", slug: "romania", file: "romania", name: "Romania" }),
  Object.freeze({ code: "RU", slug: "russia", file: "russia", name: "Russia" }),
  Object.freeze({ code: "SA", slug: "saudi arabia", file: "saudiarabia", name: "Saudi Arabia" }),
  Object.freeze({ code: "SN", slug: "senegal", file: "senegal", name: "Senegal" }),
  Object.freeze({ code: "RS", slug: "serbia", file: "serbia", name: "Serbia" }),
  Object.freeze({ code: "SG", slug: "singapore", file: "singapore", name: "Singapore" }),
  Object.freeze({ code: "SK", slug: "slovakia", file: "slovakia", name: "Slovakia" }),
  Object.freeze({ code: "SI", slug: "slovenia", file: "slovenia", name: "Slovenia" }),
  Object.freeze({ code: "ZA", slug: "south africa", file: "southafrica", name: "South Africa" }),
  Object.freeze({ code: "ES", slug: "spain", file: "spain", name: "Spain" }),
  Object.freeze({ code: "SE", slug: "sweden", file: "sweden", name: "Sweden" }),
  Object.freeze({ code: "CH", slug: "switzerland", file: "switzerland", name: "Switzerland" }),
  Object.freeze({ code: "TW", slug: "taiwan", file: "taiwan", name: "Taiwan" }),
  Object.freeze({ code: "TZ", slug: "tanzania", file: "tanzania", name: "Tanzania" }),
  Object.freeze({ code: "TH", slug: "thailand", file: "thailand", name: "Thailand" }),
  Object.freeze({ code: "TT", slug: "trinidad", file: "trinidad", name: "Trinidad" }),
  Object.freeze({ code: "TR", slug: "turkey", file: "turkey", name: "Turkey" }),
  Object.freeze({ code: "AE", slug: "uae", file: "uae", name: "UAE" }),
  Object.freeze({ code: "UG", slug: "uganda", file: "uganda", name: "Uganda" }),
  Object.freeze({ code: "UA", slug: "ukraine", file: "ukraine", name: "Ukraine" }),
  Object.freeze({ code: "UK", slug: "united kingdom", file: "unitedkingdom", name: "United Kingdom" }),
  Object.freeze({ code: "US", slug: "united states", file: "unitedstates", name: "United States" }),
  Object.freeze({ code: "UY", slug: "uruguay", file: "uruguay", name: "Uruguay" }),
  Object.freeze({ code: "UZ", slug: "uzbekistan", file: "uzbekistan", name: "Uzbekistan" }),
  Object.freeze({ code: "VE", slug: "venezuela", file: "venezuela", name: "Venezuela" }),
  Object.freeze({ code: "VN", slug: "vietnam", file: "vietnam", name: "Vietnam" }),
  Object.freeze({ code: "ZM", slug: "zambia", file: "zambia", name: "Zambia" }),
  Object.freeze({ code: "ZW", slug: "zimbabwe", file: "zimbabwe", name: "Zimbabwe" }),
]);

const GUIDES_BY_CODE = new Map(EPG_GUIDES.map((guide) => [guide.code, guide]));
const GUIDES_BY_FILE = new Map(EPG_GUIDES.map((guide) => [guide.file, guide]));

/** Guide for a Famelack country code (e.g. "BG"), or null when Open-EPG has none. */
export function epgGuideForCode(code) {
  const key = String(code ?? '').trim().toUpperCase();
  return (key && GUIDES_BY_CODE.get(key)) || null;
}

/** Guide for an Open-EPG file slug such as "bulgaria". */
export function epgGuideForFile(file) {
  return GUIDES_BY_FILE.get(String(file ?? '').trim()) || null;
}
