#!/usr/bin/env node
/**
 * Run against a disposable PostgreSQL server with pgcrypto available and an
 * owner able to create databases, roles, and publications. Use libpq settings
 * (PGHOST, PGPORT, PGUSER, PGPASSWORD or PGPASSFILE) to connect.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const setupPath = fileURLToPath(new URL("../supabase-setup.sql", import.meta.url));
const manifestPath = new URL("../migrations/manifest.json", import.meta.url);

function checkMergeMarkers(label, source) {
  const lines = source.split(/\r?\n/);
  const index = lines.findIndex((line) => /^\s*(?:<{7,}|\|{7,}|={7,}|>{7,})(?:\s|$)/.test(line));
  if (index !== -1) throw new Error(`${label}:${index + 1}: unresolved merge marker`);
}

function psql(database, ...args) {
  return spawnSync("psql", [
    "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
    "-d", database, ...args,
  ], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", PGCONNECT_TIMEOUT: "10" },
    maxBuffer: 8 * 1024 * 1024,
  });
}

function failureMessage(result, label, source = "") {
  if (result.error?.code === "ENOENT") return "psql is required on PATH";
  // PostgreSQL diagnostics may echo connection settings or SQL values.
  // Publish only the trusted file label, reported line, and SQLSTATE.
  const error = /^psql:.*?:(\d+):\s+(?:ERROR|FATAL):\s+([0-9A-Z]{5}):/m.exec(result.stderr ?? "");
  if (!error) return `${label}: psql failed (exit ${result.status ?? "unknown"})`;
  const [, line, sqlstate] = error;
  const migration = source.split("\n").slice(0, Number(line)).reverse()
    .find((entry) => /^-- Migration \d+: [\w-]+\.sql$/.test(entry));
  return `${label}:${line}: SQLSTATE ${sqlstate}${migration ? ` (${migration.slice(3)})` : ""}`;
}

function expectSuccess(result, label, source) {
  if (result.status !== 0) throw new Error(failureMessage(result, label, source));
  return result.stdout.replace(/\r\n/g, "\n").trim();
}

const roles = `
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticated') AND (rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls) THEN
    RAISE EXCEPTION 'Platform roles do not have the expected RLS permissions';
  END IF;
END;
$roles$;
`;

const platform = `
CREATE PUBLICATION supabase_realtime;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL,
  public boolean NOT NULL DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
`;

const behavior = `
DO $platform$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_extension WHERE extname = 'pgcrypto') THEN
    RAISE EXCEPTION 'pgcrypto is missing';
  END IF;
  IF NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'expense-receipts' AND NOT public) THEN
    RAISE EXCEPTION 'Private receipt bucket was not installed';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'trips') THEN
    RAISE EXCEPTION 'Trips are missing from Realtime';
  END IF;
END;
$platform$;

SET ROLE authenticated;
SET request.jwt.claims = '{"role":"authenticated","wallet_address":"CLEAN_INSTALL_OWNER"}';
INSERT INTO public.users (wallet_address, display_name)
VALUES ('CLEAN_INSTALL_OWNER', 'Installer test user');
INSERT INTO public.trips (id, name, created_by_wallet, members)
VALUES ('0a0a0a0a-1111-4444-8888-aaaaaaaaaaaa', 'Private installer test trip', 'CLEAN_INSTALL_OWNER',
  '[{"id":"owner","name":"Installer test user","walletAddress":"CLEAN_INSTALL_OWNER","role":"owner"}]');

DO $owner$
BEGIN
  IF NOT EXISTS (SELECT FROM public.users WHERE wallet_address = 'CLEAN_INSTALL_OWNER')
    OR NOT EXISTS (SELECT FROM public.trips WHERE id = '0a0a0a0a-1111-4444-8888-aaaaaaaaaaaa') THEN
    RAISE EXCEPTION 'Owner cannot read the installed profile or trip';
  END IF;
END;
$owner$;

SET request.jwt.claims = '{"role":"authenticated","wallet_address":"CLEAN_INSTALL_OTHER"}';
DO $outsider$
BEGIN
  IF EXISTS (SELECT FROM public.trips WHERE id = '0a0a0a0a-1111-4444-8888-aaaaaaaaaaaa') THEN
    RAISE EXCEPTION 'Another wallet can read the private trip';
  END IF;
END;
$outsider$;

RESET ROLE;
SET ROLE service_role;
SET request.jwt.claims = '{"role":"service_role"}';
DO $late_function$
BEGIN
  IF public.finish_reconciliation_job(
    '0a0a0a0a-1111-4444-8888-aaaaaaaaaaaa', '0b0b0b0b-1111-4444-8888-bbbbbbbbbbbb', 1, false
  ) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unknown reconciliation lease should be rejected';
  END IF;
END;
$late_function$;
`;

function main() {
  const setup = readFileSync(setupPath, "utf8");
  checkMergeMarkers("supabase-setup.sql", setup);
  assert.throws(
    () => checkMergeMarkers("conflict.sql", "SELECT 1;\n<<<<<<< HEAD\nSELECT 2;"),
    /conflict\.sql:2: unresolved merge marker/,
  );
  console.log("PASS: installer has no unresolved merge markers");

  const database = `stellar_clean_${randomUUID().replaceAll("-", "")}`;
  const fixtures = mkdtempSync(join(tmpdir(), "stellar-clean-"));
  let created = false;
  let failed = false;
  const writeFixture = (name, source) => {
    const filename = join(fixtures, name);
    writeFileSync(filename, source);
    return filename;
  };
  const execute = (name, source, target = database) => {
    const filename = writeFixture(name, source);
    return expectSuccess(psql(target, "-f", filename), name, source);
  };

  try {
    execute("platform-roles.sql", roles, "postgres");
    expectSuccess(psql("postgres", "-c", `CREATE DATABASE ${database} TEMPLATE template0`), "Create disposable database");
    created = true;
    execute("platform-schema.sql", platform);
    expectSuccess(psql(database, "-f", setupPath), basename(setupPath), setup);
    console.log("PASS: complete installer committed on a blank database");

    const ledgerRows = expectSuccess(psql(database, "-F", "\t", "-c",
      "SELECT sequence, migration_id, sha256 FROM stellar_migrations.applied ORDER BY sequence",
    ), "Check installed migration ledger");
    const { migrations } = JSON.parse(readFileSync(manifestPath, "utf8"));
    const expectedRows = migrations.map(({ sequence, id, sha256 }) => `${sequence}\t${id}\t${sha256}`).join("\n");
    if (ledgerRows !== expectedRows) throw new Error("Installed migration ledger differs from the manifest");
    console.log(`PASS: all ${migrations.length} migrations recorded with matching checksums`);

    execute("schema-behavior.sql", behavior);
    console.log("PASS: owner writes and reads, cross-wallet isolation, Storage, Realtime, and late reconciliation RPC");

    const fixtureCredential = "fixture_private_connection_credential";
    const invalid = `SELECT 1;\nSELECT "${fixtureCredential}";\n\\echo INSTALLER_CONTINUED\n`;
    const result = psql(database, "-f", writeFixture("invalid.sql", invalid));
    const report = failureMessage(result, "invalid.sql", invalid);
    assert.equal(result.status, 3, "Invalid SQL should stop psql");
    assert.ok(result.stderr.includes(fixtureCredential), "Fixture must exercise a diagnostic containing private text");
    assert.equal(report, "invalid.sql:2: SQLSTATE 42703");
    assert.ok(!result.stdout.includes("INSTALLER_CONTINUED"), "psql continued past the first error");
    console.log(`PASS: expected failure reports ${report} and stops execution`);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    rmSync(fixtures, { recursive: true, force: true });
    if (created) {
      const result = psql("postgres", "-c", `DROP DATABASE ${database} WITH (FORCE)`);
      if (failed && result.status !== 0) console.error("Could not drop the disposable database");
      else expectSuccess(result, "Drop disposable database");
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
}
