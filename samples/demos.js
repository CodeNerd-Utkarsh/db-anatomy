// Scripted demos: a sequence of queries to run in order, each with what should happen.
// Lessons (M5) replay them step by step; test/document-atomicity.test.js checks every outcome.
//
// Each step: say: what to notice; query: what to run; expect: the outcome (for the test and the lesson):
//   ok: it succeeds, or error: a message it fails with (a RegExp source);
//   check: a read whose result is compared with `result`.

/**
 * @typedef {{ say: string, query: string, expect: { ok?: true, error?: string, kept?: number } }
 *   | { say: string, check: string, result: unknown }} DemoStep
 * @typedef {{ id: string, title: string, model: 'relational' | 'document', database: string, steps: DemoStep[] }} Demo
 */

/** @type {Demo[]} */
export const DEMOS = [
  {
    id: 'document-atomicity',
    title: 'One document is atomic; many documents are not (until a transaction)',
    model: 'document',
    database: 'library',
    steps: [
      {
        say: 'A single-document update is all or nothing. $inc on a text field fails, so the $set beside it does not happen either.',
        query: 'db.books.updateOne({ _id: 1 }, { $set: { pages: 999 }, $inc: { title: 1 } })',
        expect: { error: '\\$inc' },
      },
      {
        say: 'Book 1 still has its old page count.',
        check: 'db.books.findOne({ _id: 1 }, { pages: 1 })',
        result: { _id: 1, pages: 610 },
      },
      {
        say: 'A write over many documents is not atomic. isbn is unique, so giving books 1–3 the same isbn fails on book 2… after book 1 has already changed.',
        query: 'db.books.updateMany({ _id: { $lte: 3 } }, { $set: { isbn: "000-DEMO" } })',
        expect: { error: 'duplicate|unique', kept: 1 },
      },
      {
        say: 'Book 1 kept the new isbn: half the write happened.',
        check: 'db.books.countDocuments({ isbn: "000-DEMO" })',
        result: 1,
      },
      {
        say: 'Put it back, then try the same write inside a transaction.',
        query: 'db.books.updateOne({ _id: 1 }, { $set: { isbn: "978-0-100000-00-0" } })',
        expect: { ok: true },
      },
      {
        say: 'Start a transaction on the session.',
        query: 'session.startTransaction()',
        expect: { ok: true },
      },
      {
        say: 'The same write fails the same way, and this time the error aborts the whole transaction.',
        query: 'db.books.updateMany({ _id: { $lte: 3 } }, { $set: { isbn: "000-DEMO" } })',
        expect: { error: 'duplicate|unique' },
      },
      {
        say: 'An aborted transaction cannot commit.',
        query: 'session.commitTransaction()',
        expect: { error: 'aborted' },
      },
      {
        say: 'End it. Nothing it wrote is kept.',
        query: 'session.abortTransaction()',
        expect: { ok: true },
      },
      {
        say: 'No book has the demo isbn: the transaction made the multi-document write all or nothing.',
        check: 'db.books.countDocuments({ isbn: "000-DEMO" })',
        result: 0,
      },
    ],
  },
];
