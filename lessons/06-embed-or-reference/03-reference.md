Loans don't embed the member: they hold a `member_id`, a **reference**, like a foreign key. A member has many loans, and they keep coming; embedding them all in the member would make it grow without end.

There's an index on `member_id`, so finding one member's loans is a seek.
