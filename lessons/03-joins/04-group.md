Who borrows the most? Join each loan to its member, then `GROUP BY` the member and `COUNT(*)` the rows in each group.

In the **Plan**, the Aggregate box takes in 150 rows and sends out one per member.
