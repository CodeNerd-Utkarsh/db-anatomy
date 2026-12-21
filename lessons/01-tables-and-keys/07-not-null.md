`stars` was declared `NOT NULL`, so a review without stars is refused.

That's the point of a schema. The table says what a row must look like, and the database enforces it on every write, no matter which program does the writing. In the document lessons you'll see the other way of working: write first, and check later, if at all.
