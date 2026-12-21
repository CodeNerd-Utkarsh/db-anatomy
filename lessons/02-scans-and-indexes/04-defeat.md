Same answer, but `year + 0` is no longer the column the index sorted: it's a value the database has to work out for each row first. So it falls back to a scan.

Real databases behave the same way. Wrapping an indexed column in a function or a sum (`LOWER(email)`, `price * 1.2`) usually means a full scan.
