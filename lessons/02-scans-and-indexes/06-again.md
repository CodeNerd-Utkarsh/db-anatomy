Run the query from step 1 again. Same rows, but the plan now starts with an **IndexSeek** on `idx_members_city`, and it examines only the 6 members it returns.

Look at the **Index** tab: the tree you just built, with the seek's path through it.
