/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Markets: the countries keyword data covers, each with its main search
// language, and the languages Google search takes. DataForSEO names a
// country by a location_code (2840 is the United States). Countries marked
// adsOnly aren't in DataForSEO Labs, so their keyword data comes from the
// Google Ads endpoints and has no difficulty or intent. Cities and regions
// come from the free SERP locations list (searchPlaces). Table from
// OpenSEO (MIT), src/shared/keyword-locations.ts.
import { cacheGet, cachePut } from './db.js'
import { get } from './dfs.js'

export const DEFAULT_LOCATION_CODE = 2840

/** [code, name, ISO country, main language, adsOnly] */
const COUNTRIES = [
  [2004, "Afghanistan", 'AF', 'fa', 1],
  [2008, "Albania", 'AL', 'sq'],
  [2012, "Algeria", 'DZ', 'fr'],
  [2016, "American Samoa", 'AS', 'en', 1],
  [2020, "Andorra", 'AD', 'ca', 1],
  [2024, "Angola", 'AO', 'pt'],
  [2028, "Antigua and Barbuda", 'AG', 'en', 1],
  [2032, "Argentina", 'AR', 'es'],
  [2051, "Armenia", 'AM', 'hy'],
  [2036, "Australia", 'AU', 'en'],
  [2040, "Austria", 'AT', 'de'],
  [2031, "Azerbaijan", 'AZ', 'az'],
  [2044, "Bahamas", 'BS', 'en', 1],
  [2048, "Bahrain", 'BH', 'ar'],
  [2050, "Bangladesh", 'BD', 'bn'],
  [2052, "Barbados", 'BB', 'en', 1],
  [2056, "Belgium", 'BE', 'nl'],
  [2084, "Belize", 'BZ', 'en', 1],
  [2204, "Benin", 'BJ', 'fr', 1],
  [2064, "Bhutan", 'BT', 'en', 1],
  [2068, "Bolivia", 'BO', 'es'],
  [2070, "Bosnia and Herzegovina", 'BA', 'bs'],
  [2072, "Botswana", 'BW', 'en', 1],
  [2076, "Brazil", 'BR', 'pt'],
  [2096, "Brunei", 'BN', 'ms', 1],
  [2100, "Bulgaria", 'BG', 'bg'],
  [2854, "Burkina Faso", 'BF', 'fr'],
  [2108, "Burundi", 'BI', 'fr', 1],
  [2132, "Cabo Verde", 'CV', 'pt', 1],
  [2116, "Cambodia", 'KH', 'en'],
  [2120, "Cameroon", 'CM', 'fr'],
  [2124, "Canada", 'CA', 'en'],
  [2535, "Caribbean Netherlands", 'BQ', 'nl', 1],
  [2140, "Central African Republic", 'CF', 'fr', 1],
  [2148, "Chad", 'TD', 'fr', 1],
  [2152, "Chile", 'CL', 'es'],
  [2162, "Christmas Island", 'CX', 'en', 1],
  [2166, "Cocos (Keeling) Islands", 'CC', 'en', 1],
  [2170, "Colombia", 'CO', 'es'],
  [2174, "Comoros", 'KM', 'fr', 1],
  [2184, "Cook Islands", 'CK', 'en', 1],
  [2188, "Costa Rica", 'CR', 'es'],
  [2384, "Cote d'Ivoire", 'CI', 'fr'],
  [2191, "Croatia", 'HR', 'hr'],
  [2531, "Curacao", 'CW', 'nl', 1],
  [2196, "Cyprus", 'CY', 'el'],
  [2203, "Czechia", 'CZ', 'cs'],
  [2180, "Democratic Republic of the Congo", 'CD', 'fr', 1],
  [2208, "Denmark", 'DK', 'da'],
  [2262, "Djibouti", 'DJ', 'fr', 1],
  [2212, "Dominica", 'DM', 'en', 1],
  [2214, "Dominican Republic", 'DO', 'es', 1],
  [2218, "Ecuador", 'EC', 'es'],
  [2818, "Egypt", 'EG', 'ar'],
  [2222, "El Salvador", 'SV', 'es'],
  [2226, "Equatorial Guinea", 'GQ', 'es', 1],
  [2232, "Eritrea", 'ER', 'en', 1],
  [2233, "Estonia", 'EE', 'et'],
  [2748, "Eswatini", 'SZ', 'en', 1],
  [2231, "Ethiopia", 'ET', 'en', 1],
  [2242, "Fiji", 'FJ', 'en', 1],
  [2246, "Finland", 'FI', 'fi'],
  [2250, "France", 'FR', 'fr'],
  [2258, "French Polynesia", 'PF', 'fr', 1],
  [2266, "Gabon", 'GA', 'fr', 1],
  [2270, "Gambia", 'GM', 'en', 1],
  [2268, "Georgia", 'GE', 'en', 1],
  [2276, "Germany", 'DE', 'de'],
  [2288, "Ghana", 'GH', 'en'],
  [2300, "Greece", 'GR', 'el'],
  [2308, "Grenada", 'GD', 'en', 1],
  [2316, "Guam", 'GU', 'en', 1],
  [2320, "Guatemala", 'GT', 'es'],
  [2831, "Guernsey", 'GG', 'en', 1],
  [2324, "Guinea", 'GN', 'fr', 1],
  [2624, "Guinea-Bissau", 'GW', 'pt', 1],
  [2328, "Guyana", 'GY', 'en', 1],
  [2332, "Haiti", 'HT', 'fr', 1],
  [2340, "Honduras", 'HN', 'es', 1],
  [2344, "Hong Kong", 'HK', 'zh-TW'],
  [2348, "Hungary", 'HU', 'hu'],
  [2352, "Iceland", 'IS', 'is', 1],
  [2356, "India", 'IN', 'en'],
  [2360, "Indonesia", 'ID', 'id'],
  [2368, "Iraq", 'IQ', 'ar', 1],
  [2372, "Ireland", 'IE', 'en'],
  [2833, "Isle of Man", 'IM', 'en', 1],
  [2376, "Israel", 'IL', 'he'],
  [2380, "Italy", 'IT', 'it'],
  [2388, "Jamaica", 'JM', 'en', 1],
  [2392, "Japan", 'JP', 'ja'],
  [2832, "Jersey", 'JE', 'en', 1],
  [2400, "Jordan", 'JO', 'ar'],
  [2398, "Kazakhstan", 'KZ', 'ru'],
  [2404, "Kenya", 'KE', 'en'],
  [2296, "Kiribati", 'KI', 'en', 1],
  [2414, "Kuwait", 'KW', 'ar', 1],
  [2417, "Kyrgyzstan", 'KG', 'ru', 1],
  [2418, "Laos", 'LA', 'en', 1],
  [2428, "Latvia", 'LV', 'lv'],
  [2422, "Lebanon", 'LB', 'ar', 1],
  [2426, "Lesotho", 'LS', 'en', 1],
  [2430, "Liberia", 'LR', 'en', 1],
  [2434, "Libya", 'LY', 'ar', 1],
  [2438, "Liechtenstein", 'LI', 'de', 1],
  [2440, "Lithuania", 'LT', 'lt'],
  [2442, "Luxembourg", 'LU', 'fr', 1],
  [2446, "Macao", 'MO', 'zh-TW', 1],
  [2450, "Madagascar", 'MG', 'fr', 1],
  [2454, "Malawi", 'MW', 'en', 1],
  [2458, "Malaysia", 'MY', 'en'],
  [2462, "Maldives", 'MV', 'en', 1],
  [2466, "Mali", 'ML', 'fr', 1],
  [2470, "Malta", 'MT', 'en'],
  [2584, "Marshall Islands", 'MH', 'en', 1],
  [2478, "Mauritania", 'MR', 'ar', 1],
  [2480, "Mauritius", 'MU', 'en', 1],
  [2484, "Mexico", 'MX', 'es'],
  [2583, "Micronesia", 'FM', 'en', 1],
  [2498, "Moldova", 'MD', 'ro'],
  [2492, "Monaco", 'MC', 'fr'],
  [2496, "Mongolia", 'MN', 'en', 1],
  [2499, "Montenegro", 'ME', 'sr', 1],
  [2504, "Morocco", 'MA', 'ar'],
  [2508, "Mozambique", 'MZ', 'pt', 1],
  [2104, "Myanmar (Burma)", 'MM', 'en'],
  [2516, "Namibia", 'NA', 'en', 1],
  [2520, "Nauru", 'NR', 'en', 1],
  [2524, "Nepal", 'NP', 'en', 1],
  [2528, "Netherlands", 'NL', 'nl'],
  [2540, "New Caledonia", 'NC', 'fr', 1],
  [2554, "New Zealand", 'NZ', 'en'],
  [2558, "Nicaragua", 'NI', 'es'],
  [2562, "Niger", 'NE', 'fr', 1],
  [2566, "Nigeria", 'NG', 'en'],
  [2570, "Niue", 'NU', 'en', 1],
  [2574, "Norfolk Island", 'NF', 'en', 1],
  [2807, "North Macedonia", 'MK', 'mk'],
  [2580, "Northern Mariana Islands", 'MP', 'en', 1],
  [2578, "Norway", 'NO', 'nb'],
  [2512, "Oman", 'OM', 'ar', 1],
  [2586, "Pakistan", 'PK', 'en'],
  [2585, "Palau", 'PW', 'en', 1],
  [2275, "Palestine", 'PS', 'ar', 1],
  [2591, "Panama", 'PA', 'es'],
  [2598, "Papua New Guinea", 'PG', 'en', 1],
  [2600, "Paraguay", 'PY', 'es'],
  [2604, "Peru", 'PE', 'es'],
  [2608, "Philippines", 'PH', 'en'],
  [2612, "Pitcairn Islands", 'PN', 'en', 1],
  [2616, "Poland", 'PL', 'pl'],
  [2620, "Portugal", 'PT', 'pt'],
  [2634, "Qatar", 'QA', 'ar', 1],
  [2178, "Republic of the Congo", 'CG', 'fr', 1],
  [2642, "Romania", 'RO', 'ro'],
  [2646, "Rwanda", 'RW', 'en', 1],
  [2654, "Saint Helena, Ascension and Tristan da Cunha", 'SH', 'en', 1],
  [2659, "Saint Kitts and Nevis", 'KN', 'en', 1],
  [2662, "Saint Lucia", 'LC', 'en', 1],
  [2663, "Saint Martin", 'MF', 'fr', 1],
  [2666, "Saint Pierre and Miquelon", 'PM', 'fr', 1],
  [2670, "Saint Vincent and the Grenadines", 'VC', 'en', 1],
  [2882, "Samoa", 'WS', 'en', 1],
  [2674, "San Marino", 'SM', 'it', 1],
  [2678, "Sao Tome and Principe", 'ST', 'pt', 1],
  [2682, "Saudi Arabia", 'SA', 'ar'],
  [2686, "Senegal", 'SN', 'fr'],
  [2688, "Serbia", 'RS', 'sr'],
  [2690, "Seychelles", 'SC', 'en', 1],
  [2694, "Sierra Leone", 'SL', 'en', 1],
  [2702, "Singapore", 'SG', 'en'],
  [2534, "Sint Maarten", 'SX', 'en', 1],
  [2703, "Slovakia", 'SK', 'sk'],
  [2705, "Slovenia", 'SI', 'sl'],
  [2090, "Solomon Islands", 'SB', 'en', 1],
  [2706, "Somalia", 'SO', 'en', 1],
  [2710, "South Africa", 'ZA', 'en'],
  [2410, "South Korea", 'KR', 'ko'],
  [2724, "Spain", 'ES', 'es'],
  [2144, "Sri Lanka", 'LK', 'en'],
  [2740, "Suriname", 'SR', 'nl', 1],
  [2752, "Sweden", 'SE', 'sv'],
  [2756, "Switzerland", 'CH', 'de'],
  [2158, "Taiwan", 'TW', 'zh-TW'],
  [2762, "Tajikistan", 'TJ', 'ru', 1],
  [2834, "Tanzania", 'TZ', 'en', 1],
  [2764, "Thailand", 'TH', 'th'],
  [2626, "Timor-Leste", 'TL', 'pt', 1],
  [2768, "Togo", 'TG', 'fr', 1],
  [2772, "Tokelau", 'TK', 'en', 1],
  [2776, "Tonga", 'TO', 'en', 1],
  [2780, "Trinidad and Tobago", 'TT', 'en', 1],
  [2788, "Tunisia", 'TN', 'ar'],
  [2792, "Turkiye", 'TR', 'tr'],
  [2795, "Turkmenistan", 'TM', 'ru', 1],
  [2798, "Tuvalu", 'TV', 'en', 1],
  [2800, "Uganda", 'UG', 'en', 1],
  [2804, "Ukraine", 'UA', 'uk'],
  [2784, "United Arab Emirates", 'AE', 'en'],
  [2826, "United Kingdom", 'UK', 'en'],
  [2840, "United States", 'US', 'en'],
  [2858, "Uruguay", 'UY', 'es'],
  [2860, "Uzbekistan", 'UZ', 'ru', 1],
  [2548, "Vanuatu", 'VU', 'en', 1],
  [2336, "Vatican City", 'VA', 'it', 1],
  [2862, "Venezuela", 'VE', 'es'],
  [2704, "Vietnam", 'VN', 'vi'],
  [2876, "Wallis and Futuna", 'WF', 'fr', 1],
  [2887, "Yemen", 'YE', 'ar', 1],
  [2894, "Zambia", 'ZM', 'en', 1],
  [2716, "Zimbabwe", 'ZW', 'en', 1],
]

/** [code, name] for Google search languages. */
const LANGUAGES = [
  ["af", "Afrikaans"],
  ["ak", "Akan"],
  ["sq", "Albanian"],
  ["am", "Amharic"],
  ["ar", "Arabic"],
  ["hy", "Armenian"],
  ["az", "Azerbaijani"],
  ["ban", "Balinese"],
  ["eu", "Basque"],
  ["be", "Belarusian"],
  ["bn", "Bengali"],
  ["bs", "Bosnian"],
  ["bg", "Bulgarian"],
  ["my", "Burmese"],
  ["ca", "Catalan"],
  ["ceb", "Cebuano"],
  ["ny", "Chichewa"],
  ["zh-CN", "Chinese (Simplified)"],
  ["zh-TW", "Chinese (Traditional)"],
  ["hr", "Croatian"],
  ["cs", "Czech"],
  ["da", "Danish"],
  ["nl", "Dutch"],
  ["en", "English"],
  ["et", "Estonian"],
  ["ee", "Ewe"],
  ["fo", "Faroese"],
  ["fa", "Farsi"],
  ["fil", "Filipino"],
  ["fi", "Finnish"],
  ["fr", "French"],
  ["fy", "Frisian"],
  ["gaa", "Ga"],
  ["gl", "Galician"],
  ["lg", "Ganda"],
  ["ka", "Georgian"],
  ["de", "German"],
  ["el", "Greek"],
  ["gu", "Gujarati"],
  ["ht", "Haitian"],
  ["ha", "Hausa"],
  ["he", "Hebrew"],
  ["hi", "Hindi"],
  ["hu", "Hungarian"],
  ["is", "Icelandic"],
  ["bem", "IciBemba"],
  ["ig", "Igbo"],
  ["id", "Indonesian"],
  ["ga", "Irish"],
  ["it", "Italian"],
  ["ja", "Japanese"],
  ["kn", "Kannada"],
  ["kk", "Kazakh"],
  ["km", "Khmer"],
  ["rw", "Kinyarwanda"],
  ["rn", "Kirundi"],
  ["kg", "Kongo"],
  ["ko", "Korean"],
  ["mfe", "Kreol morisien"],
  ["crs", "Kreol Seselwa"],
  ["kri", "Krio"],
  ["ckb", "Kurdish"],
  ["ky", "Kyrgyz"],
  ["lo", "Lao"],
  ["lv", "Latvian"],
  ["ln", "Lingala"],
  ["lt", "Lithuanian"],
  ["ach", "Luo"],
  ["mk", "Macedonian"],
  ["mg", "Malagasy"],
  ["ms", "Malay"],
  ["ml", "Malayalam"],
  ["mt", "Maltese"],
  ["mi", "Maori"],
  ["mr", "Marathi"],
  ["mn", "Mongolian"],
  ["ne", "Nepali"],
  ["nso", "Northern Sotho"],
  ["nb", "Norwegian (Bokmål)"],
  ["nyn", "Nyankole"],
  ["om", "Oromo"],
  ["ps", "Pashto"],
  ["pcm", "Pidgin"],
  ["pl", "Polish"],
  ["pt", "Portuguese"],
  ["pt-BR", "Portuguese (Brazil)"],
  ["pt-PT", "Portuguese (Portugal)"],
  ["pa", "Punjabi"],
  ["qu", "Quechua"],
  ["ro", "Romanian"],
  ["rm", "Romansh"],
  ["ru", "Russian"],
  ["sr", "Serbian"],
  ["sr-Latn", "Serbian (Latin)"],
  ["sr-ME", "Serbian (Montenegro)"],
  ["st", "Sesotho"],
  ["sn", "Shona"],
  ["loz", "Silozi"],
  ["sd", "Sindhi"],
  ["si", "Sinhalese"],
  ["sk", "Slovak"],
  ["sl", "Slovenian"],
  ["so", "Somali"],
  ["es", "Spanish"],
  ["es-419", "Spanish (Latin America)"],
  ["sw", "Swahili"],
  ["sv", "Swedish"],
  ["tl", "Tagalog"],
  ["tg", "Tajik"],
  ["ta", "Tamil"],
  ["te", "Telugu"],
  ["th", "Thai"],
  ["ti", "Tigrinya"],
  ["to", "Tonga (Tonga Islands)"],
  ["lua", "Tshiluba"],
  ["tn", "Tswana"],
  ["tum", "Tumbuka"],
  ["tr", "Turkish"],
  ["tk", "Turkmen"],
  ["uk", "Ukrainian"],
  ["ur", "Urdu"],
  ["uz", "Uzbek"],
  ["vi", "Vietnamese"],
  ["cy", "Welsh"],
  ["wo", "Wolof"],
  ["xh", "Xhosa"],
  ["yo", "Yoruba"],
  ["zu", "Zulu"],
]

const byCode = new Map(COUNTRIES.map(([code, label, iso, languageCode, adsOnly]) => [code, { code, label, iso, languageCode, adsOnly: adsOnly === 1 }]))

/** Every country, sorted by name: { code, label, iso, languageCode, adsOnly }. */
export function countries() {
  return [...byCode.values()]
}

/** One country by its location code, or null. */
export function country(code) {
  return byCode.get(Number(code)) ?? null
}

/** A country by its two-letter code (gb/uk, us, nl), or null. */
export function countryByIso(iso) {
  const want = String(iso ?? '').toUpperCase().replace(/^GB$/, 'UK')
  return [...byCode.values()].find((c) => c.iso === want) ?? null
}

/** Every search language: { code, label }. */
export function languages() {
  return LANGUAGES.map(([code, label]) => ({ code, label }))
}

export function languageLabel(code) {
  return LANGUAGES.find((l) => l[0] === code)?.[1] ?? code
}

/** Whether DataForSEO Labs covers a country (difficulty, intent, ideas). */
export function isLabs(code) {
  const c = country(code)
  return Boolean(c) && !c.adsOnly
}

/** The ISO code DataForSEO's per-country lists take: lowercase, gb for the UK. */
export function isoFor(code) {
  const iso = country(code)?.iso ?? 'US'
  return (iso === 'UK' ? 'GB' : iso).toLowerCase()
}

/** A sensible first market from the person's language and region (nl-NL → Netherlands, Dutch). */
export function defaultMarket(locale = globalThis.navigator?.language ?? 'en-US') {
  const [langPart, regionPart] = String(locale).split(/[-_]/)
  const found = regionPart ? countryByIso(regionPart) : null
  const c = found ?? country(DEFAULT_LOCATION_CODE)
  const language = LANGUAGES.some((l) => l[0] === langPart?.toLowerCase()) && found ? langPart.toLowerCase() : c.languageCode
  return { locationCode: c.code, languageCode: language }
}

/** "Portland-Auburn, ME,United States" → "Portland-Auburn, ME, United States" (or its first parts). */
export function locationLabel(name, maxParts) {
  const parts = String(name ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  return (maxParts ? parts.slice(0, maxParts) : parts).join(', ')
}

// Places inside a country (OpenSEO serp-location-search.ts).
const PLACE_TYPES = new Set(['City', 'County', 'Municipality', 'DMA Region', 'Region'])
const TYPE_RANK = { City: 0, Municipality: 1, 'City Region': 2, Borough: 2, County: 3, State: 4, Province: 4, Region: 4, Country: 5, 'DMA Region': 6, Neighborhood: 7, District: 7 }
export const foldText = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
/** Places [[name, type]] best first; region abbreviations (regions.json) expand, never on the first word ("La Crosse"). */
export function rankPlaces(query, places, abbr = {}, limit = 50) {
  const tokens = foldText(query).split(/[\s,]+/).filter(Boolean).map((tok, i) => (i > 0 && abbr[tok] ? foldText(abbr[tok]) : tok))
  if (!tokens.length) return []
  const phrase = tokens.join(' ')
  const scored = []
  for (const place of places) {
    const folded = foldText(place[0])
    if (!tokens.every((tok) => folded.includes(tok))) continue
    const name = folded.split(',')[0].trim()
    scored.push({ place, folded, score: name === phrase ? 0 : name === tokens[0] ? 1 : name.startsWith(tokens[0]) ? 2 : 3 })
  }
  scored.sort((a, b) => a.score - b.score || (TYPE_RANK[a.place[1]] ?? 9) - (TYPE_RANK[b.place[1]] ?? 9) || (a.folded < b.folded ? -1 : a.folded > b.folded ? 1 : 0))
  return scored.slice(0, limit).map((s) => s.place)
}
const placeLists = new Map()
// The free place list is big (US ~9 MB), so only [[name, type]] is kept, 30 days.
export async function placeList(loc) {
  const iso = isoFor(loc)
  if (placeLists.has(iso)) return placeLists.get(iso)
  let list = (await cacheGet(`seo-places:${iso}`, 720 * 3_600_000).catch(() => null))?.value
  if (!Array.isArray(list)) {
    // The US list is about 9 MB, more than a usual atelier.fetch reads.
    const { tasks } = await get(`serp/google/locations/${iso}`, { feature: 'locations', timeoutMs: 90_000, maxBytes: 16 * 1024 * 1024 })
    list = (tasks[0]?.result ?? []).filter((r) => PLACE_TYPES.has(r.location_type)).map((r) => [r.location_name, r.location_type])
    await cachePut(`seo-places:${iso}`, list).catch(() => undefined)
  }
  placeLists.set(iso, list)
  return list
}
let regions
const regionsFor = async (iso) => (await (regions ??= fetch(new URL('./regions.json', import.meta.url)).then((r) => r.json()).catch(() => ({}))))[iso] ?? {}
export const searchPlaces = async (loc, query, limit = 20) => rankPlaces(query, await placeList(loc), await regionsFor(isoFor(loc)), limit).map(([name, type]) => ({ name, type }))
