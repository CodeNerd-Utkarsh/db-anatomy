`JOIN … ON` says how rows match: a loan goes with the book whose `id` is the loan's `book_id`.

Open the **Plan** tab: each join is a box with two inputs, and the numbers on the edges show how many rows flow between them. The **Trace** shows the engine pairing rows one by one.
