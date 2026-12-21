// Reading document queries (FR-DOC-8): the JS-like syntax of the MongoDB shell, parsed by hand.
// Nothing is ever eval'ed: the text is read as data, and only the forms below are accepted.
//
//   db.books.find({ year: { $gt: 2000 } }, { title: 1 }).sort({ year: -1 }).limit(5)
//   └db┘ └coll┘ └method┘ └──── filter ────┘ └projection┘ └────── chained calls ──────┘
//
// Values are JSON plus the friendlier bits of JavaScript: unquoted keys, 'single quotes',
// trailing commas, // and /* */ comments, and ISODate('…') / new Date('…') for dates (stored as
// ISO strings, spec §4.2). The parser also checks the shape of each call (which arguments, which
// $operators), so a mistake is reported at the exact key, before anything runs.

import { closest } from '../relational/catalog.js';
import { QuerySyntaxError } from './errors.js';

/**
 * @typedef {{ line: number, col: number, offset: number }} Pos
 * @typedef {null | boolean | number | string | Value[] | { [key: string]: Value }} Value
 *
 * @typedef {object} Operation  one parsed statement
 * @property {string} op          find, insertOne, aggregate, …
 * @property {string} collection
 * @property {Pos} pos
 * @property {string} source      the statement's text
 * @property {Record<string, any>} args  per op: filter, projection, sort, limit, skip, explain,
 *   document(s), update, upsert, pipeline, keys, unique, name
 */

// ── Tokens ────────────────────────────────────────────────────────────────────

/** @typedef {{ type: 'word' | 'string' | 'number' | 'punct' | 'eof', value: string, pos: Pos }} Token */

/** @param {string} text @returns {Token[]} */
export function tokenize(text) {
  /** @type {Token[]} */
  const tokens = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const pos = () => ({ line, col: i - lineStart + 1, offset: i });
  const newline = () => {
    line++;
    lineStart = i + 1;
  };

  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n') {
      newline();
      i++;
    } else if (/\s/.test(ch)) i++;
    else if (text.startsWith('//', i)) while (i < text.length && text[i] !== '\n') i++;
    else if (text.startsWith('/*', i)) {
      const start = pos();
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new QuerySyntaxError('This comment never ends', start, 'Close it with */');
      for (; i < end + 2; i++) if (text[i] === '\n') newline();
    } else if (ch === '"' || ch === "'") {
      const start = pos();
      let value = '';
      i++;
      for (;;) {
        if (i >= text.length || text[i] === '\n') {
          throw new QuerySyntaxError('This text never ends', start, `Close it with ${ch}`);
        }
        if (text[i] === ch) break;
        if (text[i] === '\\') {
          const next = text[i + 1];
          const escapes = {
            n: '\n',
            t: '\t',
            r: '\r',
            b: '\b',
            f: '\f',
            '\\': '\\',
            '/': '/',
            '"': '"',
            "'": "'",
          };
          if (next === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(i + 2, i + 6))) {
            value += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
            i += 6;
          } else if (next in escapes) {
            value += escapes[next];
            i += 2;
          } else
            throw new QuerySyntaxError(`Unknown escape \\${next ?? ''}`, pos(), 'Write \\\\ for a backslash');
        } else value += text[i++];
      }
      i++;
      tokens.push({ type: 'string', value, pos: start });
    } else if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] ?? ''))) {
      const match = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(text.slice(i));
      tokens.push({ type: 'number', value: match[0], pos: pos() });
      i += match[0].length;
    } else if (/[A-Za-z_$]/.test(ch)) {
      const match = /^[A-Za-z_$][\w$]*/.exec(text.slice(i));
      tokens.push({ type: 'word', value: match[0], pos: pos() });
      i += match[0].length;
    } else if ('{}[](),:.;-'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch, pos: pos() });
      i++;
    } else {
      throw new QuerySyntaxError(`Unexpected character ${JSON.stringify(ch)}`, pos());
    }
  }
  tokens.push({ type: 'eof', value: '', pos: pos() });
  return tokens;
}

// ── What each method accepts ──────────────────────────────────────────────────
// Exported for the editor's autocomplete, so it offers exactly what the parser accepts.

export const FILTER_OPS = ['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$exists', '$not'];
export const LOGICAL_OPS = ['$and', '$or'];
export const UPDATE_OPS = ['$set', '$unset', '$inc', '$push', '$pull'];
export const STAGES = [
  '$match',
  '$project',
  '$group',
  '$sort',
  '$limit',
  '$skip',
  '$unwind',
  '$lookup',
  '$count',
];

/** Transaction control on the (simulated) session. */
export const SESSION_METHODS = ['startTransaction', 'commitTransaction', 'abortTransaction'];

/** Methods on a collection, and the calls that may follow them (cursor methods). */
export const METHODS = {
  find: ['sort', 'limit', 'skip', 'explain'],
  findOne: [],
  countDocuments: [],
  insertOne: [],
  insertMany: [],
  updateOne: [],
  updateMany: [],
  deleteOne: [],
  deleteMany: [],
  aggregate: ['explain'],
  createIndex: [],
  dropIndex: [],
};

// ── Parser ────────────────────────────────────────────────────────────────────

/**
 * Parse one or more statements, separated by ; or new lines.
 * @param {string} text
 * @returns {Operation[]}
 */
export function parse(text) {
  const parser = new Parser(text);
  const ops = [];
  while (parser.peek().type !== 'eof') {
    if (parser.accept(';')) continue;
    ops.push(parser.statement());
  }
  if (ops.length === 0)
    throw new QuerySyntaxError('Write a query first', parser.peek().pos, 'e.g. db.books.find({})');
  return ops;
}

class Parser {
  /** @param {string} text */
  constructor(text) {
    this.text = text;
    this.tokens = tokenize(text);
    this.i = 0;
    /** Where each object key and array element was written, for error messages. @type {WeakMap<object, Record<string, Pos>>} */
    this.where = new WeakMap();
  }

  peek(n = 0) {
    return this.tokens[this.i + n];
  }
  next() {
    return this.tokens[this.i++];
  }
  /** Take the next token if it is this punctuation. */
  accept(value) {
    if (this.peek().type === 'punct' && this.peek().value === value) return this.next();
    return null;
  }
  expect(value, what = `"${value}"`, hint) {
    const token = this.accept(value);
    if (!token)
      throw new QuerySyntaxError(
        `Expected ${what} but found ${describe(this.peek())}`,
        this.peek().pos,
        hint,
      );
    return token;
  }
  word(what) {
    const token = this.peek();
    if (token.type !== 'word')
      throw new QuerySyntaxError(`Expected ${what} but found ${describe(token)}`, token.pos);
    return this.next();
  }

  /** db.<collection>.<method>(args)[.<cursor method>(args)…], or session.<method>() */
  statement() {
    const start = this.peek();
    if (start.type === 'word' && start.value === 'session') return this.sessionCall();
    if (start.type !== 'word' || start.value !== 'db') {
      throw new QuerySyntaxError(
        `Expected db but found ${describe(start)}`,
        start.pos,
        'Queries start with db.<collection>, e.g. db.books.find({})',
      );
    }
    this.next();
    this.expect('.', '"." after db');
    const collection = this.collectionName();
    this.expect('.', `"." and a method after db.${collection.value}`, 'e.g. .find({})');
    const method = this.word('a method name');
    if (!(method.value in METHODS)) throw unknown('method', method, Object.keys(METHODS));
    const args = this.call(method);

    const chain = [];
    while (this.peek().type === 'punct' && this.peek().value === '.') {
      this.next();
      const link = this.word('a method name');
      const allowed = METHODS[method.value];
      if (!allowed.includes(link.value)) {
        const hint = allowed.length
          ? `After ${method.value}() you can use: ${allowed.map((m) => `.${m}()`).join(', ')}`
          : `${method.value}() can't be followed by another call`;
        throw new QuerySyntaxError(`.${link.value}() can't follow ${method.value}()`, link.pos, hint);
      }
      chain.push({ name: link.value, args: this.call(link), pos: link.pos });
    }
    const end = this.peek().pos.offset;
    const source = this.text.slice(start.pos.offset, end).trim();
    return this.build(method, collection.value, args, chain, start.pos, source);
  }

  /**
   * session.startTransaction() / commitTransaction() / abortTransaction() (FR-TXN-3), as in
   * mongosh, simplified: there is one session per database, and db.… writes use it while a
   * transaction is open (no session.getDatabase() needed).
   */
  sessionCall() {
    const start = this.next();
    this.expect('.', '"." after session');
    const method = this.word('a session method');
    if (!SESSION_METHODS.includes(method.value)) throw unknown('session method', method, SESSION_METHODS);
    this.expect('(', `"(" after ${method.value}`);
    this.expect(')', '")"', `${method.value}() takes no arguments here`);
    const source = this.text.slice(start.pos.offset, this.peek().pos.offset).trim();
    return { op: method.value, collection: '', args: {}, pos: start.pos, source };
  }

  /** A collection name: books, or db['order items'] style is not supported; names follow file rules. */
  collectionName() {
    const token = this.word('a collection name');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(token.value)) {
      throw new QuerySyntaxError(
        `${token.value} can't be a collection name`,
        token.pos,
        'Use letters, digits, - and _',
      );
    }
    return token;
  }

  /** ( value, value, … ) → the values, each with its position. */
  call(method) {
    this.expect('(', `"(" after ${method.value}`);
    /** @type {{ value: Value, pos: Pos }[]} */
    const args = [];
    while (!this.accept(')')) {
      const pos = this.peek().pos;
      args.push({ value: this.value(), pos });
      if (!this.accept(',')) {
        this.expect(')', '"," or ")"');
        break;
      }
    }
    return args;
  }

  /** A JSON-like value. @returns {Value} */
  value() {
    const token = this.peek();
    if (token.type === 'punct' && token.value === '{') return this.object();
    if (token.type === 'punct' && token.value === '[') return this.array();
    if (token.type === 'string') return this.next().value;
    if (token.type === 'number') return Number(this.next().value);
    if (token.type === 'punct' && token.value === '-') {
      this.next();
      const number = this.peek();
      if (number.type !== 'number') throw new QuerySyntaxError(`Expected a number after "-"`, number.pos);
      return -Number(this.next().value);
    }
    if (token.type === 'word') {
      if (token.value === 'true' || token.value === 'false') return this.next().value === 'true';
      if (token.value === 'null') return (this.next(), null);
      if (token.value === 'ISODate' || token.value === 'new') return this.date();
      if (token.value === 'undefined')
        throw new QuerySyntaxError('undefined is not a value here', token.pos, 'Use null');
      throw new QuerySyntaxError(
        `${token.value} is not a value`,
        token.pos,
        `Put text in quotes: "${token.value}"`,
      );
    }
    throw new QuerySyntaxError(`Expected a value but found ${describe(token)}`, token.pos);
  }

  object() {
    this.next(); // {
    /** @type {Record<string, Value>} */
    const object = {};
    /** @type {Record<string, Pos>} */
    const where = {};
    while (!this.accept('}')) {
      const keyToken = this.peek();
      let key;
      if (keyToken.type === 'word' || keyToken.type === 'string') key = this.next().value;
      else if (keyToken.type === 'number') key = this.next().value;
      else throw new QuerySyntaxError(`Expected a field name but found ${describe(keyToken)}`, keyToken.pos);
      if (keyToken.type === 'word' && this.peek().type === 'punct' && this.peek().value === '.') {
        throw new QuerySyntaxError(
          `Put a dotted field name in quotes`,
          keyToken.pos,
          `Write "${key}.${this.peek(1).value}": …`,
        );
      }
      if (key in where) throw new QuerySyntaxError(`${key} appears twice in this object`, keyToken.pos);
      this.expect(':', `":" after ${key}`);
      where[key] = keyToken.pos;
      object[key] = this.value();
      if (!this.accept(',')) {
        this.expect('}', '"," or "}"');
        break;
      }
    }
    this.where.set(object, where);
    return object;
  }

  array() {
    this.next(); // [
    /** @type {Value[]} */
    const array = [];
    /** @type {Record<string, Pos>} */
    const where = {};
    while (!this.accept(']')) {
      where[array.length] = this.peek().pos;
      array.push(this.value());
      if (!this.accept(',')) {
        this.expect(']', '"," or "]"');
        break;
      }
    }
    this.where.set(array, where);
    return array;
  }

  /** ISODate('2024-05-01') or new Date('2024-05-01') → '2024-05-01T00:00:00.000Z' */
  date() {
    const start = this.next();
    if (start.value === 'new') {
      const name = this.word('Date after new');
      if (name.value !== 'Date')
        throw new QuerySyntaxError(`Only new Date(…) is supported, not new ${name.value}`, name.pos);
    }
    this.expect('(', '"("');
    const arg = this.peek();
    if (arg.type !== 'string')
      throw new QuerySyntaxError('Give the date as text', arg.pos, "e.g. ISODate('2024-05-01')");
    this.next();
    this.expect(')', '")"');
    const date = new Date(arg.value);
    if (Number.isNaN(date.getTime()))
      throw new QuerySyntaxError(`${JSON.stringify(arg.value)} is not a date`, arg.pos, 'Use YYYY-MM-DD');
    return date.toISOString();
  }

  // ── Checking each call's arguments ──

  /**
   * Turn a parsed call into an Operation, checking its arguments.
   * @returns {Operation}
   */
  build(method, collection, args, chain, pos, source) {
    const name = method.value;
    const at = (n) => args[n]?.pos ?? method.pos;
    const count = (min, max, usage) => {
      if (args.length < min || args.length > max) {
        throw new QuerySyntaxError(
          `${name}() takes ${min === max ? min : `${min} to ${max}`} argument${max === 1 ? '' : 's'}, not ${args.length}`,
          method.pos,
          `Usage: ${usage}`,
        );
      }
    };
    const object = (n, what) => {
      const value = args[n]?.value;
      if (value === undefined) return {};
      if (!isPlainObject(value)) throw new QuerySyntaxError(`The ${what} must be an object { … }`, at(n));
      return value;
    };
    /** @type {Record<string, any>} */
    const out = {};

    switch (name) {
      case 'find':
      case 'findOne':
      case 'countDocuments':
        count(
          0,
          name === 'countDocuments' ? 1 : 2,
          `db.${collection}.${name}({ field: value }${name === 'countDocuments' ? '' : ', { field: 1 }'})`,
        );
        out.filter = this.filter(object(0, 'filter'));
        if (name !== 'countDocuments') out.projection = this.projection(object(1, 'projection'), at(1));
        break;
      case 'insertOne':
        count(1, 1, `db.${collection}.insertOne({ … })`);
        out.document = object(0, 'document');
        this.noOperators(out.document, 'A document to insert');
        break;
      case 'insertMany': {
        count(1, 1, `db.${collection}.insertMany([{ … }, { … }])`);
        const docs = args[0].value;
        if (!Array.isArray(docs))
          throw new QuerySyntaxError('insertMany() takes an array of documents', at(0), 'Wrap them in [ ]');
        const where = this.where.get(docs);
        docs.forEach((doc, i) => {
          if (!isPlainObject(doc))
            throw new QuerySyntaxError(`Item ${i + 1} is not a document { … }`, where[i]);
          this.noOperators(doc, 'A document to insert');
        });
        out.documents = docs;
        break;
      }
      case 'updateOne':
      case 'updateMany': {
        count(2, 3, `db.${collection}.${name}({ filter }, { $set: { field: value } }, { upsert: true })`);
        out.filter = this.filter(object(0, 'filter'));
        out.update = this.update(object(1, 'update'), at(1));
        const options = object(2, 'options');
        this.options(options, { upsert: 'boolean' });
        out.upsert = options.upsert === true;
        break;
      }
      case 'deleteOne':
      case 'deleteMany':
        count(1, 1, `db.${collection}.${name}({ filter })`);
        out.filter = this.filter(object(0, 'filter'));
        break;
      case 'aggregate': {
        count(1, 1, `db.${collection}.aggregate([{ $match: { … } }, …])`);
        const pipeline = args[0].value;
        if (!Array.isArray(pipeline))
          throw new QuerySyntaxError(
            'aggregate() takes an array of stages',
            at(0),
            'e.g. [{ $match: { … } }, { $group: { … } }]',
          );
        out.pipeline = pipeline.map((stage, i) => this.stage(stage, this.where.get(pipeline)[i]));
        break;
      }
      case 'createIndex': {
        count(1, 2, `db.${collection}.createIndex({ field: 1 }, { unique: true })`);
        const keys = object(0, 'index keys');
        const where = this.where.get(keys) ?? {};
        if (Object.keys(keys).length === 0)
          throw new QuerySyntaxError('Name at least one field to index', at(0), 'e.g. { year: 1 }');
        for (const [field, direction] of Object.entries(keys)) {
          if (direction !== 1 && direction !== -1)
            throw new QuerySyntaxError(`Index direction for ${field} must be 1 or -1`, where[field]);
        }
        const options = object(1, 'options');
        this.options(options, { unique: 'boolean', name: 'string' });
        Object.assign(out, { keys, unique: options.unique === true, name: options.name });
        break;
      }
      case 'dropIndex': {
        count(1, 1, `db.${collection}.dropIndex('index_name')`);
        const target = args[0].value;
        if (typeof target !== 'string' && !isPlainObject(target))
          throw new QuerySyntaxError('Give the index name, or its keys like { year: 1 }', at(0));
        out.index = target;
        break;
      }
    }

    for (const link of chain) {
      const [arg, extra] = link.args;
      if (extra)
        throw new QuerySyntaxError(
          `.${link.name}() takes ${link.name === 'explain' ? 'no arguments' : 'one argument'}`,
          extra.pos,
        );
      if (link.name === 'explain') {
        if (arg) throw new QuerySyntaxError('.explain() takes no arguments', arg.pos);
        out.explain = true;
      } else if (link.name === 'sort') {
        if (!arg || !isPlainObject(arg.value))
          throw new QuerySyntaxError('.sort() takes an object like { year: -1 }', arg?.pos ?? link.pos);
        out.sort = this.sortSpec(arg.value);
      } else {
        const n = arg?.value;
        if (!Number.isInteger(n) || n < 0)
          throw new QuerySyntaxError(`.${link.name}() takes a whole number, 0 or more`, arg?.pos ?? link.pos);
        out[link.name] = n;
      }
    }
    return { op: name, collection, pos, source, args: out };
  }

  /** Allowed keys and their types for an options object. */
  options(options, allowed) {
    const where = this.where.get(options) ?? {};
    for (const [key, value] of Object.entries(options)) {
      if (!(key in allowed)) throw unknownKey('option', key, where[key], Object.keys(allowed));
      if (typeof value !== allowed[key])
        throw new QuerySyntaxError(
          `${key} must be ${allowed[key] === 'boolean' ? 'true or false' : 'text'}`,
          where[key],
        );
    }
  }

  /** A filter: { field: value }, { field: { $op: … } }, { $and: [ … ] }, { $or: [ … ] }. */
  filter(filter) {
    const where = this.where.get(filter) ?? {};
    for (const [key, value] of Object.entries(filter)) {
      if (key.startsWith('$')) {
        if (!LOGICAL_OPS.includes(key)) {
          const hint = FILTER_OPS.includes(key)
            ? `${key} goes inside a field: { year: { ${key}: … } }`
            : undefined;
          throw unknownKey('operator', key, where[key], LOGICAL_OPS, hint);
        }
        if (!Array.isArray(value) || value.length === 0)
          throw new QuerySyntaxError(
            `${key} takes a non-empty array of filters`,
            where[key],
            `{ ${key}: [{ … }, { … }] }`,
          );
        const items = this.where.get(value);
        value.forEach((item, i) => {
          if (!isPlainObject(item))
            throw new QuerySyntaxError(`Each item in ${key} must be a filter { … }`, items[i]);
          this.filter(item);
        });
      } else if (isOperatorObject(value)) {
        this.conditions(key, value, where[key]);
      }
    }
    return filter;
  }

  /** { $gt: 1, $lt: 5 } for one field. */
  conditions(field, conditions, pos) {
    const where = this.where.get(conditions) ?? {};
    const keys = Object.keys(conditions);
    if (keys.some((k) => !k.startsWith('$'))) {
      throw new QuerySyntaxError(
        `Mixed operators and fields in the condition for ${field}`,
        pos,
        'Use either { $gt: 1 } or a whole embedded document { a: 1 }',
      );
    }
    for (const op of keys) {
      const value = conditions[op];
      if (!FILTER_OPS.includes(op))
        throw unknownKey(
          'operator',
          op,
          where[op],
          FILTER_OPS,
          LOGICAL_OPS.includes(op) ? `${op} goes at the top: { ${op}: [ … ] }` : undefined,
        );
      if ((op === '$in' || op === '$nin') && !Array.isArray(value))
        throw new QuerySyntaxError(`${op} takes an array`, where[op], `{ ${field}: { ${op}: [1, 2] } }`);
      if (op === '$not') {
        if (!isOperatorObject(value))
          throw new QuerySyntaxError('$not takes a condition like { $gt: 5 }', where[op]);
        this.conditions(field, value, where[op]);
      }
    }
  }

  projection(projection, pos) {
    const where = this.where.get(projection) ?? {};
    const values = Object.entries(projection);
    for (const [key, v] of values) {
      if (v !== 0 && v !== 1 && v !== true && v !== false)
        throw new QuerySyntaxError(
          `Projection values are 1 (include) or 0 (exclude), not ${JSON.stringify(v)}`,
          where[key],
        );
    }
    const includes = values.filter(([k, v]) => k !== '_id' && (v === 1 || v === true)).length;
    const excludes = values.filter(([k, v]) => k !== '_id' && (v === 0 || v === false)).length;
    if (includes && excludes)
      throw new QuerySyntaxError(
        "A projection can't mix 1 and 0 (except for _id)",
        pos,
        'List the fields to keep, or the fields to drop',
      );
    return projection;
  }

  sortSpec(sort) {
    const where = this.where.get(sort) ?? {};
    for (const [key, v] of Object.entries(sort)) {
      if (v !== 1 && v !== -1)
        throw new QuerySyntaxError(
          `Sort direction for ${key} must be 1 (ascending) or -1 (descending)`,
          where[key],
        );
    }
    return sort;
  }

  update(update, pos) {
    const where = this.where.get(update) ?? {};
    const keys = Object.keys(update);
    if (keys.length === 0)
      throw new QuerySyntaxError('The update is empty', pos, 'e.g. { $set: { field: value } }');
    for (const key of keys) {
      if (!key.startsWith('$')) {
        throw new QuerySyntaxError(
          `Updates use operators, but ${key} is a field`,
          where[key],
          `Wrap the fields in $set: { $set: { ${key}: … } }`,
        );
      }
      if (!UPDATE_OPS.includes(key)) throw unknownKey('update operator', key, where[key], UPDATE_OPS);
      if (!isPlainObject(update[key]) || Object.keys(update[key]).length === 0) {
        throw new QuerySyntaxError(
          `${key} takes an object of fields`,
          where[key],
          `{ ${key}: { field: … } }`,
        );
      }
      const fields = this.where.get(update[key]);
      for (const [field, value] of Object.entries(update[key])) {
        if (field.startsWith('$')) throw new QuerySyntaxError(`${field} is not a field name`, fields[field]);
        if (key === '$inc' && typeof value !== 'number')
          throw new QuerySyntaxError(`$inc needs a number for ${field}`, fields[field]);
      }
    }
    return update;
  }

  /** One aggregation stage: exactly one $stage key. Its contents are checked in #20. */
  stage(stage, pos) {
    if (!isPlainObject(stage))
      throw new QuerySyntaxError('Each stage is an object like { $match: { … } }', pos);
    const keys = Object.keys(stage);
    const where = this.where.get(stage);
    if (keys.length !== 1)
      throw new QuerySyntaxError(
        `A stage has exactly one $name, but this one has ${keys.length}`,
        pos,
        'Split it into separate stages',
      );
    const [name] = keys;
    if (!STAGES.includes(name)) throw unknownKey('stage', name, where[name], STAGES);
    if (name === '$match')
      this.filter(
        isPlainObject(stage.$match) ? stage.$match : fail('$match takes a filter { … }', where[name]),
      );
    return stage;
  }

  noOperators(doc, what) {
    const where = this.where.get(doc) ?? {};
    for (const key of Object.keys(doc)) {
      if (key.startsWith('$'))
        throw new QuerySyntaxError(
          `${what} can't have a field named ${key}`,
          where[key],
          'Field names starting with $ are operators',
        );
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** { $gt: 5 } (operators), as opposed to { a: 1 } (an embedded document to match exactly). */
const isOperatorObject = (v) => isPlainObject(v) && Object.keys(v).some((k) => k.startsWith('$'));

function fail(message, pos) {
  throw new QuerySyntaxError(message, pos);
}

function unknown(kind, token, known) {
  const guess = closest(token.value, known);
  return new QuerySyntaxError(
    `Unknown ${kind} ${token.value}`,
    token.pos,
    guess ? `Did you mean ${guess}?` : `Known: ${known.join(', ')}`,
  );
}

function unknownKey(kind, key, pos, known, hint) {
  const guess = closest(key, known);
  return new QuerySyntaxError(
    `Unknown ${kind} ${key}`,
    pos,
    hint ?? (guess ? `Did you mean ${guess}?` : `Known: ${known.join(', ')}`),
  );
}

function describe(token) {
  if (token.type === 'eof') return 'the end of the query';
  if (token.type === 'string') return `the text ${JSON.stringify(token.value)}`;
  return `"${token.value}"`;
}
