Because the index is **sorted**, a range is one seek to where 2010 would be, then a walk along the leaves until the years pass 2012.

That's what a B+ tree is for: the leaves are linked in order, so the walk never goes back up the tree.
