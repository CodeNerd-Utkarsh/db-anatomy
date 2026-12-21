// The shapes the parser produces (an AST, "abstract syntax tree").
// For example  SELECT title FROM books WHERE year > 2000  becomes:
//
//   { type: 'select',
//     columns: [{ expr: { type: 'column', name: 'title' } }],
//     from:    { name: 'books' },
//     where:   { type: 'binary', op: '>', left: { type: 'column', name: 'year' },
//                                          right: { type: 'literal', value: 2000 } } }
//
// Every node has `pos` (where it starts in the SQL text), so later errors can point at it.

/**
 * @typedef {import('./tokenizer.js').Pos} Pos
 *
 * ── Expressions ──
 * @typedef {{ type: 'literal', value: string | number | boolean | null, pos: Pos }} Literal
 * @typedef {{ type: 'column', table?: string, name: string, pos: Pos }} ColumnRef   a or t.a
 * @typedef {{ type: 'star', table?: string, pos: Pos }} Star                        * or t.*
 * @typedef {{ type: 'unary', op: '-' | 'NOT', operand: Expr, pos: Pos }} Unary
 * @typedef {'OR' | 'AND' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '+' | '-' | '*' | '/' | '%' | '||'} BinaryOp
 * @typedef {{ type: 'binary', op: BinaryOp, left: Expr, right: Expr, pos: Pos }} Binary
 * @typedef {{ type: 'isNull', expr: Expr, not: boolean, pos: Pos }} IsNull          x IS [NOT] NULL
 * @typedef {{ type: 'in', expr: Expr, list: Expr[], not: boolean, pos: Pos }} In    x [NOT] IN (…)
 * @typedef {{ type: 'like', expr: Expr, pattern: Expr, not: boolean, pos: Pos }} Like
 * @typedef {{ type: 'between', expr: Expr, low: Expr, high: Expr, not: boolean, pos: Pos }} Between
 * @typedef {{ type: 'call', name: string, args: Expr[], distinct: boolean, pos: Pos }} Call   COUNT(*), SUM(x)…
 * @typedef {Literal | ColumnRef | Star | Unary | Binary | IsNull | In | Like | Between | Call} Expr
 *
 * ── SELECT ──
 * @typedef {{ name: string, alias?: string, pos: Pos }} TableRef
 * @typedef {{ kind: 'INNER' | 'LEFT', table: TableRef, on: Expr, pos: Pos }} Join
 * @typedef {{ expr: Expr, alias?: string }} SelectItem
 * @typedef {{ expr: Expr, direction: 'ASC' | 'DESC' }} OrderItem
 * @typedef {{
 *   type: 'select', distinct: boolean, columns: SelectItem[], from: TableRef | null, joins: Join[],
 *   where: Expr | null, groupBy: Expr[], having: Expr | null, orderBy: OrderItem[],
 *   limit: number | null, offset: number | null, pos: Pos }} Select
 *
 * ── Writes ──
 * @typedef {{ type: 'insert', table: TableRef, columns: string[] | null, rows: Expr[][], pos: Pos }} Insert
 * @typedef {{ type: 'update', table: TableRef, set: { column: string, value: Expr }[], where: Expr | null, pos: Pos }} Update
 * @typedef {{ type: 'delete', table: TableRef, where: Expr | null, pos: Pos }} Delete
 *
 * ── DDL ──
 * @typedef {'RESTRICT' | 'CASCADE'} OnDelete
 * @typedef {{ table: string, column: string, onDelete: OnDelete }} References
 * @typedef {{
 *   name: string, dataType: import('../types.js').ColumnType, pk: boolean, notNull: boolean, unique: boolean,
 *   default?: Expr, references?: References, pos: Pos }} ColumnDef
 * @typedef {{ columns: string[], table: string, refColumns: string[], onDelete: OnDelete }} ForeignKeyDef
 * @typedef {{
 *   type: 'createTable', name: string, columns: ColumnDef[], primaryKey: string[] | null,
 *   foreignKeys: ForeignKeyDef[], uniques: string[][], pos: Pos }} CreateTable
 * @typedef {{ type: 'dropTable', name: string, ifExists: boolean, pos: Pos }} DropTable
 * @typedef {{ type: 'alterTable', table: string, column: ColumnDef, pos: Pos }} AlterTable
 * @typedef {{ type: 'createIndex', name: string, table: string, columns: string[], unique: boolean, pos: Pos }} CreateIndex
 * @typedef {{ type: 'dropIndex', name: string, ifExists: boolean, pos: Pos }} DropIndex
 *
 * ── Other ──
 * @typedef {{ type: 'explain', statement: Select | Insert | Update | Delete, pos: Pos }} Explain
 * @typedef {{ type: 'begin' | 'commit' | 'rollback', pos: Pos }} TransactionControl
 *
 * @typedef {Select | Insert | Update | Delete | CreateTable | DropTable | CreateIndex | DropIndex | AlterTable | Explain | TransactionControl} Statement
 */

export {};
