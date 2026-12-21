In tables, a book's authors needed a third table and two joins. Here each book **embeds** its authors: an array of `{ _id, name }` inside the book.

One read gets the book *and* its authors. No join.
