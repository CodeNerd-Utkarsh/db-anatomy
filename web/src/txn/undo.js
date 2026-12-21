// The undo log in words (FR-TXN-1).

/** How one undo-log entry would reverse its write, in words. */
export function undoText(entry) {
  if (entry.kind === 'schema') return `reverse “${entry.sql}”`;
  const record = entry.after ?? entry.before ?? {};
  const where = entry.table ?? entry.collection;
  if ('_id' in record) {
    const doc = `${where} document _id ${JSON.stringify(record._id)}`;
    if (entry.kind === 'insert') return `delete the inserted ${doc}`;
    if (entry.kind === 'delete') return `insert the deleted ${doc} back`;
    return `put back the old version of ${doc}`;
  }
  // A row is named by its id, or else by its first two fields (a composite key, like order_items).
  const key =
    'id' in record
      ? `id ${record.id}`
      : Object.entries(record)
          .slice(0, 2)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ');
  if (entry.kind === 'insert') return `delete the inserted ${entry.table} row (${key})`;
  if (entry.kind === 'delete') return `insert the deleted ${entry.table} row (${key}) back`;
  const fields = Object.keys(entry.after ?? {}).filter(
    (k) => JSON.stringify(entry.after[k]) !== JSON.stringify(entry.before?.[k]),
  );
  const back = fields.map((k) => `${k} = ${JSON.stringify(entry.before?.[k] ?? null)}`).join(', ');
  return `set ${back || 'nothing'} on ${entry.table} ${key}`;
}

/** The statements that end a transaction, per engine. */
export const TXN_COMMANDS = {
  relational: { commit: 'COMMIT', abort: 'ROLLBACK', begin: 'BEGIN' },
  document: {
    commit: 'session.commitTransaction()',
    abort: 'session.abortTransaction()',
    begin: 'session.startTransaction()',
  },
};
