// Compare mode scenarios (FR-CMP-2, FR-CMP-3): the same task done the relational way and the
// document way, on the library sample (normalized tables in the workbook; embedded and
// referenced documents in the JSON folder). Each side is a list of queries run in order on a
// fresh copy, so a scenario can change data without touching your files.

/**
 * @typedef {{ query: string, say?: string }} CompareStep
 * @typedef {{ id: string, title: string, task: string,
 *             relational: { steps: CompareStep[], caption: string },
 *             document: { steps: CompareStep[], caption: string },
 *             note: string }} Scenario
 */

/** @type {Scenario[]} */
export const SCENARIOS = [
  {
    id: 'read-with-children',
    title: 'Read one entity with its children',
    task: 'Show book 9 with its authors (it has two).',
    relational: {
      caption: 'Three tables, joined: books, the book_authors junction, authors.',
      steps: [
        {
          query:
            'SELECT b.title, a.name AS author\nFROM books b\nJOIN book_authors ba ON ba.book_id = b.id\nJOIN authors a ON a.id = ba.author_id\nWHERE b.id = 9',
        },
      ],
    },
    document: {
      caption: 'One document: the authors are embedded in the book.',
      steps: [{ query: 'db.books.findOne({ _id: 9 })' }],
    },
    note: 'The table version assembles the book from three tables: it finds the book, scans the junction for its author ids, and looks each author up. The book’s title repeats on each result row, once per author. The document already holds its authors, so a single read returns the whole thing. Embedding pays off when the parts are always read together, at the price of keeping copies (see the next scenario).',
  },
  {
    id: 'update-anomaly',
    title: 'Update a value that appears in many places',
    task: 'Author 6 changes their name to “Zane M. Moreau”.',
    relational: {
      caption: 'The name lives in one row; every book reaches it through the junction.',
      steps: [
        { query: "UPDATE authors SET name = 'Zane M. Moreau' WHERE id = 6" },
        {
          say: 'Every book shows the new name: there was only one copy.',
          query:
            'SELECT b.title, a.name AS author\nFROM books b\nJOIN book_authors ba ON ba.book_id = b.id\nJOIN authors a ON a.id = ba.author_id\nWHERE a.id = 6',
        },
      ],
    },
    document: {
      caption: 'The name lives in the authors collection, and also in a copy inside each of their books.',
      steps: [
        { query: 'db.authors.updateOne({ _id: 6 }, { $set: { name: "Zane M. Moreau" } })' },
        {
          say: 'The copies embedded in books still say the old name.',
          query: 'db.books.find({ "authors._id": 6 }, { title: 1, authors: 1 })',
        },
      ],
    },
    note: 'This is an update anomaly. The normalized table stores the name once, so one row changes and every join sees it. The documents copied the name into each book, and updating the author leaves 5 stale copies behind. Nothing warns you. To fix it, every copy has to be rewritten too (in MongoDB, an updateMany with arrayFilters on books). Duplicate a value only if it rarely changes, or if a stale copy is acceptable.',
  },
  {
    id: 'optional-attribute',
    title: 'Add a new optional attribute',
    task: 'Record a phone number for member 1. No other member has one yet.',
    relational: {
      caption: 'A schema change first: the column must exist before any row can use it.',
      steps: [
        { query: 'ALTER TABLE members ADD COLUMN phone TEXT' },
        { query: "UPDATE members SET phone = '555-0101' WHERE id = 1" },
        {
          say: 'Every member now has a phone column, mostly NULL.',
          query: 'SELECT id, name, phone FROM members WHERE id <= 3',
        },
      ],
    },
    document: {
      caption: 'Just write it: the collection has no fixed schema.',
      steps: [
        { query: 'db.members.updateOne({ _id: 1 }, { $set: { phone: "555-0101" } })' },
        {
          say: 'Only member 1 has the field; the others simply don’t.',
          query: 'db.members.find({ _id: { $lte: 3 } }, { name: 1, phone: 1 })',
        },
      ],
    },
    note: 'Schema-on-write and schema-on-read. The table needs ALTER TABLE before any row can hold a phone, and the change reaches all 40 rows at once (each gets NULL). In exchange, every row has the same shape and the type is checked. The document store accepts the new field immediately, on one document. That’s flexible, but the knowledge of which documents have which fields moves into your code (the Shape view shows phone in 1 of 40 members).',
  },
];
