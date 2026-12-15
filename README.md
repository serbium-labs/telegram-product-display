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

## Administrator authentication

Set `JWT_SECRET` to a random value of at least 32 characters. In production,
also set `COOKIE_SECURE=true`. Create an administrator interactively so the
password is not present in shell history:

```bash
npm run admin:create -- --username admin
```

The access JWT lasts 10 minutes. The refresh token lasts 7 days, is stored in
an HttpOnly SameSite=Strict cookie, and is rotated on every refresh. Refresh
token history is stored by family, so reuse of a rotated token revokes the
whole session family. Every protected request also checks the active SQLite
session, which makes logout and session revocation immediate for existing
access tokens.

`POST /api/v1/admin/auth/sessions/revoke-all` accepts `keepCurrent=true` to
keep the calling session; the default revokes every session, including the
calling one.
