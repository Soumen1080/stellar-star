# Migration identity and order

`migrations/manifest.json` defines execution order. Its `sequence` starts at 1 and has no gaps. Each SQL file has one immutable ID and a SHA-256 digest of its contents with LF line endings. The `checksum` field stores the first 16 hex digits of that digest. Files can share a numeric display version.

For a new database, generate `supabase-setup.sql` with `node scripts/generate-setup.mjs` and run it once in the Supabase SQL Editor. For an existing database, set `SUPABASE_DB_URL` (or `DATABASE_URL`) to its PostgreSQL connection and run the migration tool with the database owner and `psql` on PATH.

```sh
node scripts/migrate.mjs --verify-manifest
node scripts/migrate.mjs --status
node scripts/migrate.mjs --dry-run
node scripts/migrate.mjs
node scripts/migrate.mjs --check
```

The private `stellar_migrations.applied` ledger keys commits by immutable ID and unique sequence. The runner commits each migration together with its ledger row. After an interrupted upgrade, run the same command from the same release to resume. If the database checksum conflicts with the manifest, identify the exact committed release before proceeding.

Databases built with the legacy `public.schema_migrations` ledger need a one-time adoption. Check deployment logs, release artifacts and database objects to verify the exact installed manifest prefix. The old numeric key could conceal a second migration with the same prefix. The migration 0021 backfill also wrote placeholders, so a legacy row alone cannot establish a complete prefix. After verification, run `node scripts/migrate.mjs --adopt-through <last-applied-id>`. Use `--dry-run` with the same arguments to validate the plan first. If there is a gap in the verified history, reconcile it against the deployed schema and application data before adopting.

## Correct an existing release

1. Restore the released SQL file and its original manifest entry if either has changed. Keep all existing sequences, IDs and checksums.
2. Add a new SQL file that corrects the installed state and preserves existing rows. Use an unused filename and ID. Append it with the next sequence, its display version, both LF-normalized checksums and a description. Increment `totalMigrations`.
3. Verify the manifest, regenerate the installer, and exercise the upgrade from a database at the affected release. Review both installation paths before distributing the correction.
