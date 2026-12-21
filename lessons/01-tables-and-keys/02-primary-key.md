Every member has an `id`, and no two members share one. That column is the table's **primary key**: the one value that identifies a row.

The database keeps an index on it (`members_pkey`, a B+ tree), so finding member 7 doesn't mean reading all 40 rows. Run it, then look at the cost: **1 examined**. The **Index** tab shows the seek going down the tree.
