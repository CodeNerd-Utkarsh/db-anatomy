Query a nested field with a dotted path, `"address.city"`. There is no index on it, so this is a **collection scan** (`COLLSCAN` in the plan): every document read, 40 examined.
