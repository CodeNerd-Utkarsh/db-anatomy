// Plan tree (issue #25): layout of both engines' plans, and an explanation for every operator.
import { describe, expect, it } from 'vitest';
import { run as runDocument } from '../engine/document/execute.js';
import { run as runSql } from '../engine/relational/execute.js';
import { SAMPLES } from '../samples/index.js';
import { NODE, edgeWidth, layoutTree } from '../web/src/plan/layout.js';
import { OPERATOR_HELP } from '../web/src/plan/operators.js';

const library = SAMPLES.library();
const sqlPlan = (sql) => runSql(library.relational, sql).at(-1).plan;
const docPlan = (q) => runDocument({ ...SAMPLES.library().document, name: 'library' }, q).at(-1).plan;

const SQL = [
  'SELECT 1 + 1',
  'SELECT title FROM books WHERE year = 1999',
  'SELECT DISTINCT genre FROM books ORDER BY genre LIMIT 3',
  'SELECT m.name, COUNT(*) FROM members m JOIN loans l ON l.member_id = m.id GROUP BY m.name HAVING COUNT(*) > 2',
  'SELECT b.title, a.name FROM books b JOIN book_authors ba ON ba.book_id = b.id JOIN authors a ON a.id = ba.author_id',
];
const DOC = [
  'db.books.find({ genre: "Poetry" })',
  'db.books.find({ year: { $gte: 1990 } }, { title: 1 }).sort({ year: -1 }).skip(1).limit(2)',
  'db.loans.aggregate([{ $match: { member_id: 3 } }, { $lookup: { from: "books", localField: "book_id", foreignField: "_id", as: "b" } }, { $unwind: "$b" }, { $group: { _id: "$b.genre", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $project: { n: 1 } }, { $skip: 0 }, { $limit: 5 }])',
  'db.books.aggregate([{ $count: "n" }])',
];

/** Every node of a plan, depth first. */
const all = (plan) => [plan, ...plan.children.flatMap(all)];
const overlaps = (a, b) =>
  a.x < b.x + NODE.width && b.x < a.x + NODE.width && a.y < b.y + NODE.height && b.y < a.y + NODE.height;

describe.each([
  ['relational', SQL.map(sqlPlan)],
  ['document', DOC.map(docPlan)],
])('%s plans', (_, plans) => {
  it.each(plans.map((p, i) => [i, p]))(
    'plan %i: every node placed once, none overlapping, inside the canvas',
    (_i, plan) => {
      const layout = layoutTree(plan);
      expect(layout.nodes.map((p) => p.node.id).sort()).toEqual(
        all(plan)
          .map((n) => n.id)
          .sort(),
      );
      expect(layout.nodes[0].node).toBe(plan); // root first
      expect(layout.edges).toHaveLength(all(plan).length - 1);
      for (const [i, a] of layout.nodes.entries()) {
        expect(a.x + NODE.width).toBeLessThanOrEqual(layout.width);
        expect(a.y + NODE.height).toBeLessThanOrEqual(layout.height);
        for (const b of layout.nodes.slice(i + 1))
          expect(overlaps(a, b), `${a.node.id} vs ${b.node.id}`).toBe(false);
      }
      // children sit below their parent
      for (const { from, to } of layout.edges) expect(from.y).toBeGreaterThan(to.y);
    },
  );

  it('every operator has an explanation', () => {
    for (const plan of plans) for (const n of all(plan)) expect(OPERATOR_HELP[n.op], n.op).toBeTruthy();
  });
});

describe('layoutTree', () => {
  it('a chain is one straight column', () => {
    const layout = layoutTree(sqlPlan('SELECT title FROM books WHERE year > 1990 ORDER BY title'));
    expect(new Set(layout.nodes.map((p) => p.x)).size).toBe(1);
    expect(layout.width).toBe(NODE.width + 2 * NODE.pad);
  });

  it('a join puts its two inputs side by side, with the join centred over them', () => {
    const plan = sqlPlan('SELECT * FROM books b JOIN loans l ON l.book_id = b.id');
    const layout = layoutTree(plan);
    const join = layout.nodes.find((p) => /Join/.test(p.node.op));
    const [left, right] = join.node.children.map((c) => layout.nodes.find((p) => p.node === c));
    expect(left.y).toBe(right.y);
    expect(left.x).toBeLessThan(right.x);
    expect(join.x).toBe((left.x + right.x) / 2);
  });

  it('edge width grows with the rows, on a log scale, within bounds', () => {
    expect(edgeWidth(0)).toBe(1.5);
    expect(edgeWidth(10)).toBeLessThan(edgeWidth(1000));
    expect(edgeWidth(1e9)).toBe(7);
  });
});
