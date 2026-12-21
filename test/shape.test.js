// Inferred shape (issue #22) of a deliberately inconsistent collection, and of the samples.
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shapeOf, typeOf } from '../engine/document/shape.js';
import { SAMPLES } from '../samples/index.js';
import { createApp } from '../server/app.js';
import { sampleDir } from './fixtures.js';

// Ten "people", written over the years by different versions of an app.
const PEOPLE = [
  { _id: 1, name: 'Ada', age: 36, joined: '2020-01-05', address: { city: 'London' }, tags: ['math'] },
  {
    _id: 2,
    name: 'Alan',
    age: '41',
    joined: '2021-03-01T10:00:00Z',
    address: { city: 'Wilmslow', zip: 'SK9' },
    tags: [],
  },
  { _id: 3, name: 'Grace', age: null, address: 'Arlington', tags: ['navy', 7] },
  { _id: 4, name: 'Edsger', age: 72, joined: 'soon', tags: [{ label: 'go-to', weight: 1 }] },
  { _id: 5, fullName: 'Barbara Liskov', age: 85, active: true },
  { _id: 6, name: 'Ken', age: 81, active: 'yes' },
  { _id: 7, name: 'Dennis', age: 70 },
  { _id: 8, name: 'Margaret', age: 87, address: { city: 'Boston', geo: { lat: 42.3 } } },
  { _id: 9, name: 'Linus', age: 55, tags: ['kernel', 'git'] },
  { _id: 'ten', name: 'Radia' },
];

describe('shapeOf', () => {
  const shape = shapeOf(PEOPLE);
  const field = (path) => shape.fields.find((f) => f.path === path);

  it('counts the documents', () => {
    expect(shape.documents).toBe(10);
  });

  it.each([
    // path, types (documents per type), present, percent, mixed
    ['_id', { number: 9, string: 1 }, 10, 100, true],
    ['name', { string: 9 }, 9, 90, false],
    ['fullName', { string: 1 }, 1, 10, false],
    ['age', { number: 7, string: 1, null: 1 }, 9, 90, true],
    ['joined', { date: 2, string: 1 }, 3, 30, true],
    ['address', { object: 3, string: 1 }, 4, 40, true],
    ['address.city', { string: 3 }, 3, 30, false],
    ['address.zip', { string: 1 }, 1, 10, false],
    ['address.geo.lat', { number: 1 }, 1, 10, false],
    ['tags', { array: 5 }, 5, 50, false],
    ['tags[]', { string: 3, number: 1, object: 1 }, 4, 40, true],
    ['tags[].label', { string: 1 }, 1, 10, false],
    ['active', { boolean: 1, string: 1 }, 2, 20, true],
  ])('%s', (path, types, present, percent, mixed) => {
    expect(field(path)).toEqual({ path, types, present, percent, mixed });
  });

  it('lists paths in the order they are first seen', () => {
    expect(shape.fields.map((f) => f.path).slice(0, 6)).toEqual([
      '_id',
      'name',
      'age',
      'joined',
      'address',
      'address.city',
    ]);
  });

  it('null alone does not make a field mixed', () => {
    expect(shapeOf([{ a: 1 }, { a: null }]).fields[0].mixed).toBe(false);
  });

  it('an empty collection has no fields', () => {
    expect(shapeOf([])).toEqual({ documents: 0, fields: [] });
  });

  it.each([
    ['2024-05-01', 'date'],
    ['2024-05-01T10:00:00.000Z', 'date'],
    ['2024-13-45', 'string'],
    ['May 1', 'string'],
    [3.5, 'number'],
    [false, 'boolean'],
  ])('typeOf(%j) = %s', (value, type) => {
    expect(typeOf(value)).toBe(type);
  });
});

describe('the samples are consistent where they should be', () => {
  it('Library books: core fields in every document with one type; tags and series are optional', () => {
    const { books } = SAMPLES.library().document.collections;
    const shape = shapeOf(books);
    const field = (path) => shape.fields.find((f) => f.path === path);
    for (const path of ['_id', 'title', 'year', 'genre', 'isbn', 'pages', 'authors', 'authors[].name']) {
      expect(field(path), path).toMatchObject({ percent: 100, mixed: false });
    }
    for (const path of ['tags', 'series']) expect(field(path).percent, path).toBeLessThan(100);
    expect(shape.fields.every((f) => !f.mixed)).toBe(true);
  });

  it('Library members: address is optional (that is the point of the sample)', () => {
    const { members } = SAMPLES.library().document.collections;
    const address = shapeOf(members).fields.find((f) => f.path === 'address');
    expect(address.percent).toBeLessThan(100);
    expect(address.present).toBe(members.filter((m) => 'address' in m).length);
  });
});

describe('GET /api/document/:name/shape', () => {
  let dir;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'db-anatomy-'));
    await cp(await sampleDir(), dir, { recursive: true });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('returns a shape per collection', async () => {
    const body = await (await createApp({ dataDir: dir }).request('/api/document/shop/shape')).json();
    expect(Object.keys(body.collections).sort()).toEqual(['customers', 'orders', 'products']);
    expect(body.collections.orders.fields.map((f) => f.path)).toContain('items[].qty');
  });
});
