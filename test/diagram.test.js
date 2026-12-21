// Relationship diagrams (issue #28): inferred document relations, and a readable layout for every sample.
import { describe, expect, it } from 'vitest';
import { relationsOf, targetFor, valuesAt } from '../engine/document/relations.js';
import { SAMPLES } from '../samples/index.js';
import { layoutDiagram, rowY } from '../web/src/diagram/layout.js';
import { documentModel, relationalModel } from '../web/src/diagram/model.js';

describe('relationsOf (documents)', () => {
  it.each([
    [
      'library',
      ['books.authors[]._id → authors (many)', 'loans.book_id → books', 'loans.member_id → members'],
      ['books.authors[] array', 'books.series object', 'members.address object'],
    ],
    [
      'shop',
      ['orders.customer_id → customers', 'orders.items[].product_id → products (many)'],
      ['customers.address object', 'orders.items[] array'],
    ],
    ['school', ['students.enrollments[].course_id → courses (many)'], ['students.enrollments[] array']],
  ])('%s', (name, references, embedded) => {
    const r = relationsOf(SAMPLES[name]().document.collections);
    expect(r.references.map((x) => `${x.from}.${x.path} → ${x.to}${x.many ? ' (many)' : ''}`)).toEqual(
      references,
    );
    expect(r.embedded.map((e) => `${e.collection}.${e.path} ${e.kind}`)).toEqual(embedded);
    for (const ref of r.references) expect(ref.matched).toBe(ref.total); // the samples are consistent
  });

  it('a name alone is not enough: the values must be real _ids', () => {
    const r = relationsOf({
      users: [{ _id: 1 }, { _id: 2 }],
      posts: [
        { _id: 1, user_id: 1 },
        { _id: 2, user_id: 99 }, // 1 of 2 matches: 50% < 90%
      ],
    });
    expect(r.references).toEqual([]);
  });

  it('nor are matching values without a name pointing there', () => {
    const r = relationsOf({
      users: [{ _id: 1 }, { _id: 2 }],
      posts: [
        { _id: 1, author: 1 },
        { _id: 2, author: 2 },
      ],
    });
    expect(r.references).toEqual([]);
  });

  it.each([
    ['member_id', 'members'],
    ['memberId', 'members'],
    ['tag_ids', 'tags'],
    ['category_id', 'categories'],
    ['authors._id', 'authors'],
    ['manager_id', null],
    ['title', null],
    ['address.city', null],
    ['_id', null],
  ])('targetFor(%s) = %s', (path, target) => {
    expect(targetFor(path, ['members', 'tags', 'categories', 'authors', 'cities'])).toBe(target);
  });

  it('valuesAt steps into arrays', () => {
    const doc = { items: [{ p: 1 }, { p: 2 }, { q: 3 }], a: { b: 5 } };
    expect(valuesAt(doc, 'items[].p')).toEqual([1, 2]);
    expect(valuesAt(doc, 'a.b')).toEqual([5]);
    expect(valuesAt(doc, 'missing.x')).toEqual([]);
  });
});

const overlaps = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe.each(Object.keys(SAMPLES))('%s sample: readable layout', (name) => {
  const sample = SAMPLES[name]();
  describe.each([
    ['relational', relationalModel(sample.relational)],
    ['document', documentModel(sample.document.collections)],
  ])('%s', (_model, model) => {
    const layout = layoutDiagram(model);
    const boxes = [...layout.positions.entries()];

    it('every box is placed, inside the canvas, without overlaps', () => {
      expect(boxes).toHaveLength(model.boxes.length);
      for (const [i, [id, a]] of boxes.entries()) {
        expect(a.x + a.width, id).toBeLessThanOrEqual(layout.width);
        expect(a.y + a.height, id).toBeLessThanOrEqual(layout.height);
        for (const [other, b] of boxes.slice(i + 1)) expect(overlaps(a, b), `${id} vs ${other}`).toBe(false);
      }
    });

    it('every link joins real rows and points left, towards what it references', () => {
      expect(model.links.length).toBeGreaterThan(0);
      for (const link of model.links) {
        const from = model.boxes.find((b) => b.id === link.from.box);
        const to = model.boxes.find((b) => b.id === link.to.box);
        expect(
          from.rows.some((r) => r.key === link.from.row),
          `${link.from.box}.${link.from.row}`,
        ).toBe(true);
        expect(
          to.rows.some((r) => r.key === link.to.row),
          `${link.to.box}.${link.to.row}`,
        ).toBe(true);
        expect(layout.positions.get(link.from.box).x).toBeGreaterThan(layout.positions.get(link.to.box).x);
      }
    });

    it('no link jumps a column (it would run behind the boxes in between)', () => {
      const step = (layout.positions.get(model.boxes[0].id).width ?? 0) + 90;
      for (const l of model.links) {
        if (l.from.box === l.to.box) continue;
        const gap = layout.positions.get(l.from.box).x - layout.positions.get(l.to.box).x;
        expect(gap, `${l.from.box} → ${l.to.box}`).toBe(step);
      }
    });

    it('links cross at most once', () => {
      // library's ER has one crossing no order can avoid: books is shared by book_authors and
      // loans, and book_authors lists book_id above author_id.
      expect(layout.crossings).toBeLessThanOrEqual(1);
    });
  });
});

describe('documentModel rows', () => {
  it('embedded fields sit indented under their parent; arrays of objects are marked', () => {
    const model = documentModel(SAMPLES.shop().document.collections);
    const orders = model.boxes.find((b) => b.id === 'orders');
    const items = orders.rows.findIndex((r) => r.key === 'items');
    expect(orders.rows[items]).toMatchObject({
      label: 'items[ ]',
      type: 'array · object',
      embedded: 'array',
      depth: 0,
    });
    expect(orders.rows[items + 1]).toMatchObject({ key: 'items.product_id', depth: 1 });
    expect(model.links).toContainEqual({
      from: { box: 'orders', row: 'items.product_id' },
      to: { box: 'products', row: '_id' },
      kind: 'ref',
      many: true,
    });
  });
});
