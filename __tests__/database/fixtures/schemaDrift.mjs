import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { fileURLToPath } from "node:url";
import { migrateDatabase, validateMigrationManifest } from "../../../scripts/migrate.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const setupPath = path.join(root, "supabase-setup.sql");
const { manifest, valid, errors } = validateMigrationManifest();
assert.ok(valid, errors.join("\n"));
const migrations = manifest.migrations;
const sources = migrations.map(({ filename }) => fs.readFileSync(
  path.join(root, "migrations", filename), "utf8"
));

const platform = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE PUBLICATION supabase_realtime;
  CREATE SCHEMA storage;
  CREATE TABLE storage.buckets (
    id text PRIMARY KEY, name text, public boolean, file_size_limit integer, allowed_mime_types text[]
  );
`;

// Use PostgreSQL's deparsers and named roles, since OIDs are installation-local.
// Compare privileges as individual entries so ACL and role-array order is immaterial.
const catalogQuery = `
  WITH relations AS (
    SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S', 'v', 'm')
  ), routines AS (
    SELECT p.*, p.oid::regprocedure::text AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind = 'f'
    AND NOT EXISTS (
      SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
      AND d.objid = p.oid AND d.deptype = 'e'
    )
  )
  SELECT 'table ' || relname AS object,
         jsonb_build_array(relkind, pg_get_userbyid(relowner), relrowsecurity,
           relforcerowsecurity, relreplident, pg_get_partkeydef(oid),
           pg_get_expr(relpartbound, oid), (SELECT inhparent::regclass::text
             FROM pg_inherits WHERE inhrelid = relations.oid LIMIT 1)) AS definition
  FROM relations
  UNION ALL
  SELECT 'column ' || c.relname || '.' || a.attname,
         jsonb_build_array(format_type(a.atttypid, a.atttypmod), a.attnotnull,
           pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated, a.attnum)
  FROM relations c JOIN pg_attribute a ON a.attrelid = c.oid
  LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
  WHERE a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'function ' || signature, jsonb_build_array(pg_get_functiondef(oid), pg_get_userbyid(proowner))
  FROM routines
  UNION ALL
  SELECT 'policy ' || tablename || '.' || policyname,
         jsonb_build_array(permissive, cmd, ARRAY(SELECT r FROM unnest(roles) r ORDER BY r), qual, with_check)
  FROM pg_policies WHERE schemaname = 'public'
  UNION ALL
  SELECT 'constraint ' || c.relname || '.' || k.conname,
         jsonb_build_array(pg_get_constraintdef(k.oid), k.convalidated)
  FROM relations c JOIN pg_constraint k ON k.conrelid = c.oid
  UNION ALL
  SELECT 'index ' || c.relname || '.' || i.relname, to_jsonb(pg_get_indexdef(i.oid))
  FROM relations c JOIN pg_index x ON x.indrelid = c.oid JOIN pg_class i ON i.oid = x.indexrelid
  UNION ALL
  SELECT 'trigger ' || c.relname || '.' || t.tgname, jsonb_build_array(pg_get_triggerdef(t.oid), t.tgenabled)
  FROM relations c JOIN pg_trigger t ON t.tgrelid = c.oid WHERE NOT t.tgisinternal AND t.tgparentid = 0
  UNION ALL
  SELECT 'publication ' || tablename || '.' || pubname, to_jsonb(attnames)
  FROM pg_publication_tables WHERE schemaname = 'public'
  UNION ALL
  SELECT 'grant ' || target || ' ' || role || ' ' || privilege_type || ' by ' || names.grantor,
         to_jsonb(is_grantable)
  FROM (
    SELECT 'table ' || relname AS target, g.*
    FROM relations, LATERAL aclexplode(coalesce(relacl,
      acldefault(CASE WHEN relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, relowner))) g
    UNION ALL
    SELECT 'column ' || c.relname || '.' || a.attname, g.*
    FROM relations c JOIN pg_attribute a ON a.attrelid = c.oid,
      LATERAL aclexplode(a.attacl) g
    WHERE a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'function ' || signature, g.*
    FROM routines, LATERAL aclexplode(coalesce(proacl, acldefault('f', proowner))) g
    UNION ALL
    SELECT 'schema public', g.*
    FROM pg_namespace, LATERAL aclexplode(coalesce(nspacl, acldefault('n', nspowner))) g
    WHERE nspname = 'public'
  ) acl, LATERAL (SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC'
      ELSE pg_get_userbyid(acl.grantee) END AS role, pg_get_userbyid(acl.grantor) AS grantor) names
  ORDER BY 1;
`;

async function describeSchema(db) {
  const { rows } = await db.query(catalogQuery);
  return new Map(rows.map(({ object, definition }) => [object, definition]));
}

const sampleRecords = `
  INSERT INTO public.idempotency_records
    (key, wallet_address, endpoint, request_fingerprint, status, locked_until)
    VALUES ('stale-claim', 'MEMBER', 'settlement', 'sample', 'pending', '2024-01-01');
  INSERT INTO public.reconciliation_queue
    (trip_id, expense_id, member_id, payer_wallet, member_wallet, amount, amount_stroops, next_attempt_at)
    VALUES ('trip', 'expense', 'member', 'PAYER', 'MEMBER', '1', 10000000, '2024-01-01');
`;

async function exerciseOperations(db) {
  await db.exec("SET ROLE service_role");
  try {
    const cleanup = await db.query(`
      SELECT public.purge_idempotency_records('2024-01-03') AS counts
    `);
    const claim = await db.query(`
      SELECT expense_id, status, claim_count, attempts, lease_owner, lease_token IS NOT NULL AS has_token,
             extract(epoch FROM lease_expires_at - leased_at)::int AS lease_seconds
      FROM public.claim_reconciliation_jobs('schema-drift-worker', 1, 90)
    `);
    const nextClaim = await db.query(`
      SELECT count(*)::int AS count FROM public.claim_reconciliation_jobs('another-worker', 1, 90)
    `);
    return { cleanup: cleanup.rows, claim: claim.rows, nextClaim: nextClaim.rows };
  } finally {
    await db.exec("RESET ROLE");
  }
}

const fresh = new PGlite({ extensions: { pgcrypto } });
const upgraded = new PGlite({ extensions: { pgcrypto } });
try {
  await fresh.exec(platform);
  await upgraded.exec(platform);
  await fresh.exec(fs.readFileSync(setupPath, "utf8"));
  await fresh.exec(sampleRecords);

  const introducedBy = new Map();
  const earlierRelease = "0023_atomic_idempotency_claims";
  const onApplied = async entry => {
    const schema = await describeSchema(upgraded);
    for (const object of schema.keys()) {
      if (!introducedBy.has(object)) introducedBy.set(object, entry.filename);
    }
  };
  const dir = path.join(root, "migrations");
  await migrateDatabase(upgraded, dir, { through: earlierRelease, onApplied });
  await upgraded.exec(sampleRecords);
  await migrateDatabase(upgraded, dir, { onApplied });
  const upgradedSchema = await describeSchema(upgraded);
  const ledgerQuery = `SELECT migration_id, sequence, filename, version, sha256, execution_sha256
    FROM stellar_migrations.applied ORDER BY sequence`;
  assert.deepEqual((await fresh.query(ledgerQuery)).rows, (await upgraded.query(ledgerQuery)).rows);

  const freshSchema = await describeSchema(fresh);
  const objects = [...new Set([...freshSchema.keys(), ...upgradedSchema.keys()])].sort();
  const mismatches = objects.filter(object =>
    JSON.stringify(freshSchema.get(object)) !== JSON.stringify(upgradedSchema.get(object))
  ).map(object => {
    const name = object.split(/\s+/)[1].split(/[.(]/)[0];
    const sourceIndex = sources.findIndex(source => source.includes(`public.${name}`));
    return {
      object,
      migration: introducedBy.get(object) ?? migrations[sourceIndex]?.filename ?? "installer or platform",
      fresh: freshSchema.get(object),
      upgraded: upgradedSchema.get(object),
    };
  });
  assert.deepEqual(mismatches, [], JSON.stringify(mismatches, null, 2));

  const freshResult = await exerciseOperations(fresh);
  assert.deepEqual(await exerciseOperations(upgraded), freshResult);
  assert.deepEqual(freshResult, {
    cleanup: [{ counts: { redacted: 0, deleted: 0, stale_pending_deleted: 1, batch_size: 1000 } }],
    claim: [{ expense_id: "expense", status: "not_submitted", claim_count: 1, attempts: 0,
      lease_owner: "schema-drift-worker", has_token: true, lease_seconds: 90 }],
    nextClaim: [{ count: 0 }],
  });
} finally {
  await Promise.all([fresh.close(), upgraded.close()]);
}
