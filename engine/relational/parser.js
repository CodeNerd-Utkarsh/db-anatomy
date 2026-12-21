// Step 2 of reading SQL: turn tokens into an AST (see ast.js), by recursive descent.
//
// "Recursive descent" means one function per grammar rule, calling each other the way the
// grammar nests. For expressions, each precedence level is a function that calls the next
// tighter one:
//
//   parseOr → parseAnd → parseNot → parseComparison → parseAdditive → parseMultiplicative
//           → parseUnary → parsePrimary
//
// so  a OR b AND c  groups as  a OR (b AND c), and  1 + 2 * 3  as  1 + (2 * 3).
//
// The supported subset is FR-REL-1…6 plus EXPLAIN and BEGIN/COMMIT/ROLLBACK.

/** @import * as AST from './ast.js' */
/** @import { Token, Pos } from './tokenizer.js' */
import { editDistance } from './catalog.js';
import { SqlSyntaxError } from './errors.js';
import { tokenize } from './tokenizer.js';

// Words that can't be used as bare names or aliases (quote them to use them: "order").
const RESERVED = new Set(
  (
    'SELECT FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET JOIN INNER LEFT RIGHT FULL CROSS OUTER ON AS AND OR NOT IN LIKE ' +
    'BETWEEN IS NULL TRUE FALSE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP INDEX UNIQUE PRIMARY ' +
    'KEY FOREIGN REFERENCES DEFAULT DISTINCT ASC DESC EXPLAIN BEGIN COMMIT ROLLBACK IF EXISTS ALTER'
  ).split(' '),
);

const TYPES = {
  INTEGER: 'INTEGER',
  INT: 'INTEGER',
  REAL: 'REAL',
  TEXT: 'TEXT',
  BOOLEAN: 'BOOLEAN',
  BOOL: 'BOOLEAN',
  DATE: 'DATE',
};
// Types people often reach for, and what to use here instead.
const TYPE_HINTS = {
  VARCHAR: 'TEXT',
  CHAR: 'TEXT',
  STRING: 'TEXT',
  FLOAT: 'REAL',
  DOUBLE: 'REAL',
  DECIMAL: 'REAL',
  NUMERIC: 'REAL',
  BIGINT: 'INTEGER',
  SMALLINT: 'INTEGER',
  DATETIME: 'DATE',
  TIMESTAMP: 'DATE',
};

const AGGREGATES = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);
const SCALAR_FUNCTIONS = new Set(['LOWER', 'UPPER', 'LENGTH', 'ABS', 'ROUND', 'COALESCE']);
const STATEMENT_STARTS = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
  'DROP',
  'ALTER',
  'EXPLAIN',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
];

/**
 * Parse one or more statements separated by semicolons.
 * @param {string} sql
 * @returns {AST.Statement[]}
 * @throws {SqlSyntaxError}
 */
export function parse(sql) {
  return new Parser(tokenize(sql)).parseScript();
}

/**
 * Parse exactly one statement (a trailing semicolon is fine).
 * @param {string} sql
 * @returns {AST.Statement}
 */
export function parseStatement(sql) {
  const statements = parse(sql);
  if (statements.length !== 1) {
    throw new SqlSyntaxError(`Expected one statement but found ${statements.length}`, {
      line: 1,
      col: 1,
      offset: 0,
    });
  }
  return statements[0];
}

class Parser {
  /** @param {Token[]} tokens */
  constructor(tokens) {
    this.tokens = tokens;
    this.i = 0;
  }

  // ── Token helpers ──────────────────────────────────────────────

  /** The current token (offset 0) or one further ahead. */
  peek(offset = 0) {
    return this.tokens[Math.min(this.i + offset, this.tokens.length - 1)];
  }

  next() {
    const token = this.peek();
    if (token.type !== 'eof') this.i++;
    return token;
  }

  /** Is the current token this keyword? (case-insensitive) */
  isKeyword(word, offset = 0) {
    const t = this.peek(offset);
    return t.type === 'word' && t.value.toUpperCase() === word;
  }

  isOp(op, offset = 0) {
    const t = this.peek(offset);
    return t.type === 'op' && t.value === op;
  }

  /** Consume the keyword if it is next; tell whether it was. */
  acceptKeyword(word) {
    if (!this.isKeyword(word)) return false;
    this.next();
    return true;
  }

  acceptOp(op) {
    if (!this.isOp(op)) return false;
    this.next();
    return true;
  }

  expectKeyword(word, hint) {
    if (!this.acceptKeyword(word)) this.fail(`Expected ${word}`, hint ?? this.typoHint(word));
  }

  expectOp(op, hint) {
    if (!this.acceptOp(op)) this.fail(`Expected "${op}"`, hint);
  }

  /** Describe a token for error messages. */
  describe(token) {
    if (token.type === 'eof') return 'the end of the query';
    if (token.type === 'string') return `the text '${token.value}'`;
    return `"${token.value}"`;
  }

  /** Throw a syntax error at the current token. @returns {never} */
  fail(message, hint) {
    const token = this.peek();
    throw new SqlSyntaxError(`${message} but found ${this.describe(token)}`, token.pos, hint);
  }

  /** If the current word looks like a misspelling of `word`, suggest it. */
  typoHint(word) {
    const t = this.peek();
    if (
      t.type === 'word' &&
      t.value.toUpperCase() !== word &&
      editDistance(t.value.toUpperCase(), word) <= 2
    ) {
      return `Did you mean ${word}?`;
    }
    return undefined;
  }

  /** A table, column or alias name: a non-reserved word, or anything in double quotes. */
  identifier(what = 'a name') {
    const t = this.peek();
    if (t.type === 'quoted') return this.next().value;
    if (t.type === 'word' && !RESERVED.has(t.value.toUpperCase())) return this.next().value;
    if (t.type === 'word') {
      this.fail(
        `Expected ${what}`,
        `${t.value.toUpperCase()} is a keyword. To use it as a name, quote it: "${t.value}"`,
      );
    }
    this.fail(`Expected ${what}`);
  }

  /** a, b, c  inside parentheses */
  identifierList(what) {
    this.expectOp('(');
    const names = [this.identifier(what)];
    while (this.acceptOp(',')) names.push(this.identifier(what));
    this.expectOp(')', 'Close the list with ")"');
    return names;
  }

  // ── Statements ────────────────────────────────────────────────

  /** @returns {AST.Statement[]} */
  parseScript() {
    const statements = [];
    while (this.peek().type !== 'eof') {
      if (this.acceptOp(';')) continue; // empty statements are fine
      statements.push(this.parseStatement());
      if (this.peek().type !== 'eof' && !this.acceptOp(';')) {
        const t = this.peek();
        const startsNew = t.type === 'word' && STATEMENT_STARTS.includes(t.value.toUpperCase());
        this.fail(
          'Expected the end of the statement',
          startsNew
            ? 'Separate statements with a semicolon (;)'
            : 'Check for a missing comma or operator just before this',
        );
      }
    }
    return statements;
  }

  /** @returns {AST.Statement} */
  parseStatement() {
    const t = this.peek();
    const word = t.type === 'word' ? t.value.toUpperCase() : '';
    switch (word) {
      case 'SELECT':
        return this.parseSelect();
      case 'INSERT':
        return this.parseInsert();
      case 'UPDATE':
        return this.parseUpdate();
      case 'DELETE':
        return this.parseDelete();
      case 'CREATE':
        return this.isKeyword('TABLE', 1) ? this.parseCreateTable() : this.parseCreateIndex();
      case 'DROP':
        return this.parseDrop();
      case 'ALTER':
        return this.parseAlter();
      case 'EXPLAIN':
        return this.parseExplain();
      case 'BEGIN':
      case 'COMMIT':
      case 'ROLLBACK':
        this.next();
        if (word === 'BEGIN') this.acceptKeyword('TRANSACTION');
        return { type: /** @type {'begin' | 'commit' | 'rollback'} */ (word.toLowerCase()), pos: t.pos };
      default: {
        const guess =
          t.type === 'word' ? STATEMENT_STARTS.find((s) => editDistance(word, s) <= 2) : undefined;
        this.fail(
          'Expected a statement (SELECT, INSERT, UPDATE, DELETE, CREATE, DROP…)',
          guess ? `Did you mean ${guess}?` : undefined,
        );
      }
    }
  }

  /** @returns {AST.Select} */
  parseSelect() {
    const pos = this.next().pos; // SELECT
    const distinct = this.acceptKeyword('DISTINCT');
    if (!distinct) this.acceptKeyword('ALL');

    const columns = [this.parseSelectItem()];
    while (this.acceptOp(',')) columns.push(this.parseSelectItem());

    /** @type {AST.Select} */
    const select = {
      type: 'select',
      distinct,
      columns,
      from: null,
      joins: [],
      where: null,
      groupBy: [],
      having: null,
      orderBy: [],
      limit: null,
      offset: null,
      pos,
    };

    if (this.acceptKeyword('FROM')) {
      select.from = this.parseTableRef();
      for (;;) {
        const joinPos = this.peek().pos;
        let kind = null;
        if (this.acceptKeyword('JOIN')) kind = 'INNER';
        else if (this.isKeyword('INNER')) {
          this.next();
          this.expectKeyword('JOIN');
          kind = 'INNER';
        } else if (this.isKeyword('LEFT')) {
          this.next();
          this.acceptKeyword('OUTER');
          this.expectKeyword('JOIN');
          kind = 'LEFT';
        } else if (this.isKeyword('RIGHT') || this.isKeyword('FULL') || this.isKeyword('CROSS')) {
          this.fail(
            'Unsupported join',
            'Only INNER JOIN and LEFT JOIN are supported. A RIGHT JOIN is a LEFT JOIN with the tables swapped',
          );
        }
        if (!kind) break;
        const table = this.parseTableRef();
        this.expectKeyword('ON', 'A join needs a condition: JOIN t ON a.id = t.a_id');
        select.joins.push({ kind, table, on: this.parseExpr(), pos: joinPos });
      }
    } else if (
      this.isOp(',') ||
      (this.peek().type === 'word' && !RESERVED.has(this.peek().value.toUpperCase()))
    ) {
      this.fail('Expected FROM or the end of the select list', 'Did you forget a comma between columns?');
    }

    if (this.acceptKeyword('WHERE')) select.where = this.parseExpr();
    if (this.isKeyword('GROUP')) {
      this.next();
      this.expectKeyword('BY', 'Write GROUP BY');
      select.groupBy = [this.parseExpr()];
      while (this.acceptOp(',')) select.groupBy.push(this.parseExpr());
    }
    if (this.acceptKeyword('HAVING')) select.having = this.parseExpr();
    if (this.isKeyword('ORDER')) {
      this.next();
      this.expectKeyword('BY', 'Write ORDER BY');
      select.orderBy = [this.parseOrderItem()];
      while (this.acceptOp(',')) select.orderBy.push(this.parseOrderItem());
    }
    if (this.acceptKeyword('LIMIT')) {
      select.limit = this.parseCount('LIMIT');
      if (this.acceptKeyword('OFFSET')) select.offset = this.parseCount('OFFSET');
    } else if (this.acceptKeyword('OFFSET')) {
      select.offset = this.parseCount('OFFSET');
    }
    if (this.isKeyword('WHERE'))
      this.fail('WHERE is in the wrong place', 'WHERE comes before GROUP BY, ORDER BY and LIMIT');
    return select;
  }

  /** @returns {AST.SelectItem} */
  parseSelectItem() {
    const t = this.peek();
    if (this.acceptOp('*')) return { expr: { type: 'star', pos: t.pos } };
    // t.*
    if ((t.type === 'word' || t.type === 'quoted') && this.isOp('.', 1) && this.isOp('*', 2)) {
      const table = this.identifier();
      this.next();
      this.next();
      return { expr: { type: 'star', table, pos: t.pos } };
    }
    if (this.isKeyword('FROM'))
      this.fail('Expected a column', 'List what to select, or use * for every column');
    const expr = this.parseExpr();
    const alias = this.parseAlias();
    return alias ? { expr, alias } : { expr };
  }

  /** [AS] alias — the AS is optional, but a bare alias can't be a keyword. */
  parseAlias() {
    if (this.acceptKeyword('AS')) return this.identifier('an alias');
    const t = this.peek();
    if (t.type === 'quoted' || (t.type === 'word' && !RESERVED.has(t.value.toUpperCase())))
      return this.next().value;
    return undefined;
  }

  /** @returns {AST.TableRef} */
  parseTableRef() {
    const pos = this.peek().pos;
    const name = this.identifier('a table name');
    const alias = this.parseAlias();
    return alias ? { name, alias, pos } : { name, pos };
  }

  /** @returns {AST.OrderItem} */
  parseOrderItem() {
    const expr = this.parseExpr();
    if (this.acceptKeyword('DESC')) return { expr, direction: 'DESC' };
    this.acceptKeyword('ASC');
    return { expr, direction: 'ASC' };
  }

  /** A whole number after LIMIT or OFFSET. */
  parseCount(keyword) {
    const t = this.peek();
    if (t.type === 'number' && /^\d+$/.test(t.value)) return Number(this.next().value);
    this.fail(`Expected a whole number after ${keyword}`);
  }

  /** @returns {AST.Insert} */
  parseInsert() {
    const pos = this.next().pos; // INSERT
    this.expectKeyword('INTO', 'Write INSERT INTO table …');
    const table = this.parseTableRef();
    const columns = this.isOp('(') ? this.identifierList('a column name') : null;
    this.expectKeyword('VALUES', 'Give the rows to insert: VALUES (…), (…)');
    const rows = [this.parseValuesRow()];
    while (this.acceptOp(',')) rows.push(this.parseValuesRow());
    return { type: 'insert', table, columns, rows, pos };
  }

  parseValuesRow() {
    this.expectOp('(', "Each row of values goes in parentheses: (1, 'Ada')");
    const values = [this.parseExpr()];
    while (this.acceptOp(',')) values.push(this.parseExpr());
    this.expectOp(')', 'Close the row with ")". Did you forget a comma between values?');
    return values;
  }

  /** @returns {AST.Update} */
  parseUpdate() {
    const pos = this.next().pos; // UPDATE
    const table = this.parseTableRef();
    this.expectKeyword('SET', 'Write UPDATE table SET column = value');
    const set = [];
    do {
      const column = this.identifier('a column name');
      this.expectOp('=', 'Assign with =, e.g. SET price = 10');
      set.push({ column, value: this.parseExpr() });
    } while (this.acceptOp(','));
    const where = this.acceptKeyword('WHERE') ? this.parseExpr() : null;
    return { type: 'update', table, set, where, pos };
  }

  /** @returns {AST.Delete} */
  parseDelete() {
    const pos = this.next().pos; // DELETE
    this.expectKeyword('FROM', 'Write DELETE FROM table WHERE …');
    const table = this.parseTableRef();
    const where = this.acceptKeyword('WHERE') ? this.parseExpr() : null;
    return { type: 'delete', table, where, pos };
  }

  /** @returns {AST.CreateTable} */
  parseCreateTable() {
    const pos = this.next().pos; // CREATE
    this.next(); // TABLE
    const name = this.identifier('a table name');
    this.expectOp('(', 'List the columns in parentheses: CREATE TABLE t (id INTEGER PRIMARY KEY, …)');

    /** @type {AST.CreateTable} */
    const table = {
      type: 'createTable',
      name,
      columns: [],
      primaryKey: null,
      foreignKeys: [],
      uniques: [],
      pos,
    };
    do {
      if (this.isKeyword('PRIMARY')) {
        this.next();
        this.expectKeyword('KEY');
        if (table.primaryKey) this.fail('A table can have only one primary key');
        table.primaryKey = this.identifierList('a column name');
      } else if (this.isKeyword('FOREIGN')) {
        this.next();
        this.expectKeyword('KEY');
        const columns = this.identifierList('a column name');
        this.expectKeyword('REFERENCES', 'Write FOREIGN KEY (col) REFERENCES other_table (col)');
        const refTable = this.identifier('a table name');
        const refColumns = this.identifierList('a column name');
        table.foreignKeys.push({ columns, table: refTable, refColumns, onDelete: this.parseOnDelete() });
      } else if (this.isKeyword('UNIQUE')) {
        this.next();
        table.uniques.push(this.identifierList('a column name'));
      } else {
        table.columns.push(this.parseColumnDef());
      }
    } while (this.acceptOp(','));
    this.expectOp(')', 'Close the column list with ")". Did you forget a comma?');
    return table;
  }

  /** @returns {AST.ColumnDef} */
  parseColumnDef() {
    const pos = this.peek().pos;
    const name = this.identifier('a column name');
    const typeToken = this.peek();
    if (typeToken.type !== 'word')
      this.fail(`Expected a type for ${name}`, 'Types: INTEGER, REAL, TEXT, BOOLEAN, DATE');
    const typeName = typeToken.value.toUpperCase();
    if (!TYPES[typeName]) {
      const use = TYPE_HINTS[typeName];
      this.fail(
        `Unknown type ${typeToken.value}`,
        use ? `${typeName} isn't supported here; use ${use}` : 'Types: INTEGER, REAL, TEXT, BOOLEAN, DATE',
      );
    }
    this.next();
    if (this.isOp('(')) this.fail('Types take no size here', `Write just ${TYPES[typeName]}`); // VARCHAR(20)-style

    /** @type {AST.ColumnDef} */
    const column = { name, dataType: TYPES[typeName], pk: false, notNull: false, unique: false, pos };
    for (;;) {
      if (this.isKeyword('PRIMARY')) {
        this.next();
        this.expectKeyword('KEY');
        column.pk = true;
      } else if (this.isKeyword('NOT')) {
        this.next();
        this.expectKeyword('NULL');
        column.notNull = true;
      } else if (this.acceptKeyword('NULL')) {
        // explicit NULL: allowed, nothing to record
      } else if (this.acceptKeyword('UNIQUE')) {
        column.unique = true;
      } else if (this.acceptKeyword('DEFAULT')) {
        column.default = this.parseUnary();
      } else if (this.acceptKeyword('REFERENCES')) {
        const refTable = this.identifier('a table name');
        const [refColumn] = this.identifierList('a column name');
        column.references = { table: refTable, column: refColumn, onDelete: this.parseOnDelete() };
      } else {
        return column;
      }
    }
  }

  /** [ON DELETE RESTRICT | CASCADE]  (RESTRICT is the default) */
  parseOnDelete() {
    if (!this.isKeyword('ON')) return 'RESTRICT';
    this.next();
    this.expectKeyword('DELETE');
    if (this.acceptKeyword('CASCADE')) return 'CASCADE';
    if (this.acceptKeyword('RESTRICT')) return 'RESTRICT';
    this.fail('Expected CASCADE or RESTRICT');
  }

  /** @returns {AST.CreateIndex} */
  parseCreateIndex() {
    const pos = this.next().pos; // CREATE
    const unique = this.acceptKeyword('UNIQUE');
    this.expectKeyword('INDEX', 'Write CREATE TABLE … or CREATE [UNIQUE] INDEX …');
    const name = this.identifier('an index name');
    this.expectKeyword('ON', 'Write CREATE INDEX name ON table (column)');
    const table = this.identifier('a table name');
    const columns = this.identifierList('a column name');
    return { type: 'createIndex', name, table, columns, unique, pos };
  }

  /** ALTER TABLE name ADD [COLUMN] column-definition  @returns {AST.AlterTable} */
  parseAlter() {
    const pos = this.next().pos; // ALTER
    this.expectKeyword('TABLE', 'Write ALTER TABLE name ADD COLUMN …');
    const table = this.identifier('a table name');
    if (!this.peek() || this.peek().type !== 'word' || this.peek().value.toUpperCase() !== 'ADD')
      this.fail('Expected ADD', 'Only ALTER TABLE … ADD COLUMN is supported');
    this.next();
    if (this.peek().type === 'word' && this.peek().value.toUpperCase() === 'COLUMN') this.next();
    return { type: 'alterTable', table, column: this.parseColumnDef(), pos };
  }

  /** @returns {AST.DropTable | AST.DropIndex} */
  parseDrop() {
    const pos = this.next().pos; // DROP
    const isTable = this.acceptKeyword('TABLE');
    if (!isTable) this.expectKeyword('INDEX', 'Write DROP TABLE name or DROP INDEX name');
    let ifExists = false;
    if (this.acceptKeyword('IF')) {
      this.expectKeyword('EXISTS');
      ifExists = true;
    }
    const name = this.identifier(isTable ? 'a table name' : 'an index name');
    return { type: isTable ? 'dropTable' : 'dropIndex', name, ifExists, pos };
  }

  /** @returns {AST.Explain} */
  parseExplain() {
    const pos = this.next().pos; // EXPLAIN
    const statement = this.parseStatement();
    if (!['select', 'insert', 'update', 'delete'].includes(statement.type)) {
      throw new SqlSyntaxError('EXPLAIN works with SELECT, INSERT, UPDATE and DELETE', statement.pos);
    }
    return { type: 'explain', statement: /** @type {AST.Explain['statement']} */ (statement), pos };
  }

  // ── Expressions, loosest to tightest ──────────────────────────

  /** @returns {AST.Expr} */
  parseExpr() {
    return this.parseOr();
  }

  /** @returns {AST.Expr} */
  parseOr() {
    let left = this.parseAnd();
    while (this.isKeyword('OR')) {
      const pos = this.next().pos;
      left = { type: 'binary', op: 'OR', left, right: this.parseAnd(), pos };
    }
    return left;
  }

  /** @returns {AST.Expr} */
  parseAnd() {
    let left = this.parseNot();
    while (this.isKeyword('AND')) {
      const pos = this.next().pos;
      left = { type: 'binary', op: 'AND', left, right: this.parseNot(), pos };
    }
    return left;
  }

  /** @returns {AST.Expr} */
  parseNot() {
    if (this.isKeyword('NOT')) {
      const pos = this.next().pos;
      return { type: 'unary', op: 'NOT', operand: this.parseNot(), pos };
    }
    return this.parseComparison();
  }

  /**
   * = <> < … plus IS NULL, IN, LIKE, BETWEEN
   * @returns {AST.Expr}
   */
  parseComparison() {
    const left = this.parseAdditive();
    const t = this.peek();

    if (t.type === 'op' && ['=', '!=', '<>', '<', '<=', '>', '>='].includes(t.value)) {
      this.next();
      const op = t.value === '<>' ? '!=' : t.value;
      if (this.isOp('=')) this.fail('Unexpected "="', 'Use a single = to compare');
      return {
        type: 'binary',
        op: /** @type {AST.BinaryOp} */ (op),
        left,
        right: this.parseAdditive(),
        pos: t.pos,
      };
    }
    if (t.type === 'op' && t.value === '==') this.fail('Unexpected "=="', 'SQL compares with a single =');

    if (this.isKeyword('IS')) {
      this.next();
      const not = this.acceptKeyword('NOT');
      this.expectKeyword('NULL', 'IS is only used as IS NULL or IS NOT NULL');
      return { type: 'isNull', expr: left, not, pos: t.pos };
    }

    const not = this.isKeyword('NOT') && ['IN', 'LIKE', 'BETWEEN'].some((k) => this.isKeyword(k, 1));
    if (not) this.next();

    if (this.acceptKeyword('IN')) {
      this.expectOp('(', 'Put the list in parentheses: IN (1, 2, 3)');
      const list = [this.parseExpr()];
      while (this.acceptOp(',')) list.push(this.parseExpr());
      this.expectOp(')', 'Close the list with ")"');
      return { type: 'in', expr: left, list, not, pos: t.pos };
    }
    if (this.acceptKeyword('LIKE')) {
      return { type: 'like', expr: left, pattern: this.parseAdditive(), not, pos: t.pos };
    }
    if (this.acceptKeyword('BETWEEN')) {
      const low = this.parseAdditive();
      this.expectKeyword('AND', 'Write BETWEEN low AND high');
      return { type: 'between', expr: left, low, high: this.parseAdditive(), not, pos: t.pos };
    }
    return left;
  }

  /** @returns {AST.Expr} */
  parseAdditive() {
    let left = this.parseMultiplicative();
    while (this.isOp('+') || this.isOp('-') || this.isOp('||')) {
      const t = this.next();
      left = {
        type: 'binary',
        op: /** @type {AST.BinaryOp} */ (t.value),
        left,
        right: this.parseMultiplicative(),
        pos: t.pos,
      };
    }
    return left;
  }

  /** @returns {AST.Expr} */
  parseMultiplicative() {
    let left = this.parseUnary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      const t = this.next();
      left = {
        type: 'binary',
        op: /** @type {AST.BinaryOp} */ (t.value),
        left,
        right: this.parseUnary(),
        pos: t.pos,
      };
    }
    return left;
  }

  /** @returns {AST.Expr} */
  parseUnary() {
    if (this.isOp('-')) {
      const pos = this.next().pos;
      const operand = this.parseUnary();
      // Fold "-5" into a literal so DEFAULT -1 and LIMIT-like values stay simple.
      if (operand.type === 'literal' && typeof operand.value === 'number')
        return { type: 'literal', value: -operand.value, pos };
      return { type: 'unary', op: '-', operand, pos };
    }
    if (this.isOp('+')) this.next();
    return this.parsePrimary();
  }

  /**
   * Literals, column names, function calls and (parenthesised expressions).
   * @returns {AST.Expr}
   */
  parsePrimary() {
    const t = this.peek();

    if (t.type === 'number') {
      this.next();
      return { type: 'literal', value: Number(t.value), pos: t.pos };
    }
    if (t.type === 'string') {
      this.next();
      return { type: 'literal', value: t.value, pos: t.pos };
    }
    if (this.acceptOp('(')) {
      const inner = this.parseExpr();
      this.expectOp(')', 'Every "(" needs a matching ")"');
      return inner;
    }
    if (t.type === 'word') {
      const upper = t.value.toUpperCase();
      if (upper === 'NULL' || upper === 'TRUE' || upper === 'FALSE') {
        this.next();
        return { type: 'literal', value: upper === 'NULL' ? null : upper === 'TRUE', pos: t.pos };
      }
      if (this.isOp('(', 1)) return this.parseCall();
    }
    if (t.type === 'word' || t.type === 'quoted') {
      if (t.type === 'word' && RESERVED.has(t.value.toUpperCase())) {
        this.fail(
          'Expected a value or column',
          `${t.value.toUpperCase()} is a keyword here. Is something missing before it?`,
        );
      }
      const first = this.identifier();
      if (this.acceptOp('.'))
        return { type: 'column', table: first, name: this.identifier('a column name'), pos: t.pos };
      return { type: 'column', name: first, pos: t.pos };
    }
    if (t.type === 'op' && t.value === '*') {
      this.fail('Unexpected "*"', '* means "every column" only right after SELECT, or inside COUNT(*)');
    }
    this.fail('Expected a value or column');
  }

  /** @returns {AST.Call} */
  parseCall() {
    const t = this.next();
    const name = t.value.toUpperCase();
    if (!AGGREGATES.has(name) && !SCALAR_FUNCTIONS.has(name)) {
      throw new SqlSyntaxError(
        `Unknown function ${t.value}`,
        t.pos,
        `Supported: ${[...AGGREGATES, ...SCALAR_FUNCTIONS].join(', ')}`,
      );
    }
    this.next(); // (
    const distinct = AGGREGATES.has(name) && this.acceptKeyword('DISTINCT');
    /** @type {AST.Expr[]} */
    const args = [];
    if (name === 'COUNT' && this.isOp('*')) {
      args.push({ type: 'star', pos: this.next().pos });
    } else if (!this.isOp(')')) {
      args.push(this.parseExpr());
      while (this.acceptOp(',')) args.push(this.parseExpr());
    }
    this.expectOp(')', `Close ${name}( with ")"`);
    if (AGGREGATES.has(name) && args.length !== 1) {
      throw new SqlSyntaxError(
        `${name} takes exactly one argument`,
        t.pos,
        name === 'COUNT' ? 'Use COUNT(*) to count rows' : undefined,
      );
    }
    return { type: 'call', name, args, distinct, pos: t.pos };
  }
}
