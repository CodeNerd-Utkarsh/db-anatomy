// SQL tokenizer + parser (issue #8): every supported statement, and errors with line, column and hint.
import { describe, expect, it } from 'vitest';
import { SqlSyntaxError } from '../engine/relational/errors.js';
import { parse, parseStatement } from '../engine/relational/parser.js';
import { tokenize } from '../engine/relational/tokenizer.js';

/** Remove `pos` everywhere, so tests compare only the shape. */
function strip(node) {
  if (Array.isArray(node)) return node.map(strip);
  if (node && typeof node === 'object') {
    return Object.fromEntries(
      Object.entries(node)
        .filter(([k]) => k !== 'pos')
        .map(([k, v]) => [k, strip(v)]),
    );
  }
  return node;
}

const ast = (sql) => strip(parseStatement(sql));
const col = (name, table) => (table ? { type: 'column', table, name } : { type: 'column', name });
const lit = (value) => ({ type: 'literal', value });

/** Parse, expect a syntax error, and return it. */
function syntaxError(sql) {
  try {
    parse(sql);
  } catch (error) {
    expect(error).toBeInstanceOf(SqlSyntaxError);
    return error;
  }
  throw new Error(`Expected a syntax error for: ${sql}`);
}

describe('tokenizer', () => {
  it('splits SQL into tokens with positions', () => {
    const tokens = tokenize("SELECT a,\n  'it''s' -- note\nFROM t");
    expect(tokens.map((t) => [t.type, t.value, t.pos.line, t.pos.col])).toEqual([
      ['word', 'SELECT', 1, 1],
      ['word', 'a', 1, 8],
      ['op', ',', 1, 9],
      ['string', "it's", 2, 3],
      ['word', 'FROM', 3, 1],
      ['word', 't', 3, 6],
      ['eof', '', 3, 7],
    ]);
  });

  it('reads multi-character operators, numbers and quoted names', () => {
    const values = tokenize('a <= 3.5 <> .5 || "order date" /* skip */ >= 1e3').map((t) => t.value);
    expect(values).toEqual(['a', '<=', '3.5', '<>', '.5', '||', 'order date', '>=', '1e3', '']);
  });
});

describe('SELECT', () => {
  it('columns, aliases, WHERE, ORDER BY, LIMIT, OFFSET', () => {
    expect(
      ast(
        'SELECT title AS t, year y FROM books b WHERE year > 2000 ORDER BY year DESC, title LIMIT 5 OFFSET 10',
      ),
    ).toEqual({
      type: 'select',
      distinct: false,
      columns: [
        { expr: col('title'), alias: 't' },
        { expr: col('year'), alias: 'y' },
      ],
      from: { name: 'books', alias: 'b' },
      joins: [],
      where: { type: 'binary', op: '>', left: col('year'), right: lit(2000) },
      groupBy: [],
      having: null,
      orderBy: [
        { expr: col('year'), direction: 'DESC' },
        { expr: col('title'), direction: 'ASC' },
      ],
      limit: 5,
      offset: 10,
    });
  });

  it('* and t.* and DISTINCT', () => {
    const s = ast('SELECT DISTINCT *, b.* FROM books b');
    expect(s.distinct).toBe(true);
    expect(s.columns).toEqual([{ expr: { type: 'star' } }, { expr: { type: 'star', table: 'b' } }]);
  });

  it('INNER and LEFT joins across three tables', () => {
    const s = ast(
      'SELECT b.title, a.name FROM books b JOIN book_authors ba ON ba.book_id = b.id LEFT OUTER JOIN authors a ON a.id = ba.author_id',
    );
    expect(s.joins).toEqual([
      {
        kind: 'INNER',
        table: { name: 'book_authors', alias: 'ba' },
        on: { type: 'binary', op: '=', left: col('book_id', 'ba'), right: col('id', 'b') },
      },
      {
        kind: 'LEFT',
        table: { name: 'authors', alias: 'a' },
        on: { type: 'binary', op: '=', left: col('id', 'a'), right: col('author_id', 'ba') },
      },
    ]);
  });

  it('aggregates with GROUP BY and HAVING', () => {
    const s = ast(
      'SELECT genre, COUNT(*) AS n, AVG(pages), COUNT(DISTINCT year) FROM books GROUP BY genre HAVING COUNT(*) > 3',
    );
    expect(s.columns.map((c) => c.expr)).toEqual([
      col('genre'),
      { type: 'call', name: 'COUNT', args: [{ type: 'star' }], distinct: false },
      { type: 'call', name: 'AVG', args: [col('pages')], distinct: false },
      { type: 'call', name: 'COUNT', args: [col('year')], distinct: true },
    ]);
    expect(s.groupBy).toEqual([col('genre')]);
    expect(s.having).toEqual({
      type: 'binary',
      op: '>',
      left: { type: 'call', name: 'COUNT', args: [{ type: 'star' }], distinct: false },
      right: lit(3),
    });
  });

  it('IN, LIKE, BETWEEN, IS NULL and their NOT forms', () => {
    const where = (cond) => ast(`SELECT * FROM t WHERE ${cond}`).where;
    expect(where('a IN (1, 2)')).toEqual({ type: 'in', expr: col('a'), list: [lit(1), lit(2)], not: false });
    expect(where('a NOT IN (1)')).toMatchObject({ type: 'in', not: true });
    expect(where("name LIKE 'A%'")).toEqual({
      type: 'like',
      expr: col('name'),
      pattern: lit('A%'),
      not: false,
    });
    expect(where("name NOT LIKE 'A%'")).toMatchObject({ type: 'like', not: true });
    expect(where('y BETWEEN 1990 AND 1999')).toEqual({
      type: 'between',
      expr: col('y'),
      low: lit(1990),
      high: lit(1999),
      not: false,
    });
    expect(where('y NOT BETWEEN 1 AND 2')).toMatchObject({ type: 'between', not: true });
    expect(where('returned IS NULL')).toEqual({ type: 'isNull', expr: col('returned'), not: false });
    expect(where('returned IS NOT NULL')).toEqual({ type: 'isNull', expr: col('returned'), not: true });
  });

  it('operator precedence: NOT > AND > OR, * before +', () => {
    expect(ast('SELECT * FROM t WHERE a = 1 OR b = 2 AND NOT c = 3').where).toEqual({
      type: 'binary',
      op: 'OR',
      left: { type: 'binary', op: '=', left: col('a'), right: lit(1) },
      right: {
        type: 'binary',
        op: 'AND',
        left: { type: 'binary', op: '=', left: col('b'), right: lit(2) },
        right: {
          type: 'unary',
          op: 'NOT',
          operand: { type: 'binary', op: '=', left: col('c'), right: lit(3) },
        },
      },
    });
    expect(ast('SELECT 1 + 2 * 3').columns[0].expr).toEqual({
      type: 'binary',
      op: '+',
      left: lit(1),
      right: { type: 'binary', op: '*', left: lit(2), right: lit(3) },
    });
    expect(ast('SELECT (1 + 2) * -3').columns[0].expr).toMatchObject({
      op: '*',
      left: { op: '+' },
      right: lit(-3),
    });
  });

  it('literals: numbers, text, TRUE, FALSE, NULL; <> becomes !=', () => {
    const s = ast("SELECT 1, 2.5, 'x', TRUE, false, NULL FROM t WHERE a <> 1");
    expect(s.columns.map((c) => c.expr)).toEqual([
      lit(1),
      lit(2.5),
      lit('x'),
      lit(true),
      lit(false),
      lit(null),
    ]);
    expect(s.where.op).toBe('!=');
  });

  it('keywords are case-insensitive; quoted names may be keywords', () => {
    expect(ast('select "order" from "group"')).toMatchObject({
      columns: [{ expr: col('order') }],
      from: { name: 'group' },
    });
  });

  it('scalar functions', () => {
    expect(ast('SELECT LOWER(name), ROUND(price, 1) FROM t').columns.map((c) => c.expr.name)).toEqual([
      'LOWER',
      'ROUND',
    ]);
  });
});

describe('writes', () => {
  it('INSERT with and without a column list, several rows', () => {
    expect(ast("INSERT INTO authors (id, name) VALUES (1, 'Ada'), (2, 'Bram')")).toEqual({
      type: 'insert',
      table: { name: 'authors' },
      columns: ['id', 'name'],
      rows: [
        [lit(1), lit('Ada')],
        [lit(2), lit('Bram')],
      ],
    });
    expect(ast("INSERT INTO t VALUES (1, NULL, 'x')")).toMatchObject({
      columns: null,
      rows: [[lit(1), lit(null), lit('x')]],
    });
  });

  it('UPDATE … SET … WHERE', () => {
    expect(ast('UPDATE products SET price = price * 1.1, stock = 0 WHERE id = 3')).toEqual({
      type: 'update',
      table: { name: 'products' },
      set: [
        { column: 'price', value: { type: 'binary', op: '*', left: col('price'), right: lit(1.1) } },
        { column: 'stock', value: lit(0) },
      ],
      where: { type: 'binary', op: '=', left: col('id'), right: lit(3) },
    });
  });

  it('DELETE with and without WHERE', () => {
    expect(ast('DELETE FROM loans WHERE returned IS NOT NULL')).toMatchObject({
      type: 'delete',
      table: { name: 'loans' },
      where: { type: 'isNull' },
    });
    expect(ast('DELETE FROM loans')).toMatchObject({ where: null });
  });
});

describe('DDL', () => {
  it('CREATE TABLE with column and table constraints', () => {
    expect(
      ast(`CREATE TABLE loans (
        id INTEGER PRIMARY KEY,
        book_id INT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        member_id INTEGER NOT NULL,
        code TEXT UNIQUE,
        active BOOLEAN DEFAULT TRUE,
        fee REAL DEFAULT -1.5,
        loaned DATE,
        FOREIGN KEY (member_id) REFERENCES members (id),
        UNIQUE (book_id, loaned)
      )`),
    ).toEqual({
      type: 'createTable',
      name: 'loans',
      columns: [
        { name: 'id', dataType: 'INTEGER', pk: true, notNull: false, unique: false },
        {
          name: 'book_id',
          dataType: 'INTEGER',
          pk: false,
          notNull: true,
          unique: false,
          references: { table: 'books', column: 'id', onDelete: 'CASCADE' },
        },
        { name: 'member_id', dataType: 'INTEGER', pk: false, notNull: true, unique: false },
        { name: 'code', dataType: 'TEXT', pk: false, notNull: false, unique: true },
        { name: 'active', dataType: 'BOOLEAN', pk: false, notNull: false, unique: false, default: lit(true) },
        { name: 'fee', dataType: 'REAL', pk: false, notNull: false, unique: false, default: lit(-1.5) },
        { name: 'loaned', dataType: 'DATE', pk: false, notNull: false, unique: false },
      ],
      primaryKey: null,
      foreignKeys: [{ columns: ['member_id'], table: 'members', refColumns: ['id'], onDelete: 'RESTRICT' }],
      uniques: [['book_id', 'loaned']],
    });
  });

  it('composite PRIMARY KEY', () => {
    expect(
      ast('CREATE TABLE ba (book_id INTEGER, author_id INTEGER, PRIMARY KEY (book_id, author_id))')
        .primaryKey,
    ).toEqual(['book_id', 'author_id']);
  });

  it('DROP TABLE, CREATE [UNIQUE] INDEX, DROP INDEX', () => {
    expect(ast('DROP TABLE IF EXISTS loans')).toEqual({ type: 'dropTable', name: 'loans', ifExists: true });
    expect(ast('CREATE UNIQUE INDEX ux_isbn ON books (isbn)')).toEqual({
      type: 'createIndex',
      name: 'ux_isbn',
      table: 'books',
      columns: ['isbn'],
      unique: true,
    });
    expect(ast('CREATE INDEX idx ON loans (member_id, loaned)')).toMatchObject({
      unique: false,
      columns: ['member_id', 'loaned'],
    });
    expect(ast('DROP INDEX idx')).toEqual({ type: 'dropIndex', name: 'idx', ifExists: false });
  });
});

describe('other statements', () => {
  it('EXPLAIN wraps a statement', () => {
    expect(ast('EXPLAIN SELECT * FROM books')).toMatchObject({
      type: 'explain',
      statement: { type: 'select' },
    });
  });

  it('BEGIN, COMMIT, ROLLBACK', () => {
    expect(parse('BEGIN TRANSACTION; COMMIT; BEGIN; ROLLBACK;').map((s) => s.type)).toEqual([
      'begin',
      'commit',
      'begin',
      'rollback',
    ]);
  });

  it('several statements separated by semicolons; empty statements ignored', () => {
    expect(parse(';; SELECT 1; SELECT 2;').map((s) => s.type)).toEqual(['select', 'select']);
  });

  it('positions point at the start of each node', () => {
    const s = /** @type {any} */ (parseStatement('SELECT a\nFROM t\nWHERE b = 1'));
    expect(s.pos).toEqual({ line: 1, col: 1, offset: 0 });
    expect(s.where.pos).toMatchObject({ line: 3, col: 9 });
  });
});

describe('syntax errors: line, column and hint (FR-REL-9)', () => {
  it.each([
    ['SELEC * FROM t', 1, 1, 'Did you mean SELECT?'],
    ['SELECT * FORM books', 1, 10, 'Did you forget a comma between columns?'],
    ['SELECT a b c FROM t', 1, 12, 'Did you forget a comma between columns?'],
    ['SELECT a FROM t u v', 1, 19, 'Check for a missing comma or operator just before this'],
    ['SELECT * FROM t\nWHERE name = "Ada', 2, 14, 'End the name with a double quote (")'],
    [
      "SELECT * FROM t WHERE name = 'Ada",
      1,
      30,
      "End the text with a single quote ('). To write a quote inside text, double it: 'it''s'",
    ],
    ['SELECT * FROM t ORDER BY a WHERE a > 1', 1, 28, 'WHERE comes before GROUP BY, ORDER BY and LIMIT'],
    ['SELECT * FROM t WHERE a == 1', 1, 26, 'Use a single = to compare'],
    [
      'SELECT * FROM a RIGHT JOIN b ON a.id = b.id',
      1,
      17,
      'Only INNER JOIN and LEFT JOIN are supported. A RIGHT JOIN is a LEFT JOIN with the tables swapped',
    ],
    ['SELECT * FROM a JOIN b', 1, 23, 'A join needs a condition: JOIN t ON a.id = t.a_id'],
    ['SELECT * FROM order', 1, 15, 'ORDER is a keyword. To use it as a name, quote it: "order"'],
    ['CREATE TABLE t (name VARCHAR)', 1, 22, "VARCHAR isn't supported here; use TEXT"],
    [
      'CREATE TABLE t (id INTEGER, name TEXT',
      1,
      38,
      'Close the column list with ")". Did you forget a comma?',
    ],
    ["INSERT INTO t VALUES (1 'x')", 1, 25, 'Close the row with ")". Did you forget a comma between values?'],
    ['SELECT 1 SELECT 2', 1, 10, 'Separate statements with a semicolon (;)'],
    [
      'SELECT MEDIAN(x) FROM t',
      1,
      8,
      'Supported: COUNT, SUM, AVG, MIN, MAX, LOWER, UPPER, LENGTH, ABS, ROUND, COALESCE',
    ],
    ['SELECT * FROM t WHERE a IS 3', 1, 28, 'IS is only used as IS NULL or IS NOT NULL'],
    [
      'SELECT `name` FROM t',
      1,
      8,
      'Use double quotes for names ("name") and single quotes for text (\'text\')',
    ],
    ['SELECT * FROM t LIMIT ten', 1, 23, undefined],
    ['UPDATE t SET a 1', 1, 16, 'Assign with =, e.g. SET price = 10'],
    ['DELETE t WHERE a = 1', 1, 8, 'Write DELETE FROM table WHERE …'],
  ])('%j → line %i, column %i', (sql, line, column, hint) => {
    const error = syntaxError(sql);
    expect({ line: error.line, col: error.col, hint: error.hint }).toEqual({ line, col: column, hint });
  });

  it('the message says what was expected and what was found', () => {
    expect(syntaxError('SELECT * FROM t WHERE').message).toBe(
      'Expected a value or column but found the end of the query (line 1, column 22)',
    );
  });
});
