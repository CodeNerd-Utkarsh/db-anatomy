Find the members who live in Eastvale. Nothing tells the database where those rows are, so it does the only thing it can: a **table scan**. It reads every row and keeps the ones that match.

Run it and look at the cost bar: **40 examined** to return 6. Step through the **Trace** to watch each row get read, then kept or discarded.
