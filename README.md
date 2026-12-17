# telegram-product-display

## Local setup

Install dependencies and copy `.env.example` to `.env`. Set a random
`JWT_SECRET` with at least 32 characters and sufficient entropy. Never commit
`.env` or put real credentials in `.env.example`.

```bash
npm ci
npm run db:migrate
npm run db:import-catalog
npm run admin:create -- --username admin
npm run dev
```

Open the storefront at `/` and the administrator interface at `/admin`.

## SQLite catalog import

The first database stage adds a versioned SQLite schema without changing the
public JSON-backed catalog. Set `SQLITE_DATABASE_PATH` to the desired database
file (the default is `data/app.sqlite`) and run:

The import command is idempotent and can be run repeatedly:

```bash
npm run db:import-catalog
```

The import validates the existing JSON catalog and gallery files, preserves the
existing item IDs and image relationships, and uses an idempotent transaction.
Existing database rows are not overwritten on repeated imports. Keep the
SQLite file and its `-wal`/`-shm` files on persistent Docker storage.

After import, SQLite is the only runtime catalog source. If the database is
empty, the server reports the catalog as unavailable; it does not silently
fall back to JSON. Public catalog reads return visible items only. The admin
catalog API can list hidden items and uses `If-Match-Revision` for optimistic
locking on PATCH, hide, and show operations.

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

## Production and Docker

Production requires:

- `NODE_ENV=production`;
- `JWT_SECRET` with at least 32 high-entropy characters;
- `COOKIE_SECURE=true`;
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_TARGET_USERNAME`, and an HTTPS
  `PUBLIC_APP_URL` when purchase handoff is enabled;
  `PUBLIC_APP_URL` is used only for public absolute links and purchase previews and must use HTTPS in production.
  Set `ADMIN_ALLOWED_ORIGINS` separately to a comma-separated list of exact admin origins (scheme, host, optional port; no paths or trailing slash).
  For local Docker testing, explicitly set `ADMIN_ALLOWED_ORIGINS=http://localhost:3000`, while keeping `PUBLIC_APP_URL` set to the current public HTTPS URL.
  Production has no implicit localhost allowance. An empty allowlist rejects requests carrying an Origin header; clients without Origin still require the existing authentication and cookie protections.
- persistent storage for `SQLITE_DATABASE_PATH` and `GALLERY_ROOT_PATH`.

The Docker image runs the compiled, idempotent migration/import command before
starting the server. On a fresh persistent volume it imports the packaged
JSON and gallery data; on later restarts it does not overwrite existing
runtime rows or remove images. The Compose configuration persists SQLite in
`app-runtime-data` and mounts `./data` for the catalog/image storage. Keep
both the SQLite files (`.sqlite`, `-wal`, `-shm`) and `data/gallery` in backups.

For backup, stop writes or stop the container, then copy the SQLite database
including its WAL/SHM companions and the complete gallery directory. Restore
the database and gallery together before starting the service. Run
`npm run db:import-catalog` only when intentionally importing missing source
rows; it does not overwrite changed runtime records.

The server exposes `GET /api/health` for a basic container smoke check.
