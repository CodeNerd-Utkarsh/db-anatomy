// A B+ tree: the structure real databases use for indexes (FR-VIS-5).
//
//                 [ 30 | 60 ]                 ← internal node: keys that split the ranges
//          ┌───────────┼───────────┐
//     [10 20]  →   [30 40 50]  →  [60 70]     ← leaves: every key, in order, linked left to right
//
// Finding one key walks from the root down to one leaf: a few steps instead of reading every row.
// A range (year BETWEEN 1990 AND 1999) finds the first leaf, then walks right along the links.
//
// Keys are arrays (an index can cover several columns); each key maps to the row numbers that
// have it (a non-unique index can have many rows per key). NULLs are not indexed: `= NULL` never
// matches anything anyway.
//
// Nodes are small on purpose (ORDER = 4 keys) so even 60 rows make a tree worth looking at.

import { compare } from './expressions.js';

export const ORDER = 4; // most keys a node may hold before it splits

/**
 * @typedef {import('../types.js').Value[]} Key
 * @typedef {{ id: string, leaf: true, keys: Key[], rows: number[][], next: Leaf | null }} Leaf
 * @typedef {{ id: string, leaf: false, keys: Key[], children: Node[] }} Internal
 * @typedef {Leaf | Internal} Node
 * @typedef {{ rows: number[], path: string[], leaves: string[] }} Lookup
 *   rows: matching row numbers; path: node ids from the root down; leaves: leaves walked
 */

/**
 * Compare keys on their first `length` columns (all of them by default).
 * @param {Key} a @param {Key} b @param {number} [length]
 * @param {(x: any, y: any) => number} [cmp]  how to order two values (SQL's by default)
 */
export function compareKeys(a, b, length = Math.max(a.length, b.length), cmp = compare) {
  for (let i = 0; i < length; i++) {
    const order = cmp(a[i], b[i]);
    if (order !== 0) return order;
  }
  return 0;
}

export class BTree {
  /**
   * @param {number} [order]  most keys per node
   * @param {(x: any, y: any) => number} [cmp]  value order: SQL's by default; the document engine passes MongoDB's
   */
  constructor(order = ORDER, cmp = compare) {
    this.order = order;
    this.cmp = cmp;
    this.nextId = 1;
    /** @type {Node} */
    this.root = this.leaf();
    this.size = 0;
  }

  /** @returns {Leaf} */
  leaf() {
    return { id: `b${this.nextId++}`, leaf: true, keys: [], rows: [], next: null };
  }

  /**
   * Build a tree for some columns of a table's rows.
   * @param {import('../types.js').Row[]} rows @param {string[]} columns @param {number} [order]
   */
  static build(rows, columns, order = ORDER) {
    const tree = new BTree(order);
    rows.forEach((row, i) => {
      const key = columns.map((c) => row[c]);
      if (!key.some((v) => v === null)) tree.insert(key, i);
    });
    return tree;
  }

  /** Add one key → row number. @param {Key} key @param {number} row */
  insert(key, row) {
    this.size++;
    const split = this.insertInto(this.root, key, row);
    if (split) {
      // The root split: a new root sits above the two halves, and the tree grows one level.
      this.root = {
        id: `b${this.nextId++}`,
        leaf: false,
        keys: [split.key],
        children: [this.root, split.node],
      };
    }
  }

  /** Returns { key, node } when `node` had to split, so the parent can add the new right half. */
  insertInto(node, key, row) {
    if (node.leaf) {
      const i = node.keys.findIndex((k) => compareKeys(key, k, undefined, this.cmp) <= 0);
      const at = i === -1 ? node.keys.length : i;
      if (at < node.keys.length && compareKeys(key, node.keys[at], undefined, this.cmp) === 0) {
        node.rows[at].push(row); // same key again: one more row for it
        return null;
      }
      node.keys.splice(at, 0, key);
      node.rows.splice(at, 0, [row]);
      if (node.keys.length <= this.order) return null;
      // Too full: move the upper half to a new leaf on the right, and link it in.
      const right = this.leaf();
      const half = Math.ceil(node.keys.length / 2);
      right.keys = node.keys.splice(half);
      right.rows = node.rows.splice(half);
      right.next = node.next;
      node.next = right;
      return { key: right.keys[0], node: right };
    }

    const i = childIndex(node, key, key.length, false, this.cmp);
    const split = this.insertInto(node.children[i], key, row);
    if (!split) return null;
    node.keys.splice(i, 0, split.key);
    node.children.splice(i + 1, 0, split.node);
    if (node.keys.length <= this.order) return null;
    // Internal node too full: the middle key moves up to the parent.
    const half = Math.floor(node.keys.length / 2);
    const up = node.keys[half];
    /** @type {Internal} */
    const right = {
      id: `b${this.nextId++}`,
      leaf: false,
      keys: node.keys.splice(half + 1),
      children: node.children.splice(half + 1),
    };
    node.keys.splice(half);
    return { key: up, node: right };
  }

  /**
   * Rows whose leading column(s) fall in a range. `low`/`high` are key prefixes (or null for open).
   * Equality is a range from v to v.
   * @param {{ low: Key | null, high: Key | null, lowInclusive?: boolean, highInclusive?: boolean }} range
   * @returns {Lookup}
   */
  range({ low, high, lowInclusive = true, highInclusive = true }) {
    /** @type {Lookup} */
    const result = { rows: [], path: [], leaves: [] };
    // Walk down to the leaf where `low` would be (or the leftmost leaf for an open start).
    let node = this.root;
    result.path.push(node.id);
    while (!node.leaf) {
      const inner = /** @type {Internal} */ (node);
      node = inner.children[low ? childIndex(inner, low, low.length, true, this.cmp) : 0];
      result.path.push(node.id);
    }
    // Walk right along the leaves, collecting keys inside the range.
    for (let leaf = node; leaf; leaf = leaf.next) {
      result.leaves.push(leaf.id);
      for (let i = 0; i < leaf.keys.length; i++) {
        const key = leaf.keys[i];
        if (low) {
          const c = compareKeys(key, low, low.length, this.cmp);
          if (c < 0 || (c === 0 && !lowInclusive)) continue;
        }
        if (high) {
          const c = compareKeys(key, high, high.length, this.cmp);
          if (c > 0 || (c === 0 && !highInclusive)) return result;
        }
        result.rows.push(...leaf.rows[i]);
      }
    }
    return result;
  }

  /** The tree as plain data, for the index view. */
  toJSON() {
    const plain = (node) =>
      node.leaf
        ? { id: node.id, leaf: true, keys: node.keys, rows: node.rows, next: node.next?.id ?? null }
        : { id: node.id, leaf: false, keys: node.keys, children: node.children.map(plain) };
    return { order: this.order, size: this.size, root: plain(this.root) };
  }

  /** Levels from root to leaves. */
  height() {
    let h = 1;
    for (let node = this.root; !node.leaf; node = /** @type {Internal} */ (node).children[0]) h++;
    return h;
  }
}

/**
 * Which child of an internal node to follow for `key`.
 * With `leftmost`, ties go left, so a range start finds the first leaf that may hold it.
 */
function childIndex(node, key, length = key.length, leftmost = false, cmp = compare) {
  let i = 0;
  while (i < node.keys.length) {
    const c = compareKeys(key, node.keys[i], length, cmp);
    if (c < 0 || (leftmost && c === 0)) break;
    i++;
  }
  return i;
}
