// A seeded random generator, so `npm run samples` always builds the same data.

/**
 * mulberry32: a tiny, well-known PRNG. Same seed → same sequence.
 * @param {number} seed
 */
export function createRandom(seed) {
  let state = seed >>> 0;

  /** A float in [0, 1). */
  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** An integer from min to max, inclusive. */
  const int = (min, max) => min + Math.floor(next() * (max - min + 1));

  /** @template T @param {T[]} list @returns {T} */
  const pick = (list) => list[int(0, list.length - 1)];

  /** True with the given probability. */
  const chance = (probability) => next() < probability;

  /** `count` different items from list. @template T @param {T[]} list @param {number} count @returns {T[]} */
  function sample(list, count) {
    const copy = [...list];
    const result = [];
    while (result.length < count && copy.length > 0) result.push(copy.splice(int(0, copy.length - 1), 1)[0]);
    return result;
  }

  /** An ISO date (YYYY-MM-DD) between two ISO dates. */
  function date(from, to) {
    const start = Date.parse(from);
    const end = Date.parse(to);
    return new Date(start + Math.floor(next() * (end - start))).toISOString().slice(0, 10);
  }

  return { next, int, pick, chance, sample, date };
}

/** Add days to an ISO date. */
export function addDays(isoDate, days) {
  const d = new Date(isoDate);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Fictional names, shared by all datasets.
export const FIRST_NAMES = [
  'Ada',
  'Bram',
  'Chiara',
  'Dev',
  'Elif',
  'Femi',
  'Greta',
  'Hiro',
  'Ines',
  'Jonas',
  'Kavya',
  'Liam',
  'Mei',
  'Nadia',
  'Omar',
  'Priya',
  'Quinn',
  'Rosa',
  'Sven',
  'Tara',
  'Umar',
  'Vera',
  'Wren',
  'Xavi',
  'Yara',
  'Zane',
];

export const LAST_NAMES = [
  'Achebe',
  'Bergstrom',
  'Castillo',
  'Dubois',
  'Eze',
  'Fischer',
  'Gupta',
  'Haddad',
  'Ivanova',
  'Jensen',
  'Kowalski',
  'Laurent',
  'Moreau',
  'Nakamura',
  'Okafor',
  'Petrov',
  'Quiroga',
  'Rossi',
  'Sato',
  'Tanaka',
  'Ueda',
  'Varga',
  'Weber',
  'Xu',
  'Yilmaz',
  'Zhou',
];

export const CITIES = [
  'Northport',
  'Eastvale',
  'Southbridge',
  'Westholm',
  'Riverside',
  'Hillcrest',
  'Lakeview',
];

/** A unique-ish full name. */
export function personName(random) {
  return `${random.pick(FIRST_NAMES)} ${random.pick(LAST_NAMES)}`;
}

/** An email address on a reserved example domain (RFC 2606), so it can never reach anyone. */
export function emailFor(name, id) {
  return `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${id}@example.com`;
}
