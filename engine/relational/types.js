// Turning loose cell values into a column's type (spec §4.1).
// Used by the loader now, and by INSERT/UPDATE later.

/** @import { ColumnType, Value } from '../types.js' */

export const COLUMN_TYPES = /** @type {const} */ (['INTEGER', 'REAL', 'TEXT', 'BOOLEAN', 'DATE']);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Convert `value` to `type` when that loses nothing, e.g. the text "42" → 42 for INTEGER.
 * NULL (null) is allowed for every type; NOT NULL is checked separately.
 *
 * @param {Value} value
 * @param {ColumnType} type
 * @returns {{ ok: true, value: Value } | { ok: false, reason: string }}
 */
export function coerce(value, type) {
  if (value === null) return { ok: true, value: null };

  switch (type) {
    case 'INTEGER': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n === 'number' && Number.isInteger(n)) return { ok: true, value: n };
      return { ok: false, reason: `${JSON.stringify(value)} is not a whole number` };
    }
    case 'REAL': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n === 'number' && Number.isFinite(n)) return { ok: true, value: n };
      return { ok: false, reason: `${JSON.stringify(value)} is not a number` };
    }
    case 'TEXT':
      // Anything can be shown as text, e.g. a number typed into a TEXT column.
      return { ok: true, value: String(value) };
    case 'BOOLEAN': {
      if (typeof value === 'boolean') return { ok: true, value };
      const text = String(value).trim().toLowerCase();
      if (['true', '1', 'yes'].includes(text)) return { ok: true, value: true };
      if (['false', '0', 'no'].includes(text)) return { ok: true, value: false };
      return { ok: false, reason: `${JSON.stringify(value)} is not TRUE or FALSE` };
    }
    case 'DATE': {
      const text = String(value).trim();
      // Accept a full ISO timestamp at midnight too, and keep only the day.
      const day = /^\d{4}-\d{2}-\d{2}T00:00(:00(\.000)?)?Z?$/.test(text) ? text.slice(0, 10) : text;
      if (ISO_DATE.test(day) && !Number.isNaN(Date.parse(day))) return { ok: true, value: day };
      return { ok: false, reason: `${JSON.stringify(value)} is not a date (YYYY-MM-DD)` };
    }
    default:
      return { ok: false, reason: `unknown type ${type}` };
  }
}
