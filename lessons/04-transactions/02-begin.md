`BEGIN` opens a **transaction**. From here, changes go to a working copy and are recorded in an **undo log**; the file on disk isn't touched until `COMMIT`.

Run it, then open the **Transaction** tab: one change, with the row before and after.
