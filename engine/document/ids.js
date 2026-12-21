// Making `_id`s for documents that don't have one (spec §4.2: every document has an `_id`).
//
// If a collection already numbers its documents (1, 2, 3 …), new ones continue the count, which is
// easy to read. Otherwise they get an ObjectId-style id like MongoDB's: 24 hex digits, the first 8
// the creation time in seconds, so ids made later sort later.

import { randomBytes } from 'node:crypto';

/**
 * A function that hands out new ids for one collection.
 * @param {unknown[]} existing  the ids already in the collection
 * @returns {() => string | number}
 */
export function idMaker(existing) {
  const numbers = existing.filter((id) => id !== undefined && id !== null);
  if (numbers.length > 0 && numbers.every((id) => Number.isInteger(id))) {
    let next = Math.max(.../** @type {number[]} */ (numbers)) + 1;
    return () => next++;
  }
  return objectId;
}

let counter = randomBytes(3).readUIntBE(0, 3);
const processPart = randomBytes(5).toString('hex');

/** 4 bytes of time, 5 random bytes per process, 3 bytes of counter: 24 hex digits. */
export function objectId() {
  const time = Math.floor(Date.now() / 1000)
    .toString(16)
    .padStart(8, '0');
  counter = (counter + 1) % 0x1000000;
  return `${time}${processPart}${counter.toString(16).padStart(6, '0')}`;
}
