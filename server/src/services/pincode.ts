// Checks a pincode against the official India Post list (server/data/pincodes.json) and compares it
// with what the customer wrote, so a wrong pincode is seen before the parcel is shipped.
//
//   - pincode not in the list            -> red warning (the list may miss a very new pincode, so
//                                           it is a warning, never a block)
//   - district and state for the pincode -> returned, so the app can fill empty fields
//   - address names another district     -> flag only, no note (the shop asked for no orange note);
//                                           the app then does not add the pincode's district
//
// Nothing here blocks saving. The person saving sees the warnings and decides.
import fs from 'node:fs';
import path from 'node:path';

export interface PinWarning {
  level: 'danger' | 'warn';
  field: 'pincode' | 'address' | 'district' | 'state';
  text: string;
}

export interface PinCheck {
  pincode: string;
  found: boolean;
  /** District(s) of this pincode, e.g. ["Solapur"]. Empty when not found. */
  /** The district to fill / show: one name (when India Post lists several, the first). */
  districts: string[];
  /** Every district India Post lists for the pincode (usually just one). */
  allDistricts: string[];
  /** State of this pincode, e.g. "Maharashtra". Empty when not found. */
  state: string;
  /** Only "pincode not in the India Post list" (red). */
  warnings: PinWarning[];
  /** The address / district field names another district than the pincode's (no note shown). */
  addressNamesOtherDistrict: boolean;
  /** The District / State fields do not match this pincode: the app asks before changing them. */
  mismatch: { district?: { typed: string; pincode: string; inAddress?: boolean }; state?: { typed: string; pincode: string } };
}

export interface PinCheckInput {
  pincode: string;
  address?: string | null;
  landmark?: string | null;
  district?: string | null;
  state?: string | null;
}

interface PinRow {
  districts: string[]; // upper case, as in the list
  states: string[];
  offices: string[]; // normalised post office names
  names: string; // the same names as India Post writes them, "Bogadi|Mallahalli"
}

// ------------------------------------------------------------------ text helpers
/** Lower-case words (any script), joined by single spaces. */
export function words(s: string | null | undefined): string {
  return ((s ?? '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(' ');
}

const SMALL = new Set(['and', 'of', 'the']);
export function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(/(\s+|-)/)
    .map((w, i) => (i > 0 && SMALL.has(w) ? w : w.replace(/^\p{L}/u, (c) => c.toUpperCase())))
    .join('')
    .replace(/\(([a-z])/g, (_, c) => `(${c.toUpperCase()})`);
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** "BENGALURU URBAN" -> "bengaluru", "KAIMUR (BHABUA)" -> "kaimur", "EAST DISTRICT" -> "east". */
function districtKey(name: string): string {
  return words(name.replace(/\(.*?\)/g, ' '))
    .replace(/\b(?:district|suburban|urban|rural)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// District names that are also everyday words, person names or directions: never treated as a
// mention of that district inside an address (too many false warnings).
const NOT_A_MENTION = new Set(
  (
    'north south east west central middle north east north west south west anand sagar pali una mau mon nuh diu dhar guna kota ' +
    'mandi dang puri patan samba korea gaya banda mansa nadia basti panna saran kheri kheda siang sidhi lohit mahe daman boudh ' +
    'arwal noney kamle peren mamit tirap yanam phek wokha hills'
  ).split(' '),
);
// "Pune road", "Nagar highway", "Satara naka": a road name, not where the customer lives.
const ROAD_WORDS = new Set(
  'road rd highway hwy naka chowk gate phata bypass marg path peth colony station stand darwaja vesh wes ves line lane bus depot'.split(' '),
);

// New and old names of the same district, and common other spellings / Marathi names.
const ALIASES: Record<string, string[]> = {
  aurangabad: ['chhatrapati sambhajinagar', 'sambhajinagar', 'chh sambhajinagar', 'औरंगाबाद', 'छत्रपती संभाजीनगर', 'संभाजीनगर'],
  osmanabad: ['dharashiv', 'उस्मानाबाद', 'धाराशिव'],
  ahmednagar: ['ahilyanagar', 'ahmadnagar', 'अहमदनगर', 'अहिल्यानगर'],
  buldhana: ['buldana', 'बुलढाणा', 'बुलडाणा'],
  gondia: ['gondiya', 'गोंदिया'],
  nashik: ['nasik', 'नाशिक'],
  solapur: ['sholapur', 'सोलापूर', 'सोलापुर'],
  mumbai: ['bombay', 'मुंबई'],
  pune: ['poona', 'पुणे'],
  bengaluru: ['bangalore'],
  mysuru: ['mysore'],
  belagavi: ['belgaum'],
  kalaburagi: ['gulbarga'],
  vijayapura: ['bijapur'],
  shivamogga: ['shimoga'],
  tumakuru: ['tumkur'],
  prayagraj: ['allahabad'],
  ayodhya: ['faizabad'],
  gurugram: ['gurgaon'],
  thiruvananthapuram: ['trivandrum'],
  kolkata: ['calcutta'],
  chennai: ['madras'],
  vadodara: ['baroda'],
  akola: ['अकोला'],
  amravati: ['अमरावती'],
  beed: ['बीड'],
  bhandara: ['भंडारा'],
  chandrapur: ['चंद्रपूर'],
  dhule: ['धुळे'],
  gadchiroli: ['गडचिरोली'],
  hingoli: ['हिंगोली'],
  jalgaon: ['जळगाव'],
  jalna: ['जालना'],
  kolhapur: ['कोल्हापूर', 'कोल्हापुर'],
  latur: ['लातूर', 'लातुर'],
  nagpur: ['नागपूर', 'नागपुर'],
  nanded: ['नांदेड'],
  nandurbar: ['नंदुरबार'],
  palghar: ['पालघर'],
  parbhani: ['परभणी'],
  raigad: ['रायगड'],
  ratnagiri: ['रत्नागिरी'],
  sangli: ['सांगली'],
  satara: ['सातारा'],
  sindhudurg: ['सिंधुदुर्ग'],
  thane: ['ठाणे'],
  wardha: ['वर्धा'],
  washim: ['वाशिम'],
  yavatmal: ['यवतमाळ'],
};

// Names customers use for a district whose India Post name is different or too short to match on its
// own ("SOUTH" in Delhi, "EAST DISTRICT" in Sikkim). Keyed by the district name exactly as in the list.
// These are allowed even when short ("leh") or a plain direction ("south delhi" is not "south").
const DISTRICT_NAMES: Record<string, string[]> = {
  // Delhi: India Post leaves out the word "Delhi"
  NORTH: ['north delhi'],
  SOUTH: ['south delhi'],
  EAST: ['east delhi'],
  WEST: ['west delhi'],
  CENTRAL: ['central delhi'],
  'NORTH EAST': ['north east delhi', 'northeast delhi'],
  'NORTH WEST': ['north west delhi', 'northwest delhi'],
  'SOUTH EAST': ['south east delhi', 'southeast delhi'],
  'SOUTH WEST': ['south west delhi', 'southwest delhi'],
  // Goa: customers often write just "Goa"
  'NORTH GOA': ['goa'],
  'SOUTH GOA': ['goa'],
  // Ladakh
  'LEH LADAKH': ['leh', 'ladakh'],
  KARGIL: ['ladakh'],
  // Sikkim: "EAST DISTRICT" etc.
  'EAST DISTRICT': ['east sikkim', 'gangtok'],
  'NORTH DISTRICT': ['north sikkim', 'mangan'],
  'SOUTH DISTRICT': ['south sikkim', 'namchi'],
  'WEST DISTRICT': ['west sikkim', 'gyalshing', 'geyzing'],
  // New names / spellings / the city people say
  PONDICHERRY: ['puducherry'],
  'EAST SINGHBUM': ['east singhbhum', 'purbi singhbhum', 'jamshedpur'],
  'WEST SINGHBHUM': ['west singhbum', 'pashchimi singhbhum', 'chaibasa'],
  'S.A.S NAGAR': ['mohali', 'sas nagar', 'sahibzada ajit singh nagar'],
  'GAUTAM BUDDHA NAGAR': ['noida', 'greater noida', 'gb nagar'],
  'MEDCHAL MALKAJGIRI': ['hyderabad', 'secunderabad'],
  'RANGA REDDY': ['hyderabad', 'rangareddy'],
  THANE: ['navi mumbai'],
  RAIGAD: ['navi mumbai'],
  PUNE: ['pimpri chinchwad', 'pcmc'],
  'EAST NIMAR': ['khandwa'],
  'EAST GODAVARI': ['kakinada'],
  'NORTH AND MIDDLE ANDAMAN': ['andaman'],
  'SOUTH ANDAMANS': ['andaman', 'port blair'],
};

// "Margao city", "Vasai taluka": words that are not part of the town's name.
const PLACE_EXTRA = /\b(?:city|town|tal|taluka|tehsil|dist|district|jilha|zilla)\b/g;

const STATE_ALIASES: Record<string, string[]> = {
  'THE DADRA AND NAGAR HAVELI AND DAMAN AND DIU': [
    'daman and diu',
    'daman diu',
    'dadra and nagar haveli',
    'dadra nagar haveli',
    'dnh',
    'dnh and dd',
    'daman',
    'diu',
    'silvassa',
  ],
  LADAKH: ['leh ladakh'],
  'ANDAMAN AND NICOBAR ISLANDS': ['andaman and nicobar', 'andaman nicobar', 'andaman'],
  MAHARASHTRA: ['mh', 'maharastra', 'महाराष्ट्र'],
  'UTTAR PRADESH': ['up', 'उत्तर प्रदेश'],
  'MADHYA PRADESH': ['mp', 'मध्य प्रदेश'],
  'ANDHRA PRADESH': ['ap'],
  'TAMIL NADU': ['tn'],
  'WEST BENGAL': ['wb'],
  KARNATAKA: ['कर्नाटक'],
  GUJARAT: ['गुजरात'],
  RAJASTHAN: ['राजस्थान'],
  BIHAR: ['बिहार'],
  TELANGANA: ['तेलंगाना', 'telangna'],
  GOA: ['गोवा'],
  DELHI: ['new delhi', 'दिल्ली'],
  ODISHA: ['orissa'],
  PUDUCHERRY: ['pondicherry'],
  UTTARAKHAND: ['uttaranchal'],
  'JAMMU AND KASHMIR': ['j k', 'jammu kashmir', 'jammu   kashmir'],
  CHHATTISGARH: ['chattisgarh', 'छत्तीसगढ़'],
};

// ------------------------------------------------------------------ the list
interface Index {
  pins: Map<string, PinRow>;
  /** mention key ("satara", "सातारा", "bangalore") -> district names it stands for */
  keys: Map<string, Set<string>>;
  /** key length order, longest first, so "mumbai suburban" wins over "mumbai" */
  keyList: string[];
  /** district name -> normalised post office names in that district */
  districtOffices: Map<string, Set<string>>;
  /** normalised state text -> state name */
  states: Map<string, string>;
}

let index: Index | null = null;

function dataFile(): string {
  const candidates = [
    process.env.PINCODE_FILE,
    path.join(__dirname, '..', 'data', 'pincodes.json'), // dist/index.js
    path.join(__dirname, '..', '..', 'data', 'pincodes.json'), // src/services/pincode.ts (dev)
  ].filter((p): p is string => !!p);
  const f = candidates.find((p) => fs.existsSync(p));
  if (!f) throw new Error(`Pincode list not found (looked in ${candidates.join(', ')})`);
  return f;
}

function load(): Index {
  if (index) return index;
  const raw = JSON.parse(fs.readFileSync(dataFile(), 'utf8')) as { pins: Record<string, [string, string, string]> };
  const pins = new Map<string, PinRow>();
  const keys = new Map<string, Set<string>>();
  const districtOffices = new Map<string, Set<string>>();
  const allStates = new Set<string>();
  const addKey = (k: string, district: string) => {
    if (!k || k.replace(/\s/g, '').length < 4 || NOT_A_MENTION.has(k)) return;
    if (!keys.has(k)) keys.set(k, new Set());
    keys.get(k)!.add(district);
  };
  for (const [pin, [d, s, o]] of Object.entries(raw.pins)) {
    const row: PinRow = {
      districts: d ? d.split('|') : [],
      states: s ? s.split('|') : [],
      offices: o ? o.split('|').map(words).filter((x) => x.replace(/\s/g, '').length >= 4) : [],
      names: o ?? '',
    };
    pins.set(pin, row);
    for (const st of row.states) allStates.add(st);
    for (const dist of row.districts) {
      addKey(districtKey(dist), dist);
      if (!districtOffices.has(dist)) districtOffices.set(dist, new Set());
      const set = districtOffices.get(dist)!;
      for (const off of row.offices) set.add(off);
    }
  }
  for (const [main, others] of Object.entries(ALIASES)) {
    const ds = keys.get(main);
    if (!ds) continue;
    for (const a of others) for (const dist of ds) addKey(words(a), dist);
  }
  for (const [dist, names] of Object.entries(DISTRICT_NAMES)) {
    if (!districtOffices.has(dist)) continue;
    for (const n of names) {
      const k = words(n);
      if (!keys.has(k)) keys.set(k, new Set());
      keys.get(k)!.add(dist);
    }
  }
  const states = new Map<string, string>();
  for (const st of allStates) states.set(words(st), st);
  for (const [st, al] of Object.entries(STATE_ALIASES)) for (const a of al) states.set(words(a), st);
  index = { pins, keys, keyList: [...keys.keys()].sort((a, b) => b.length - a.length), districtOffices, states };
  return index;
}

/** Load the list now (at server start) instead of on the first request. */
export function preloadPincodes(): number {
  return load().pins.size;
}

function stateOf(text: string): string | null {
  const ix = load();
  const t = words(text);
  if (!t) return null;
  if (ix.states.has(t)) return ix.states.get(t)!;
  // Typos: "Maharashtr", "Karnatka"
  let best: { st: string; d: number } | null = null;
  for (const [k, st] of ix.states) {
    if (k.length < 5) continue;
    const d = editDistance(t, k);
    if (d <= (k.length >= 8 ? 2 : 1) && (!best || d < best.d)) best = { st, d };
  }
  return best?.st ?? null;
}

/** Which district keys occur as whole words in the text (road names left out). */
function mentions(text: string): string[] {
  const ix = load();
  const t = ` ${text} `;
  const found: string[] = [];
  let rest = t;
  for (const k of ix.keyList) {
    const needle = ` ${k} `;
    let at = rest.indexOf(needle);
    while (at >= 0) {
      const after = rest.slice(at + needle.length).split(' ')[0];
      if (!ROAD_WORDS.has(after)) {
        found.push(k);
        // blank it out so "mumbai" is not found again inside "mumbai suburban"
        rest = rest.slice(0, at) + ' '.repeat(needle.length) + rest.slice(at + needle.length);
        break;
      }
      at = rest.indexOf(needle, at + 1);
    }
  }
  return found;
}

const hasWords = (text: string, phrase: string) => ` ${text} `.includes(` ${phrase} `);

// ------------------------------------------------------------------ main check
// Delhi's districts are named only by direction in the India Post list ("WEST", "SOUTH").
const DELHI_DIRECTIONS = new Set(['NORTH', 'SOUTH', 'EAST', 'WEST', 'CENTRAL', 'NORTH EAST', 'NORTH WEST', 'SOUTH EAST', 'SOUTH WEST']);
export function labelDistrict(raw: string, state?: string): string {
  return state === 'DELHI' && DELHI_DIRECTIONS.has(raw) ? `${titleCase(raw)} Delhi` : titleCase(raw);
}

export function checkPincode(input: PinCheckInput): PinCheck {
  const ix = load();
  const pincode = (input.pincode ?? '').replace(/\s/g, '');
  const out: PinCheck = { pincode, found: false, districts: [], allDistricts: [], state: '', warnings: [], addressNamesOtherDistrict: false, mismatch: {} };
  if (!/^[1-9]\d{5}$/.test(pincode)) return out;

  const row = ix.pins.get(pincode);
  if (!row) {
    out.warnings.push({
      level: 'danger',
      field: 'pincode',
      text: `Pincode ${pincode} is not in the India Post list. Check the number with the customer.`,
    });
    return out;
  }
  out.found = true;
  // Names as they should read on the label: Delhi's "WEST" -> "West Delhi". A pincode in two districts
  // (500018: Hyderabad + Medchal Malkajgiri) fills the first one, so District is never left empty.
  out.allDistricts = row.districts.map((d) => labelDistrict(d, row.states[0]));
  out.districts = out.allDistricts.slice(0, 1);
  out.state = row.states.map(titleCase)[0] ?? '';
  const pinDistricts = new Set(row.districts);
  const districtText = out.districts.join(' / ');
  // Places that belong to this pincode's district(s): a village with the same name as another district is fine.
  const nearby = new Set<string>();
  for (const d of row.districts) for (const o of ix.districtOffices.get(d) ?? []) nearby.add(o);

  // The address names a different district (e.g. "Udgir, Latur" with a pincode of Osmanabad)?
  // No note is shown for this (the shop does not want it); it only stops the app from adding the
  // pincode's district to a label where the customer wrote another one.
  const text = words([input.address, input.landmark, input.district].filter(Boolean).join(' '));
  const ms = mentions(text);
  const own = ms.some((k) => [...ix.keys.get(k)!].some((d) => pinDistricts.has(d)));
  const officeSeen = row.offices.some((o) => hasWords(text, o));
  const foreign = ms.filter((k) => ![...ix.keys.get(k)!].some((d) => pinDistricts.has(d)) && !nearby.has(k));
  out.addressNamesOtherDistrict = foreign.length > 0 && !own && !officeSeen;

  // District field: matches when it names this pincode's district (any spelling / old or Marathi name).
  const dTyped = (input.district ?? '').trim();
  if (dTyped && out.districts.length === 1) {
    const dw = words(dTyped);
    const keys = [...mentions(dw), districtKey(dTyped)].filter((k) => ix.keys.has(k));
    let ok = keys.some((k) => [...ix.keys.get(k)!].some((d) => pinDistricts.has(d)));
    // The customer wrote their town instead of the district ("Ichalkaranji" for Kolhapur, "Panaji" for
    // North Goa): fine when India Post has a post office of that name inside this pincode's district.
    // Not when the text is the name of another district – that is a real mismatch and the app asks.
    if (!ok && !keys.length) {
      const places = [dTyped, ...dTyped.split(/[,/]/)].map((p) => words(p).replace(PLACE_EXTRA, ' ').replace(/\s+/g, ' ').trim());
      ok = places.some(
        (p) =>
          p.replace(/\s/g, '').length >= 4 &&
          [...nearby].some((o) => o === p || (o.startsWith(`${p} `) && !ROAD_WORDS.has(o.slice(p.length + 1).split(' ')[0]))),
      );
    }
    if (!ok) out.mismatch.district = { typed: dTyped, pincode: out.districts[0] };
  } else if (!dTyped && out.addressNamesOtherDistrict && out.districts.length === 1) {
    // No District field, but the address names another district ("..., Udgir, Latur" with an Osmanabad pincode).
    out.mismatch.district = { typed: titleCase([...ix.keys.get(foreign[0])!][0]), pincode: out.districts[0], inAddress: true };
  }
  // State field: matches when it is this pincode's state (typos, short forms and Marathi / Hindi names allowed).
  const sTyped = (input.state ?? '').trim();
  if (sTyped && out.state) {
    const st = stateOf(sTyped);
    if (!st || !row.states.includes(st)) out.mismatch.state = { typed: sTyped, pincode: out.state };
  }
  return out;
}

// ------------------------------------------------------------------ area + city of a pincode (Post Office Excel)
// Post offices named after a building or a street, not after an area where people live.
const NOT_AN_AREA =
  /\b(?:road|marg|street|court|high ?court|college|university|vidyapeeth|school|institute|society|hospital|medical|collectorate|secretariat|mantralaya|exam|board|airport|factory|mills?|railway|station|r\.? ?s|mail|sorting|bhava?n|sabha|office|centre|jetty|building|estate|complex|project|campus|exchange|d\.? ?c|t\.? ?s|m\.? ?p\.? ?t)\b/i;

/** The area and the city that belong to a pincode. Area = the pincode's post office that the customer named in the
 *  address, else its main place ("Miraj", not "Miraj Station Road"; the main office is last in India Post's list).
 *  null when the pincode is not in the list. */
export function pincodePlace(pincode: string, address: string): { area: string; city: string } | null {
  const row = load().pins.get((pincode ?? '').replace(/\s/g, ''));
  if (!row?.districts.length) return null;
  const city = labelDistrict(row.districts[0], row.states[0]).replace(/ (?:Suburban|Urban)$/, '');
  const all = row.names
    .split('|')
    .map((n) => titleCase(n.replace(/\b[SBHP]\.?O\b\.?/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s.,-]+|[\s,-]+$/g, '')))
    .filter((n) => n.length <= 50 && words(n).replace(/\s/g, '').length >= 3 && !/\d/.test(n));
  const areas = all.filter((n) => !NOT_AN_AREA.test(n));
  const joined = (s: string) => words(s).replace(/\s/g, '');

  // 1. Named in the address ("Viman Nagar" = "vimannagar"); the longest name wins, the city alone does not count.
  const w = words(address).split(' ');
  const said = new Set<string>();
  for (let i = 0; i < w.length; i++) for (let n = 1; n <= 5 && i + n <= w.length; n++) said.add(w.slice(i, i + n).join(''));
  const named = areas.filter((n) => joined(n).length >= 4 && joined(n) !== joined(city) && said.has(joined(n)));
  if (named.length) return { area: named.reduce((a, b) => (joined(b).length > joined(a).length ? b : a)), city };

  // Not a place on its own when nobody named it: "N.I.A.", "S A C", "A.R. Shala".
  const places = areas.filter((n) => !/^(?:\p{L}(?:\.\s*|\s+|$)){2,}/u.test(n));

  // 2. The place the other post offices are named after ("Miraj" in "Brahmanpuri Miraj"), else the city itself, else the last.
  const uses = (n: string) => all.filter((x) => x !== n && hasWords(words(x), words(n))).length;
  let hub = '';
  for (const n of places) if (uses(n) > 0 && (!hub || uses(n) >= uses(hub))) hub = n;
  return { area: hub || places.find((n) => joined(n) === joined(city)) || places.at(-1) || city, city };
}
