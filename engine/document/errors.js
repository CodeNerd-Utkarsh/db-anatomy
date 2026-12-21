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
