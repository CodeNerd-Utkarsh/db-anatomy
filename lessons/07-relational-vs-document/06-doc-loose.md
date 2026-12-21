The same write in the document engine is accepted.

Neither model is better; they make different promises:

- **Tables**: the database guards the shape of your data and stores each fact once. Reads that span tables need joins.
- **Documents**: data is stored the way it's read, and its shape is up to you. Keeping copies consistent is up to you too.

**Compare** mode puts six of these trade-offs side by side.
