// Library: the main dataset, modeled BOTH ways for compare mode (FR-CMP-1).
// Relational: normalized tables with a junction table for the many-to-many books ↔ authors.
// Document: books embed copies of their authors' names; loans reference books and members by _id.

/** @import { RelationalDatabase, DocumentDatabase, Doc } from '../../engine/types.js' */
import { addDays, CITIES, createRandom, emailFor, personName } from './random.js';

const GENRES = ['Fiction', 'Mystery', 'Science', 'History', 'Fantasy', 'Poetry', 'Biography'];
const COUNTRIES = ['Norland', 'Estmark', 'Sudova', 'Westria', 'Avalon Isles'];
const TITLE_A = [
  'The Silent',
  'A Brief',
  'Beyond the',
  'The Last',
  'Under the',
  'The Hidden',
  'Notes on the',
];
const TITLE_B = [
  'Harbour',
  'Algorithm',
  'Garden',
  'Lighthouse',
  'Archive',
  'River',
  'Orchard',
  'Equation',
  'Map',
];

export function buildLibrary() {
  const random = createRandom(4);

  const authors = Array.from({ length: 25 }, (_, i) => ({
    id: i + 1,
    name: personName(random),
    country: random.pick(COUNTRIES),
    born: random.int(1920, 1995),
  }));

  const books = Array.from({ length: 60 }, (_, i) => ({
    id: i + 1,
    title: `${random.pick(TITLE_A)} ${random.pick(TITLE_B)}${random.chance(0.3) ? ` ${random.int(2, 4)}` : ''}`,
    year: random.int(1950, 2025),
    genre: random.pick(GENRES),
    isbn: `978-0-${String(100000 + i * 7919).slice(0, 6)}-${String(i).padStart(2, '0')}-${i % 10}`,
    pages: random.int(90, 820),
  }));

  // Each book has 1–2 authors (many-to-many through book_authors).
  const bookAuthors = books.flatMap((book) =>
    random.sample(authors, random.chance(0.3) ? 2 : 1).map((a) => ({ book_id: book.id, author_id: a.id })),
  );

  const members = Array.from({ length: 40 }, (_, i) => {
    const name = personName(random);
    return {
      id: i + 1,
      name,
      email: emailFor(name, i + 1),
      city: random.chance(0.85) ? random.pick(CITIES) : null, // some members never gave a city
      joined: random.date('2015-01-01', '2026-06-30'),
      active: random.chance(0.85),
    };
  });

  const loans = Array.from({ length: 150 }, (_, i) => {
    const loaned = random.date('2024-01-01', '2026-11-30');
    return {
      id: i + 1,
      book_id: random.pick(books).id,
      member_id: random.pick(members).id,
      loaned,
      due: addDays(loaned, 21),
      returned: random.chance(0.8) ? addDays(loaned, random.int(1, 30)) : null, // null = still out
    };
  });

  /** @type {RelationalDatabase} */
  const relational = {
    name: 'library',
    tables: [
      {
        name: 'authors',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'name', type: 'TEXT', notNull: true },
          { name: 'country', type: 'TEXT' },
          { name: 'born', type: 'INTEGER' },
        ],
        rows: authors,
      },
      {
        name: 'books',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'title', type: 'TEXT', notNull: true },
          { name: 'year', type: 'INTEGER' },
          { name: 'genre', type: 'TEXT' },
          { name: 'isbn', type: 'TEXT', unique: true, notNull: true },
          { name: 'pages', type: 'INTEGER' },
        ],
        rows: books,
      },
      {
        name: 'book_authors',
        columns: [
          { name: 'book_id', type: 'INTEGER', pk: true, fk: { table: 'books', column: 'id' } },
          { name: 'author_id', type: 'INTEGER', pk: true, fk: { table: 'authors', column: 'id' } },
        ],
        rows: bookAuthors,
      },
      {
        name: 'members',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'name', type: 'TEXT', notNull: true },
          { name: 'email', type: 'TEXT', unique: true, notNull: true },
          { name: 'city', type: 'TEXT' },
          { name: 'joined', type: 'DATE', notNull: true },
          { name: 'active', type: 'BOOLEAN', notNull: true, default: true },
        ],
        rows: members,
      },
      {
        name: 'loans',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'book_id', type: 'INTEGER', notNull: true, fk: { table: 'books', column: 'id' } },
          { name: 'member_id', type: 'INTEGER', notNull: true, fk: { table: 'members', column: 'id' } },
          { name: 'loaned', type: 'DATE', notNull: true },
          { name: 'due', type: 'DATE', notNull: true },
          { name: 'returned', type: 'DATE' },
        ],
        rows: loans,
      },
    ],
    indexes: [
      { name: 'idx_books_year', table: 'books', columns: ['year'], unique: false },
      { name: 'ux_books_isbn', table: 'books', columns: ['isbn'], unique: true },
      { name: 'idx_loans_member', table: 'loans', columns: ['member_id'], unique: false },
    ],
  };

  // The same library as documents. Shapes vary on purpose (schema-on-read).
  const authorById = new Map(authors.map((a) => [a.id, a]));

  /** @type {DocumentDatabase} */
  const document = {
    name: 'library',
    collections: {
      authors: authors.map(({ id, ...rest }) => ({ _id: id, ...rest })),

      books: books.map(({ id, ...rest }) => {
        /** @type {Doc} */
        const doc = {
          _id: id,
          ...rest,
          // Embedded copies of author names: one read gets everything, but renaming an
          // author means updating every book that copied the name (an update anomaly).
          authors: bookAuthors
            .filter((ba) => ba.book_id === id)
            .map((ba) => ({ _id: ba.author_id, name: authorById.get(ba.author_id).name })),
        };
        if (id % 7 === 0) doc.series = { name: 'The Harbour Cycle', number: id / 7 };
        if (id % 5 === 0) doc.tags = ['staff pick', rest.genre.toLowerCase()];
        return doc;
      }),

      members: members.map(({ id, city, ...rest }) => {
        /** @type {Doc} */
        const doc = { _id: id, ...rest };
        if (city) doc.address = { city }; // missing entirely when unknown, rather than null
        if (id % 6 === 0) doc.phone = `+00 555 01${String(id).padStart(2, '0')}`;
        return doc;
      }),

      // References by _id, like foreign keys, but nothing enforces them.
      loans: loans.map(({ id, ...rest }) => ({ _id: id, ...rest })),
    },
    meta: {
      indexes: [
        { collection: 'books', fields: ['year'], unique: false },
        { collection: 'books', fields: ['isbn'], unique: true },
        { collection: 'loans', fields: ['member_id'], unique: false },
      ],
      validators: {},
    },
  };

  return { relational, document };
}
