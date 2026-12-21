Now a transaction where the second statement fails: the insert reuses id 1.

The update before it worked, but the transaction is now **aborted**. That's the point: a transaction is one unit, so a failure anywhere means none of it should land.
