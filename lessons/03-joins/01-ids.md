Look at one loan. It doesn't say *which* book or *who* borrowed it, only `book_id` and `member_id`.

That's on purpose. Each fact is stored once, in its own table: a member's name lives in `members`, a book's title in `books`. To answer a question that spans them, you **join**.
