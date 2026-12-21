// One sentence per operator: what it does, shown when a plan node is selected.
// Covers both engines' plans (relational names in CamelCase, MongoDB's in capitals or $stages).

/** @type {Record<string, string>} */
export const OPERATOR_HELP = {
  // Relational
  TableScan: 'Reads every row of the table, in stored order.',
  IndexSeek:
    'Walks down the B+ tree to the first matching key, then reads leaves until the range ends: only matching rows are touched.',
  SingleRow: 'A SELECT without FROM: produces one empty row for the expressions to fill.',
  NestedLoopJoin:
    'For each row on the left, reads every row on the right and keeps the pairs that match the ON condition.',
  HashJoin:
    'Builds a hash table from one side keyed by the join column, then looks each row of the other side up in it.',
  Filter: 'Keeps only the rows for which the condition is true (WHERE, or HAVING after grouping).',
  Aggregate: 'Groups rows by the GROUP BY columns and computes COUNT, SUM, AVG, MIN and MAX for each group.',
  Sort: 'Orders the rows by the ORDER BY columns. It must see every row before it can return the first.',
  Project: 'Computes the SELECT list: picks and renames columns, evaluates expressions.',
  Distinct: 'Removes rows that are exact duplicates of a row already returned.',
  Limit: 'Stops after the first N rows (skipping OFFSET rows first). Operators below stop early too.',
  // Document (find)
  COLLSCAN: 'Collection scan: reads every document and checks the filter against each one.',
  IXSCAN:
    'Index scan: walks the B+ tree for the key range from the filter and returns the matching document ids.',
  FETCH: 'Loads each document found by the index scan, and re-checks the full filter on it.',
  SORT: 'Orders the documents by the sort keys. It must see every document first.',
  SKIP: 'Drops the first N documents.',
  LIMIT: 'Stops after N documents.',
  PROJECTION: 'Keeps or drops fields as the projection says (_id stays unless excluded).',
  // Document (aggregation stages)
  $match: 'Keeps the documents that match the filter. A $match at the start can use an index.',
  $project: 'Reshapes each document: keeps, drops or computes fields.',
  $group: 'Groups documents by _id and computes accumulators ($sum, $avg, …) for each group.',
  $sort: 'Orders the documents. It must see every document first.',
  $limit: 'Passes on only the first N documents.',
  $skip: 'Drops the first N documents.',
  $unwind: 'Outputs one document per element of an array field.',
  $lookup:
    'For each document, finds the matching documents in another collection and adds them as an array: a left outer join.',
  $count: 'Replaces the stream with one document holding the number of documents.',
};

/** @param {string} op */
export const helpFor = (op) => OPERATOR_HELP[op] ?? '';
