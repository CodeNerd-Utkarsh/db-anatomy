// Autocomplete for the query editor (FR-UI-2): what could come next at the cursor?
//
// It reads the text before the cursor, not a full parse (the query is half typed), and
// uses the open database's schema:
//
//   SQL       SELECT ti|            → columns of the tables in the query, keywords, functions
//             SELECT * FROM bo|     → tables
//             SELECT b.|  … FROM books b  → the columns of books
//   Document  db.bo|                → collections
//             db.books.fi|          → methods       db.books.find().so| → cursor methods
//             db.books.find({ ye|   → field paths of books (from its inferred shape)
//             { year: { $g|         → operators     [{ $gr| → pipeline stages first
//             { $group: { _id: "$ge| → field paths as "$genre" inside aggregate

import { CURSOR_METHODS, DOC_METHODS, DOC_OPERATORS, SQL_FUNCTIONS, SQL_KEYWORDS } from './highlight.js';
import { ACCUMULATORS } from '../../../engine/document/expressions.js';
import { FILTER_OPS, LOGICAL_OPS, STAGES, UPDATE_OPS } from '../../../engine/document/parser.js';

/**
 * @typedef {{ label: string, insert: string, match?: string, kind: 'table' | 'column' | 'keyword' | 'function' | 'collection' | 'method' | 'field' | 'operator', detail?: string }} Suggestion
 * @typedef {{ from: number, to: number, items: Suggestion[] }} Completion
 * @typedef {{ tables: { name: string, columns: { name: string, type?: string }[] }[] }} SqlSchema
 * @typedef {{ collections: Record<string, string[]> }} DocSchema  field paths per collection, like "address.city"
 */

const MAX = 50;

/**
 * @param {string} text
 * @param {number} cursor
 * @param {'relational' | 'document'} model
 * @param {SqlSchema | DocSchema | null} schema
 * @param {{ explicit?: boolean }} [options]  explicit: asked for with Ctrl+Space, so show even with no prefix
 * @returns {Completion | null}
 */
export function complete(text, cursor, model, schema, { explicit = false } = {}) {
  const before = text.slice(0, cursor);
  if (insideComment(before, model)) return null;
  const result =
    model === 'document'
      ? completeDocument(before, /** @type {DocSchema} */ (schema) ?? { collections: {} }, explicit)
      : completeSql(before, text, /** @type {SqlSchema} */ (schema) ?? { tables: [] }, explicit);
  if (!result || result.items.length === 0) return null;
  // Nothing to add if the only suggestion is exactly what's typed.
  const typed = before.slice(result.from);
  if (result.items.length === 1 && result.items[0].insert === typed) return null;
  return { from: result.from, to: cursor, items: result.items.slice(0, MAX) };
}

// ── SQL ───────────────────────────────────────────────────────────────────────

function completeSql(before, text, schema, explicit) {
  const named = aliases(text); // the whole query: in SELECT ti| FROM books, FROM comes after the cursor
  if (insideQuotes(before, "'")) return null; // inside a text value
  const prefix = /[A-Za-z_][\w]*$/.exec(before)?.[0] ?? '';
  const from = before.length - prefix.length;
  const head = before.slice(0, from);
  const tables = schema.tables;
  const byName = (name) => tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const col = (c, table) => ({
    label: c.name,
    insert: c.name,
    kind: /** @type {const} */ ('column'),
    detail: [table, c.type].filter(Boolean).join(' · '),
  });
  const tableItems = () =>
    tables.map((t) => ({
      label: t.name,
      insert: t.name,
      kind: /** @type {const} */ ('table'),
      detail: `${t.columns.length} columns`,
    }));

  // alias.col or table.col
  const qualifier = /([A-Za-z_]\w*)\.$/.exec(head)?.[1];
  if (qualifier) {
    const table = byName(named[qualifier.toLowerCase()] ?? qualifier);
    return table
      ? {
          from,
          items: filter(
            table.columns.map((c) => col(c, table.name)),
            prefix,
          ),
        }
      : null;
  }
  if (!prefix && !explicit) return null;

  const previous = /([A-Za-z_]\w*)\s*$/.exec(head)?.[1]?.toUpperCase();
  if (
    ['FROM', 'JOIN', 'INTO', 'UPDATE', 'TABLE'].includes(previous ?? '') ||
    (/\bON\s+$/i.test(head) && /\bINDEX\b/i.test(head))
  ) {
    return { from, items: filter(tableItems(), prefix) };
  }

  // Columns of the tables the query names (all tables' columns if it names none yet).
  const inQuery = [...new Set(Object.values(named))].map(byName).filter(Boolean);
  const scope = inQuery.length ? inQuery : tables;
  const columns = scope.flatMap((t) => t.columns.map((c) => col(c, t.name)));
  const keywordCase = prefix && prefix === prefix.toLowerCase() ? (w) => w.toLowerCase() : (w) => w;
  const words = [
    ...SQL_FUNCTIONS.map((f) => ({
      label: `${f}()`,
      insert: `${keywordCase(f)}(`,
      kind: /** @type {const} */ ('function'),
    })),
    ...SQL_KEYWORDS.map((k) => ({
      label: k,
      insert: keywordCase(k),
      kind: /** @type {const} */ ('keyword'),
    })),
  ];
  return {
    from,
    items: dedupe([...filter(columns, prefix), ...filter(tableItems(), prefix), ...filter(words, prefix)]),
  };
}

/** FROM books b / JOIN loans AS l / UPDATE members → { b: 'books', books: 'books', l: 'loans', … } */
function aliases(sql) {
  const reserved = new Set([
    'WHERE',
    'JOIN',
    'ON',
    'INNER',
    'LEFT',
    'GROUP',
    'ORDER',
    'LIMIT',
    'SET',
    'VALUES',
    'AS',
    'HAVING',
    'OFFSET',
  ]);
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of sql.matchAll(
    /\b(?:FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi,
  )) {
    out[m[1].toLowerCase()] = m[1];
    if (m[2] && !reserved.has(m[2].toUpperCase())) out[m[2].toLowerCase()] = m[1];
  }
  // FROM a, b
  for (const m of sql.matchAll(
    /\bFROM\s+[A-Za-z_]\w*(?:\s+\w+)?((?:\s*,\s*[A-Za-z_]\w*(?:\s+(?:AS\s+)?[A-Za-z_]\w*)?)+)/gi,
  )) {
    for (const part of m[1].split(',').slice(1)) {
      const [name, alias] = part.trim().split(/\s+(?:AS\s+)?/i);
      if (name) out[name.toLowerCase()] = name;
      if (alias && !reserved.has(alias.toUpperCase())) out[alias.toLowerCase()] = name;
    }
  }
  return out;
}

// ── Document queries ─────────────────────────────────────────────────────────

function completeDocument(before, schema, explicit) {
  const names = Object.keys(schema.collections);
  const collection = [...before.matchAll(/\bdb\.([A-Za-z_][\w]*)\./g)].at(-1)?.[1];
  const fields = (collection && schema.collections[collection]) || [];
  const method = [...before.matchAll(/\.([A-Za-z]+)\s*\(/g)]
    .map((m) => m[1])
    .filter((m) => DOC_METHODS.includes(m))
    .at(-1);

  // Inside a string: only "$field" references in an aggregate are worth completing.
  const quote = openQuote(before);
  if (quote) {
    const inString = before.slice(quote.at + 1);
    if (method === 'aggregate' && inString.startsWith('$') && !inString.startsWith('$$')) {
      const prefix = inString.slice(1);
      const items = fields.map((f) => ({
        label: `$${f}`,
        insert: f,
        match: f,
        kind: /** @type {const} */ ('field'),
        detail: collection,
      }));
      return { from: before.length - prefix.length, items: filter(items, prefix) };
    }
    return null;
  }

  // db.<collection>
  const dbMatch = /\bdb\.([A-Za-z_]\w*)?$/.exec(before);
  if (dbMatch) {
    const prefix = dbMatch[1] ?? '';
    return {
      from: before.length - prefix.length,
      items: filter(
        names.map((n) => ({ label: n, insert: n, kind: /** @type {const} */ ('collection') })),
        prefix,
      ),
    };
  }
  // db.books.<method>
  const methodMatch = /\bdb\.[A-Za-z_]\w*\.([A-Za-z]*)$/.exec(before);
  if (methodMatch) {
    const prefix = methodMatch[1];
    return {
      from: before.length - prefix.length,
      items: filter(
        DOC_METHODS.map((m) => ({ label: `${m}()`, insert: `${m}(`, kind: /** @type {const} */ ('method') })),
        prefix,
      ),
    };
  }
  // ).sort / ).limit after find() or aggregate()
  const cursorMatch = /\)\s*\.([A-Za-z]*)$/.exec(before);
  if (cursorMatch && method) {
    const prefix = cursorMatch[1];
    const items = (CURSOR_METHODS[method] ?? []).map((m) => ({
      label: `${m}()`,
      insert: `${m}(`,
      kind: /** @type {const} */ ('method'),
    }));
    return { from: before.length - prefix.length, items: filter(items, prefix) };
  }

  const prefix = /[\w$.]*$/.exec(before)?.[0] ?? '';
  const from = before.length - prefix.length;
  if (!prefix && !explicit) return null;
  const atKey = /[{,]\s*$/.test(before.slice(0, from));

  if (prefix.startsWith('$')) {
    const items = operatorsFor(method, before).map((o) => ({
      label: o,
      insert: o,
      kind: /** @type {const} */ ('operator'),
    }));
    return { from, items: filter(items, prefix) };
  }
  if (atKey && fields.length) {
    // A dotted path must be quoted as a key: { "address.city": "Eastvale" }
    const items = fields.map((f) => ({
      label: f,
      insert: /^[A-Za-z_$][\w$]*$/.test(f) ? f : JSON.stringify(f),
      kind: /** @type {const} */ ('field'),
      detail: collection,
    }));
    return { from, items: filter(items, prefix) };
  }
  if (!collection && 'db'.startsWith(prefix))
    return { from, items: [{ label: 'db', insert: 'db.', kind: /** @type {const} */ ('keyword') }] };
  return null;
}

/**
 * The $operators that make sense in this method, most likely first:
 * a pipeline offers its stages first at the top level, then expressions and accumulators;
 * an update offers $set and friends first; a filter (find, count, delete) only filter operators.
 */
function operatorsFor(method, before) {
  const filterOps = [...FILTER_OPS, ...LOGICAL_OPS];
  if (method === 'aggregate') {
    const top = depthOf(before, '[') === 1 && depthOf(before, '{') <= 1;
    if (top) return [...STAGES, ...DOC_OPERATORS.filter((o) => !STAGES.includes(o))];
    // Inside { $group: … } the accumulators ($sum, $avg, …) are what's usually wanted.
    const stage = [...before.matchAll(/(\$[a-z]+)\s*:/g)]
      .map((m) => m[1])
      .filter((o) => STAGES.includes(o))
      .at(-1);
    const first = stage === '$group' ? ACCUMULATORS : [];
    return [...first, ...DOC_OPERATORS.filter((o) => !STAGES.includes(o) && !first.includes(o))];
  }
  if (method?.startsWith('update')) return [...UPDATE_OPS, ...filterOps];
  return filterOps;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Suggestions starting with the prefix (any case), then those containing it. */
function filter(items, prefix) {
  const p = prefix.toLowerCase();
  if (!p) return items;
  const text = (i) => (i.match ?? i.label).toLowerCase();
  const starts = items.filter((i) => text(i).startsWith(p));
  const contains = items.filter((i) => !starts.includes(i) && text(i).includes(p));
  return [...starts, ...contains];
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((i) => {
    const key = `${i.kind}:${i.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Is the cursor inside an unclosed quote of this kind? ('' is an escaped quote in SQL.) */
function insideQuotes(before, q) {
  return (before.split(q).length - 1) % 2 === 1;
}

/** The unclosed "…" or '…' string the cursor is in, if any (document syntax, backslash escapes). */
function openQuote(before) {
  let open = null;
  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (open) {
      if (ch === '\\') i++;
      else if (ch === open.q) open = null;
    } else if (ch === '"' || ch === "'") open = { q: ch, at: i };
    else if (ch === '/' && before[i + 1] === '/') {
      const end = before.indexOf('\n', i);
      if (end === -1) return null;
      i = end;
    }
  }
  return open;
}

function insideComment(before, model) {
  const line = before.slice(before.lastIndexOf('\n') + 1);
  if (model === 'document') return /\/\//.test(line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ''));
  if (/--/.test(line.replace(/'(?:[^']|'')*'/g, ''))) return true;
  return before.lastIndexOf('/*') > before.lastIndexOf('*/');
}

/** How many brackets of this kind are open at the end of the text (strings ignored). */
function depthOf(before, open) {
  const close = open === '[' ? ']' : '}';
  const plain = before.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');
  let depth = 0;
  for (const ch of plain) {
    if (ch === open) depth++;
    else if (ch === close) depth--;
  }
  return depth;
}
