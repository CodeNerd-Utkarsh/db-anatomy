// FR-API-4: an OpenAPI 3.1 description of the API, served at GET /api/openapi.json.
// Written by hand, next to the routes in app.js; a test checks that every route is described here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The trace's own JSON Schema (docs/schema/trace-v1.json). OpenAPI 3.1 uses the same JSON Schema dialect.
const traceSchema = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'docs', 'schema', 'trace-v1.json'), 'utf8'),
);

const json = (schema) => ({ 'application/json': { schema } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const ok = (description, schema) => ({ description, content: json(schema) });
const errors = {
  400: { description: 'Bad request, SQL syntax error or constraint violation', content: json(ref('Error')) },
  404: { description: 'No database with that name', content: json(ref('Error')) },
};
const nameParam = {
  name: 'name',
  in: 'path',
  required: true,
  description: 'Database name: the file name without .xlsx, or the folder name',
  schema: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$' },
};

/** The index routes, the same for both models. */
const indexPaths = (model) => ({
  [`/api/${model}/{name}/indexes`]: {
    get: {
      summary:
        "The database's indexes: name, table or collection, columns, unique; implicit marks the primary key's or _id's own",
      parameters: [nameParam],
      responses: {
        200: ok('Indexes', {
          type: 'object',
          properties: {
            indexes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  source: { type: 'string' },
                  columns: { type: 'array', items: { type: 'string' } },
                  unique: { type: 'boolean' },
                  implicit: { type: 'boolean' },
                },
              },
            },
          },
        }),
        ...errors,
      },
    },
  },
  [`/api/${model}/{name}/indexes/{source}/{index}`]: {
    get: {
      summary:
        "One index's B+ tree, built as a query's seek builds it, so a seek's path names the same nodes",
      parameters: [
        nameParam,
        {
          name: 'source',
          in: 'path',
          required: true,
          schema: { type: 'string' },
          description: 'Table or collection',
        },
        { name: 'index', in: 'path', required: true, schema: { type: 'string' } },
      ],
      responses: {
        200: ok(
          'The tree: internal nodes have keys and children; leaves have keys, the rows (or document positions) per key, and next',
          {
            type: 'object',
            properties: {
              name: { type: 'string' },
              source: { type: 'string' },
              columns: { type: 'array', items: { type: 'string' } },
              rows: { type: 'integer', description: 'Rows or documents in the source' },
              ids: { type: 'array', description: 'Documents: _id at each position' },
              tree: { type: 'object' },
            },
          },
        ),
        ...errors,
      },
    },
  },
});

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'DB Anatomy API',
    version: '0.1.0',
    description:
      'Local API for DB Anatomy. The server binds to 127.0.0.1 only (FR-API-3). Relational databases are Excel workbooks; document databases are folders of JSON files.',
  },
  servers: [{ url: 'http://127.0.0.1:3001' }],
  paths: {
    '/api/health': {
      get: { summary: 'Is the server up?', responses: { 200: ok('Server is running', { type: 'object' }) } },
    },
    '/api/databases': {
      get: {
        summary: 'List every database on disk',
        responses: { 200: ok('Databases, relational first', { type: 'array', items: ref('DatabaseInfo') }) },
      },
      post: {
        summary: 'Create an empty database: a workbook with no sheets, or an empty folder',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['model', 'name'],
                properties: {
                  model: { type: 'string', enum: ['relational', 'document'] },
                  name: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 201: ok('{ created, databases }', { type: 'object' }), ...errors },
      },
    },
    ...Object.fromEntries(
      ['relational', 'document'].flatMap((model) => {
        const kind = model === 'relational' ? 'workbook' : 'JSON folder';
        return [
          [
            `/api/databases/${model}/{name}/rename`,
            {
              post: {
                summary: `Rename a ${kind} database (not one of your opened files)`,
                parameters: [nameParam],
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: { type: 'object', required: ['to'], properties: { to: { type: 'string' } } },
                    },
                  },
                },
                responses: { 200: ok('{ renamed, databases }', { type: 'object' }), ...errors },
              },
            },
          ],
          [
            `/api/databases/${model}/{name}`,
            {
              delete: {
                summary: `Delete a ${kind} database and everything in it (not one of your opened files)`,
                parameters: [nameParam],
                responses: { 200: ok('{ deleted, databases }', { type: 'object' }), ...errors },
              },
            },
          ],
        ];
      }),
    ),
    '/api/lessons': {
      get: {
        summary: 'Lessons in the lessons/ folder: id, title, summary, model, database, number of steps',
        responses: { 200: ok('Lessons', { type: 'array', items: { type: 'object' } }) },
      },
    },
    '/api/lessons/{id}': {
      get: {
        summary: 'One lesson with its steps: Markdown text, prefilled query, expected outcome',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: ok('The lesson', { type: 'object' }), ...errors },
      },
    },
    '/api/lessons/{id}/steps/{n}/run': {
      post: {
        summary: 'Run step n (from 1) in a sandbox and check its expected outcome (nothing is saved)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'n', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { query: { type: 'string', description: "Defaults to the step's own query" } },
              },
            },
          },
        },
        responses: {
          200: ok('results or error, transaction, and check: { pass, lines }', { type: 'object' }),
          ...errors,
        },
      },
    },
    '/api/lessons/{id}/steps/{n}/indexes': {
      get: {
        summary: 'Indexes in the lesson sandbox after step n',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'n', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        responses: { 200: ok('{ indexes }', { type: 'object' }), ...errors },
      },
    },
    '/api/lessons/{id}/steps/{n}/indexes/{source}/{index}': {
      get: {
        summary: 'One index of the lesson sandbox after step n, with its B+ tree',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'n', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
          { name: 'source', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'index', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: ok('The index and its tree', { type: 'object' }), ...errors },
      },
    },
    '/api/compare': {
      get: {
        summary: 'Compare mode: the scenarios (id, title, task)',
        responses: { 200: ok('Scenarios', { type: 'array', items: { type: 'object' } }) },
      },
    },
    '/api/compare/{id}': {
      get: {
        summary: 'Run a compare scenario both ways on fresh copies of the library sample (nothing is saved)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: ok('The scenario, and each side: its steps with results (or an error), and totals', {
            type: 'object',
          }),
          ...errors,
        },
      },
    },
    '/api/files': {
      get: {
        summary:
          'List a folder on this computer: sub-folders and .xlsx workbooks (names only), for the Open file dialog',
        parameters: [
          {
            name: 'path',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Absolute path; the home folder when left out',
          },
        ],
        responses: {
          200: ok('The folder', {
            type: 'object',
            properties: {
              path: { type: 'string' },
              parent: { type: ['string', 'null'] },
              home: { type: 'string' },
              jsonFiles: { type: 'integer', description: 'How many .json files the folder holds' },
              entries: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    path: { type: 'string' },
                    kind: { enum: ['folder', 'workbook'] },
                  },
                },
              },
            },
          }),
          ...errors,
        },
      },
    },
    '/api/opened': {
      post: {
        summary: 'Open your own file where it is: an .xlsx workbook or a folder of .json files',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['path'],
                properties: { path: { type: 'string', description: 'Absolute path' } },
              },
            },
          },
        },
        responses: {
          200: ok('Opened (or already open); the new list of databases', {
            type: 'object',
            properties: {
              opened: {
                type: 'object',
                properties: {
                  model: { enum: ['relational', 'document'] },
                  name: { type: 'string' },
                  path: { type: 'string' },
                },
              },
              databases: { type: 'array', items: ref('DatabaseInfo') },
            },
          }),
          ...errors,
        },
      },
    },
    ...Object.fromEntries(
      ['relational', 'document'].map((model) => [
        `/api/opened/${model}/{name}`,
        {
          delete: {
            summary: `Close an opened ${model === 'relational' ? 'workbook' : 'JSON folder'}: forget it. The file itself is not touched.`,
            parameters: [nameParam],
            responses: { 200: ok('Closed; the new list of databases', { type: 'object' }), ...errors },
          },
        },
      ]),
    ),
    '/api/databases/{name}/reset': {
      post: {
        summary: 'Reset a bundled sample (both its workbook and JSON folder) to how it shipped',
        parameters: [nameParam],
        responses: {
          200: ok('Reset; the new list of databases', {
            type: 'object',
            properties: {
              reset: { type: 'string' },
              databases: { type: 'array', items: ref('DatabaseInfo') },
            },
          }),
          ...errors,
        },
      },
    },
    '/api/relational/{name}': {
      get: {
        summary: 'Load a workbook: tables, rows, indexes, and problems found in the file',
        parameters: [nameParam],
        responses: { 200: ok('The database', ref('RelationalDatabase')), ...errors },
      },
    },
    '/api/relational/{name}/query': {
      post: {
        summary: 'Run SQL. Writes are saved to the workbook; on any error nothing is saved',
        parameters: [nameParam],
        requestBody: { required: true, content: json(ref('QueryRequest')) },
        responses: {
          200: ok('One result per statement', {
            type: 'object',
            required: ['results'],
            properties: {
              results: { type: 'array', items: ref('Result') },
              version: { type: 'number', description: 'New file version, when something was saved' },
            },
          }),
          ...errors,
        },
      },
    },
    '/api/relational/{name}/explain': {
      post: {
        summary: 'The plan of each statement, without running it',
        parameters: [nameParam],
        requestBody: { required: true, content: json(ref('QueryRequest')) },
        responses: {
          200: ok('One plan per statement', {
            type: 'object',
            properties: { results: { type: 'array', items: ref('Result') } },
          }),
          ...errors,
        },
      },
    },
    '/api/relational/{name}/status': {
      get: {
        summary: 'Has the workbook changed on disk (e.g. saved from Excel) since a version?',
        parameters: [nameParam, { $ref: '#/components/parameters/version' }],
        responses: { 200: ok('Current version', ref('FileStatus')), ...errors },
      },
    },
    '/api/document/{name}': {
      get: {
        summary: 'Load a document database: its collections and _meta.json',
        parameters: [nameParam],
        responses: {
          200: ok('The database', {
            type: 'object',
            properties: {
              name: { type: 'string' },
              collections: {
                type: 'object',
                additionalProperties: { type: 'array', items: { type: 'object' } },
              },
              meta: { type: 'object' },
              version: { type: 'number' },
            },
          }),
          ...errors,
        },
      },
    },
    '/api/document/{name}/query': {
      post: {
        summary:
          'Run a MongoDB-style query (db.<collection>.<method>(…)). Writes are saved to the JSON files',
        description:
          'As in MongoDB, a write over many documents is not a transaction: if it fails partway, the documents changed before the error stay changed and are saved. The error lists them in `completed`.',
        parameters: [nameParam],
        requestBody: {
          required: true,
          content: json({
            type: 'object',
            required: ['query'],
            properties: {
              query: {
                type: 'string',
                description: 'One or more operations, e.g. db.books.find({ year: { $gt: 2000 } })',
              },
              trace: { type: 'boolean', default: false },
              index: {
                type: 'boolean',
                default: true,
                description: 'false: never use an index (COLLSCAN), to compare plans',
              },
            },
          }),
        },
        responses: {
          200: ok('One result per operation', {
            type: 'object',
            properties: {
              results: { type: 'array', items: ref('DocumentResult') },
              version: { type: 'number' },
            },
          }),
          ...errors,
        },
      },
    },
    ...indexPaths('relational'),
    ...indexPaths('document'),
    '/api/document/{name}/shape': {
      get: {
        summary:
          'Inferred shape of each collection: every field path, its types, and the share of documents that have it',
        parameters: [nameParam],
        responses: {
          200: ok('Shapes by collection', {
            type: 'object',
            properties: {
              collections: {
                type: 'object',
                additionalProperties: {
                  type: 'object',
                  properties: {
                    documents: { type: 'integer' },
                    fields: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          path: {
                            type: 'string',
                            description: 'a.b for nested objects, items[].qty inside arrays',
                          },
                          types: {
                            type: 'object',
                            additionalProperties: { type: 'integer' },
                            description: 'Documents holding each type',
                          },
                          present: { type: 'integer' },
                          percent: { type: 'number' },
                          mixed: { type: 'boolean', description: 'More than one type besides null' },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
          ...errors,
        },
      },
    },
    '/api/document/{name}/status': {
      get: {
        summary: 'Has any file in the folder changed since a version?',
        parameters: [nameParam, { $ref: '#/components/parameters/version' }],
        responses: { 200: ok('Current version', ref('FileStatus')), ...errors },
      },
    },
    '/api/openapi.json': {
      get: {
        summary: 'This description',
        responses: { 200: ok('OpenAPI 3.1 document', { type: 'object' }) },
      },
    },
  },
  components: {
    parameters: {
      version: {
        name: 'version',
        in: 'query',
        required: false,
        description: 'The version the client last saw',
        schema: { type: 'number' },
      },
    },
    schemas: {
      DatabaseInfo: {
        type: 'object',
        required: ['name', 'model', 'version'],
        properties: {
          name: { type: 'string' },
          model: { enum: ['relational', 'document'] },
          version: {
            type: ['number', 'null'],
            description:
              'Last-modified time; changes when the file does (null: an opened file that is missing)',
          },
          opened: { type: 'boolean', description: 'One of your own files, opened where it is (FR-STO-7)' },
          path: { type: 'string', description: 'Where an opened file is' },
          sample: { type: 'boolean', description: 'A bundled sample, so it can be reset (FR-STO-6)' },
          missing: { type: 'boolean', description: 'An opened file that was moved or deleted' },
        },
      },
      FileStatus: {
        type: 'object',
        required: ['version', 'changed'],
        properties: { version: { type: 'number' }, changed: { type: 'boolean' } },
      },
      Column: {
        type: 'object',
        required: ['name', 'type'],
        properties: {
          name: { type: 'string' },
          type: { enum: ['INTEGER', 'REAL', 'TEXT', 'BOOLEAN', 'DATE'] },
          pk: { type: 'boolean' },
          notNull: { type: 'boolean' },
          unique: { type: 'boolean' },
          fk: {
            type: 'object',
            properties: {
              table: { type: 'string' },
              column: { type: 'string' },
              onDelete: { enum: ['RESTRICT', 'CASCADE'] },
            },
          },
        },
      },
      RelationalDatabase: {
        type: 'object',
        required: ['name', 'tables', 'indexes'],
        properties: {
          name: { type: 'string' },
          tables: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                columns: { type: 'array', items: ref('Column') },
                rows: { type: 'array', items: { type: 'object' } },
              },
            },
          },
          indexes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                table: { type: 'string' },
                columns: { type: 'array', items: { type: 'string' } },
                unique: { type: 'boolean' },
              },
            },
          },
          diagnostics: {
            type: 'array',
            items: { type: 'object' },
            description: 'Problems found in the file, with cell positions',
          },
          version: { type: 'number' },
        },
      },
      QueryRequest: {
        type: 'object',
        required: ['sql'],
        properties: {
          sql: { type: 'string', description: 'One or more statements, separated by ;' },
          trace: {
            type: 'boolean',
            default: false,
            description: 'Return a step-by-step trace for each SELECT',
          },
          join: { enum: ['auto', 'nested', 'hash'], default: 'auto', description: 'Force a join algorithm' },
          index: {
            type: 'boolean',
            default: true,
            description: 'false: never use an index (to compare plans)',
          },
        },
      },
      Result: {
        type: 'object',
        required: ['changed'],
        description:
          'The outcome of one statement. SELECT and EXPLAIN fill columns and rows; writes fill affected and changes.',
        properties: {
          changed: { type: 'boolean' },
          message: { type: 'string' },
          affected: { type: 'integer' },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                table: { type: 'string' },
                kind: { enum: ['insert', 'update', 'delete'] },
                before: { type: ['object', 'null'] },
                after: { type: ['object', 'null'] },
              },
            },
          },
          columns: {
            type: 'array',
            items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string' } } },
          },
          rows: { type: 'array', items: { type: 'array' } },
          plan: { $ref: '#/components/schemas/Trace/$defs/planNode' },
          stats: { $ref: '#/components/schemas/Trace/$defs/stats' },
          explain: { type: 'boolean', description: 'EXPLAIN: plan only, nothing ran' },
          trace: ref('Trace'),
        },
      },
      DocumentResult: {
        type: 'object',
        required: ['changed'],
        description:
          'find/findOne fill documents; countDocuments fills count; writes fill message, changes and their counts.',
        properties: {
          changed: { type: 'boolean' },
          documents: { type: 'array', items: { type: 'object' } },
          count: { type: 'integer' },
          explain: { type: 'boolean', description: '.explain(): plan and counts, no documents' },
          name: { type: 'string', description: 'createIndex/dropIndex: the index name' },
          message: { type: 'string' },
          matched: { type: 'integer' },
          modified: { type: 'integer' },
          deleted: { type: 'integer' },
          insertedIds: { type: 'array', items: { type: ['string', 'number'] } },
          upsertedId: { type: ['string', 'number'] },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                collection: { type: 'string' },
                kind: { enum: ['insert', 'update', 'delete'] },
                before: { type: ['object', 'null'] },
                after: { type: ['object', 'null'] },
              },
            },
          },
          plan: { $ref: '#/components/schemas/Trace/$defs/planNode' },
          stats: { $ref: '#/components/schemas/Trace/$defs/stats' },
          trace: ref('Trace'),
        },
      },
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['message'],
            properties: {
              kind: { enum: ['syntax', 'sql', 'document', 'storage', 'request', 'internal'] },
              collection: { type: 'string' },
              completed: {
                type: 'array',
                items: { type: 'object' },
                description: 'Document writes done before the error (kept and saved)',
              },
              message: { type: 'string' },
              code: { type: 'string' },
              line: { type: 'integer' },
              col: { type: 'integer' },
              offset: { type: 'integer' },
              hint: { type: 'string' },
              table: { type: 'string' },
              column: { type: 'string' },
              row: { type: 'integer', description: '0-based row the error is about' },
              constraint: { type: 'string', description: 'PK, UNIQUE, NOT NULL, TYPE or FK' },
            },
          },
        },
      },
      Trace: traceSchema,
    },
  },
};
