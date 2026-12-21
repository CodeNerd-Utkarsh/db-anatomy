A **table** holds one kind of thing: here, the library's members. Each **row** is one member and each **column** is one fact about them, the same for every row.

In this app a table is a sheet in an Excel workbook (`library.xlsx`), and its column types live in a hidden `_schema` sheet.

Run the query to see the first five members. Then open the **Trace** tab and step through it: the engine reads rows from the top and stops after five.
