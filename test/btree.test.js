// B+ tree (issue #13): inserts, splits, lookups and ranges, checked against a plain sort.
import { describe, expect, it } from 'vitest';
import { BTree } from '../engine/relational/btree.js';

/** Every leaf from left to right, following the links. */
function leaves(tree) {
  let node = tree.root;
  while (!node.leaf) node = node.children[0];
  const out = [];
  for (; node; node = node.next) out.push(node);
  return out;
}

describe('BTree', () => {
  const values = Array.from({ length: 200 }, (_, i) => (i * 37) % 101); // 0..100, with repeats
  const rows = values.map((v) => ({ v }));
  const tree = BTree.build(rows, ['v']);

  it('keeps every key in order across linked leaves', () => {
    const keys = leaves(tree).flatMap((l) => l.keys.map((k) => k[0]));
    expect(keys).toEqual([...new Set(values)].sort((a, b) => a - b));
  });

  it('splits nodes so none holds more than ORDER keys, and grows in height', () => {
    const check = (node) => {
      expect(node.keys.length).toBeLessThanOrEqual(tree.order);
      if (!node.leaf) node.children.forEach(check);
    };
    check(tree.root);
    expect(tree.height()).toBeGreaterThanOrEqual(3);
    expect(tree.size).toBe(200);
  });

  it('equality lookup returns every row with the key and walks one path', () => {
    const result = tree.range({ low: [42], high: [42] });
    expect(result.rows.sort((a, b) => a - b)).toEqual(values.flatMap((v, i) => (v === 42 ? [i] : [])));
    expect(result.path.length).toBe(tree.height());
    expect(result.leaves.length).toBeLessThanOrEqual(2);
  });

  it.each([
    [{ low: [10], high: [20] }, (v) => v >= 10 && v <= 20],
    [{ low: [10], high: [20], lowInclusive: false, highInclusive: false }, (v) => v > 10 && v < 20],
    [{ low: null, high: [5] }, (v) => v <= 5],
    [{ low: [95], high: null }, (v) => v >= 95],
    [{ low: [200], high: null }, () => false],
  ])('range %j', (range, test) => {
    const expected = values.flatMap((v, i) => (test(v) ? [i] : [])).sort((a, b) => a - b);
    expect(tree.range(range).rows.sort((a, b) => a - b)).toEqual(expected);
  });

  it('skips NULL keys and supports text and compound keys', () => {
    const people = [
      { city: 'Northport', name: 'Ada' },
      { city: null, name: 'Bram' },
      { city: 'Eastvale', name: 'Cy' },
      { city: 'Northport', name: 'Dee' },
    ];
    const byCity = BTree.build(people, ['city']);
    expect(byCity.size).toBe(3);
    expect(byCity.range({ low: ['Northport'], high: ['Northport'] }).rows).toEqual([0, 3]);
    const compound = BTree.build(people, ['city', 'name']);
    expect(compound.range({ low: ['Northport'], high: ['Northport'] }).rows).toEqual([0, 3]); // prefix match
    expect(compound.range({ low: ['Northport', 'Dee'], high: ['Northport', 'Dee'] }).rows).toEqual([3]);
  });

  it('exports plain data for the index view', () => {
    const json = BTree.build([{ v: 1 }, { v: 2 }], ['v']).toJSON();
    expect(json).toEqual({
      order: 4,
      size: 2,
      root: { id: 'b1', leaf: true, keys: [[1], [2]], rows: [[0], [1]], next: null },
    });
  });
});
