// Errors for the document engine. Same shape as the SQL ones, so the server and UI treat them alike.

/** A query that can't be read: says where (line, column) and, when it can, what to try instead. */
export class QuerySyntaxError extends Error {
  /**
   * @param {string} message
   * @param {{ line: number, col: number, offset: number }} pos
   * @param {string} [hint]
   */
  constructor(message, pos, hint) {
    super(`${message} (line ${pos.line}, column ${pos.col})`);
    this.name = 'QuerySyntaxError';
    this.reason = message;
    this.line = pos.line;
    this.col = pos.col;
    this.offset = pos.offset;
    this.hint = hint;
  }
}

/**
 * An error while running an operation: a duplicate key, $inc on text, … For writes over many
 * documents, `completed` lists the changes made before it (they are kept, as in MongoDB).
 */
export class DocError extends Error {
  /**
   * @param {string} message
   * @param {{ code: string, pos?: { line: number, col: number, offset: number }, hint?: string, collection?: string }} details
   */
  constructor(message, { code, pos, hint, collection }) {
    super(message);
    this.name = 'DocError';
    this.code = code;
    this.pos = pos;
    this.hint = hint;
    this.collection = collection;
    /** @type {import('./writes.js').Change[] | undefined} */
    this.completed = undefined;
    /** Set by run(): did anything change before the error (so the caller should save)? */
    this.changed = false;
    /** Set by run(): results of the operations that finished before this one. @type {any[]} */
    this.results = [];
    /** Set by the server when it saved the partial changes. @type {number | undefined} */
    this.version = undefined;
  }
}
