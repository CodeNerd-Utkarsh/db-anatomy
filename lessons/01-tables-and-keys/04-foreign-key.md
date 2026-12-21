A loan belongs to a member. `loans.member_id` is a **foreign key**: it must hold the `id` of a real row in `members`.

Try to lend a book to member 999, who doesn't exist. The database checks the reference before it writes, so a loan can never point at nobody.
