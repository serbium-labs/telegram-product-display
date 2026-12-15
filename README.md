# telegram-product-display

## SQLite catalog import

The first database stage adds a versioned SQLite schema without changing the
public JSON-backed catalog. Set `SQLITE_DATABASE_PATH` to the desired database
file (the default is `data/app.sqlite`) and run:

```bash
npm run db:migrate
npm run db:import-catalog
```

The import validates the existing JSON catalog and gallery files, preserves the
existing item IDs and image relationships, and uses an idempotent transaction.
Existing database rows are not overwritten on repeated imports. Keep the
SQLite file and its `-wal`/`-shm` files on persistent Docker storage.
