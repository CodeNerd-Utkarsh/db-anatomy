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
