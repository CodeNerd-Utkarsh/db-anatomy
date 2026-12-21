// A syntax error that says where it happened and what to try (FR-REL-9).

export class SqlSyntaxError extends Error {
  /**
   * @param {string} message  what went wrong, e.g. "Expected FROM but found WHERE"
   * @param {{ line: number, col: number, offset: number }} pos  where (1-based line and column)
   * @param {string} [hint]   a suggestion, e.g. "Did you mean FROM?"
   */
  constructor(message, pos, hint) {
    super(`${message} (line ${pos.line}, column ${pos.col})`);
    this.name = 'SqlSyntaxError';
    this.reason = message;
    this.line = pos.line;
    this.col = pos.col;
    this.offset = pos.offset;
    this.hint = hint;
  }
}

/**
 * An error while running a statement: a constraint was violated, a table doesn't exist, …
 * It names what went wrong (constraint, table, row) so the UI can highlight it (FR-REL-7).
 */
export class SqlError extends Error {
  /**
   * `row` is the index into table.rows (0-based) of the offending row.
   * @param {string} message
   * @param {{
   *   code: 'no-table' | 'no-column' | 'exists' | 'constraint' | 'type' | 'invalid' | 'unsupported' | 'transaction' | 'aborted',
   *   pos?: { line: number, col: number, offset: number },
   *   table?: string,
   *   column?: string,
   *   row?: number,
   *   constraint?: 'PRIMARY KEY' | 'UNIQUE' | 'NOT NULL' | 'FOREIGN KEY' | 'TYPE',
   *   hint?: string,
   * }} details
   */
  constructor(message, details) {
    super(message);
    this.name = 'SqlError';
    Object.assign(this, details);
  }
}
