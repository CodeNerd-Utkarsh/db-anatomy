`books` has an index on `year` (`idx_books_year`). An index is a sorted copy of one column, with a pointer back to each row, kept in a **B+ tree**.

To find 2015, the database walks down the tree, about like finding a word in a dictionary, and reads only the rows that match. Compare the cost with the last step, then open the **Index** tab and press **Play the race**.
