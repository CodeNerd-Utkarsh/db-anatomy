A plain `JOIN` drops a member with no loans: there's nothing to pair them with. A `LEFT JOIN` keeps every member, and fills the loan columns with `NULL` when there's no match.

So "members who never borrowed anything" is a left join where the loan is `NULL`.
