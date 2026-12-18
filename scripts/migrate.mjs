#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const migrationsDir = path.join(root, "migrations");

export function validateMigrationManifest(dir = migrationsDir) {
  let manifest;
  let fileNames;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    fileNames = fs.readdirSync(dir, { withFileTypes: true })
      .filter(file => file.isFile() && file.name.endsWith(".sql"))
      .map(file => file.name);
  } catch (error) {
    return { valid: false, errors: [`Open or restore migrations/manifest.json and its SQL directory. ${error.message}`] };
  }
  if (!Array.isArray(manifest?.migrations) || manifest.migrations.length === 0) {
    return { valid: false, errors: ["Declare the complete ordered migrations array in migrations/manifest.json."] };
  }

  const errors = [];
  const migrations = [];
  const entries = manifest.migrations;
  const files = new Set(fileNames);
  const seenFiles = new Set();
  const seenIds = new Map();
  if (manifest.totalMigrations !== entries.length || manifest.totalMigrations !== files.size) {
    errors.push(`totalMigrations is ${manifest.totalMigrations}; the manifest lists ${entries.length} entries and disk has ${files.size} SQL files. Restore missing files or list new files, then set totalMigrations to that count.`);
  }

  for (const [index, entry] of entries.entries()) {
    const expected = index + 1;
    if (!entry || typeof entry !== "object") {
      errors.push(`Invalid migration at position ${expected}. Restore the manifest entry for this sequence.`);
      continue;
    }
    const { id, filename, name, version, sequence, checksum, sha256 } = entry;
    const label = `'${filename}' (ID '${id}')`;
    if (sequence !== expected) {
      errors.push(`Migration ${label} has sequence ${sequence}; expected ${expected}. Restore the entry at sequence ${expected} and keep applied sequences fixed.`);
    }
    if (typeof id !== "string" || !/^[a-z0-9_-]+$/i.test(id)) {
      errors.push(`Invalid migration ID for ${label}. Restore its original ID or assign a unique ID to the new migration.`);
    } else if (seenIds.has(id)) {
      errors.push(`Duplicate migration id '${id}' for '${seenIds.get(id)}' and '${filename}'. Restore the original IDs and give each new entry its own ID.`);
    }
    seenIds.set(id, filename);
    const fileMatch = typeof filename === "string" && /^(\d+)_[a-z0-9_-]+\.sql$/i.exec(filename);
    if (!fileMatch || name !== filename.slice(0, -4) || version !== fileMatch[1]) {
      errors.push(`Invalid filename, name or display version for ${label}. Use the SQL basename as name and its numeric prefix as version.`);
      continue;
    }
    if (seenFiles.has(filename)) {
      errors.push(`Duplicate migration file '${filename}'. Keep one manifest entry per SQL file.`);
      continue;
    }
    seenFiles.add(filename);
    if (!files.has(filename)) {
      errors.push(`Migration ${label} not found on disk. Restore the original SQL file at migrations/${filename}.`);
      continue;
    }
    const content = fs.readFileSync(path.join(dir, filename), "utf8").replace(/\r\n/g, "\n");
    const digest = crypto.createHash("sha256").update(content).digest("hex");
    if (digest !== sha256 || digest.slice(0, 16) !== checksum) {
      errors.push(`Checksum mismatch for ${label}. Restore the original SQL and manifest checksums for released migrations, or correctly hash a new unreleased file.`);
      continue;
    }
    try {
      const sql = migrationSql(entry, content);
      const executionSha256 = crypto.createHash("sha256").update(sql.trimEnd()).digest("hex");
      migrations.push({ ...entry, content, sql, executionSha256 });
    } catch (error) {
      errors.push(error.message);
    }
  }
  for (const file of fileNames.filter(file => !seenFiles.has(file)).sort()) {
    errors.push(`Untracked SQL file on disk: '${file}'. Append its manifest entry with a new ID, the next sequence, and both checksums, or move unrelated SQL outside migrations/.`);
  }
  return { valid: errors.length === 0, errors, manifest, migrations };
}

export function migrationSql(entry, sql) {
  if (!entry.executionPatch) return sql;

  // The archived 0031 policy targets a schema that never shipped in this
  // manifest. Use the permission check shared with the receipt read policy.
  const brokenPolicy = /expense_id IS NOT NULL AND EXISTS \(\n        SELECT 1 FROM public\.expenses e\n        WHERE e\.id = expense_id[\s\S]*?\n      \)/g;
  if (entry.id !== "0031_private_object_encryption_and_rotation" ||
      entry.executionPatch !== "private-object-receipt-permission" ||
      [...sql.matchAll(brokenPolicy)].length !== 1) {
    throw new Error(`Unknown or inapplicable execution patch for ${entry.filename}`);
  }

  return sql.replace(brokenPolicy,
    "expense_id IS NOT NULL AND public.expense_has_permission(expense_id, 'receipts.manage')");
}

const ledger = "stellar_migrations.applied";
const lock = "SELECT pg_advisory_xact_lock(hashtextextended('stellar-star:migrations', 0));";

export const createLedgerSql = `CREATE SCHEMA stellar_migrations;
REVOKE ALL ON SCHEMA stellar_migrations FROM PUBLIC;
CREATE TABLE ${ledger} (
  migration_id text PRIMARY KEY,
  sequence integer NOT NULL UNIQUE CHECK (sequence > 0),
  filename text NOT NULL UNIQUE,
  version text NOT NULL,
  sha256 text NOT NULL,
  execution_sha256 text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE ${ledger} FROM PUBLIC;`;

const literal = value => value == null ? "NULL" : `'${String(value).replaceAll("'", "''")}'`;

export function recordMigrationSql(entry) {
  return `INSERT INTO ${ledger} (migration_id, sequence, filename, version, sha256, execution_sha256)
VALUES (${literal(entry.id)}, ${entry.sequence}, ${literal(entry.filename)}, ${literal(entry.version)},
  ${literal(entry.sha256)}, ${literal(entry.executionSha256)});`;
}

function dollarQuote(label, sql) {
  let delimiter = `$${label}$`;
  while (sql.includes(delimiter)) delimiter = delimiter.replace(/\$$/, "_$");
  return delimiter + sql + delimiter;
}

function migrationTransaction(entry) {
  const body = `
DECLARE
  existing ${ledger}%ROWTYPE;
BEGIN
  SELECT * INTO existing FROM ${ledger} WHERE migration_id = ${literal(entry.id)};
  IF FOUND THEN
    IF (existing.sequence, existing.filename, existing.version, existing.sha256, existing.execution_sha256)
      IS DISTINCT FROM (${entry.sequence}, ${literal(entry.filename)}::text, ${literal(entry.version)}::text,
        ${literal(entry.sha256)}::text, ${literal(entry.executionSha256)}::text) THEN
      RAISE EXCEPTION 'Applied migration differs from manifest: %', ${literal(entry.filename)};
    END IF;
    RETURN;
  END IF;
  IF (SELECT coalesce(max(sequence), 0) FROM ${ledger}) <> ${entry.sequence - 1} THEN
    RAISE EXCEPTION 'Cannot apply % out of sequence; check the active migration manifest', ${literal(entry.filename)};
  END IF;
  EXECUTE ${dollarQuote("migration_sql", entry.sql + "\n")};
  ${recordMigrationSql(entry)}
END;
`;
  // Both the migration and ledger insert roll back on any failure. The lock
  // also serializes two runners that planned the same pending migration.
  return `BEGIN;\n${lock}\nDO ${dollarQuote("migration_guard", body)};\nCOMMIT;`;
}

function pendingMigrations(migrations, applied) {
  for (const [index, record] of applied.entries()) {
    const entry = migrations[index];
    if (record.sequence !== index + 1 || !entry || record.migration_id !== entry.id ||
        record.filename !== entry.filename || record.version !== entry.version ||
        record.sha256 !== entry.sha256 || record.execution_sha256 !== entry.executionSha256) {
      throw new Error(`Applied migration conflict at sequence ${record.sequence} ('${record.filename}', '${record.migration_id}'). Restore its original manifest identity and checksum, then append a corrective migration.`);
    }
  }
  return migrations.slice(applied.length);
}

// Archived migrations record their own legacy marker. Migration 0021 also
// backfilled some version collisions with placeholder hashes that do not
// establish whether the historical file actually ran.
function validateLegacyAdoption(migrations, legacy, through) {
  const historicalBackfill = migrations.find(entry => entry.id === "0021_immutable_migration_identity")?.content ?? "";
  const backfillChecksums = new Map([...historicalBackfill.matchAll(
    /PERFORM public\.record_migration_v2\('[^']+', '[^']+', '([^']+)', '([^']+)', \d+\);/g
  )].map(match => [match[1], match[2]]));
  const byName = new Map(migrations.map(entry => [entry.name, entry]));
  for (const row of legacy) {
    const entry = byName.get(row.name);
    if (!entry) {
      throw new Error(`Unknown legacy migration '${row.name}'. Reconcile the deployment records with the manifest before adopting it.`);
    }
    const archivedMarker = [...entry.content.matchAll(
      /INSERT\s+INTO\s+public\.schema_migrations\s*\([^)]*\)\s*VALUES\s*\(\s*'[^']+'\s*,\s*'([^']+)'\s*,\s*'([^']+)'/gi
    )].find(match => match[1] === row.name)?.[2];
    const snapshot = backfillChecksums.get(row.name);
    const accepted = [entry.sha256, entry.checksum, archivedMarker, snapshot].filter(Boolean);
    if (!accepted.includes(row.checksum) || (row.manifest_checksum && !accepted.includes(row.manifest_checksum))) {
      throw new Error(`Legacy checksum conflict for '${entry.filename}'. Restore its released SQL or reconcile the deployment records before adopting it.`);
    }
    if (row.checksum !== snapshot && entry.sequence > through.sequence) {
      throw new Error(`Legacy ledger already records '${entry.filename}' after '${through.id}'. Verify the actual installed release before adopting it.`);
    }
  }
}

export async function migrateDatabase(db, dir = migrationsDir, options = {}) {
  const validation = validateMigrationManifest(dir);
  if (!validation.valid) throw new Error(validation.errors.join("\n"));
  const { migrations } = validation;
  const { rows: [state] } = await db.query(`SELECT to_regclass('${ledger}') IS NOT NULL AS tracked,
    to_regclass('public.schema_migrations') IS NOT NULL AS legacy`);
  const applied = state.tracked ? (await db.query(`SELECT * FROM ${ledger} ORDER BY sequence`)).rows : [];
  let pending = pendingMigrations(migrations, applied);
  if (options.status) return { applied: applied.length, pending, legacy: state.legacy && !state.tracked };

  const through = options.through ? migrations.find(entry => entry.id === options.through) : migrations.at(-1);
  if (!through) throw new Error(`Unknown target migration '${options.through}'. Use an exact manifest ID.`);
  const adopted = options.adoptThrough && migrations.find(entry => entry.id === options.adoptThrough);
  if (options.adoptThrough && (!adopted || adopted.sequence > through.sequence || !state.legacy || state.tracked)) {
    throw new Error("--adopt-through requires an existing legacy ledger, no canonical ledger, and a manifest ID within the target release.");
  }

  if (!state.tracked) {
    if (state.legacy && !adopted) {
      throw new Error("Legacy ledger found. Verify the installed manifest prefix and use --adopt-through <last-applied-id> before upgrading.");
    }
    if (adopted) {
      const { rows } = await db.query("SELECT to_jsonb(m) AS row FROM public.schema_migrations m");
      validateLegacyAdoption(migrations, rows.map(result => result.row), adopted);
    }
    const adoptedEntries = adopted ? migrations.slice(0, adopted.sequence) : [];
    if (!options.dryRun) {
      await db.exec(`BEGIN;\n${lock}\n${createLedgerSql}\n${adoptedEntries.map(recordMigrationSql).join("\n")}\nCOMMIT;`);
    }
    pending = pending.slice(adoptedEntries.length);
  }
  const planned = pending.filter(entry => entry.sequence <= through.sequence);
  if (!options.dryRun) {
    for (const entry of planned) {
      try {
        await db.exec(migrationTransaction(entry));
      } catch (cause) {
        throw new Error(`Migration ${entry.sequence} '${entry.filename}' failed: ${cause.message}`, { cause });
      }
      await options.onApplied?.(entry);
    }
  }
  return { applied: migrations.length - pending.length, pending: planned };
}

function postgres(connection) {
  const exec = (sql, tuplesOnly = false) => execFileSync("psql",
    ["-X", "-w", "-v", "ON_ERROR_STOP=1", ...(tuplesOnly ? ["-At"] : ["-q"])], {
      input: sql,
      env: { ...process.env, PGDATABASE: connection },
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
      maxBuffer: 16 * 1024 * 1024,
    });
  return {
    exec,
    query: sql => ({ rows: JSON.parse(exec(`SELECT coalesce(json_agg(result), '[]') FROM (${sql}) result;`, true)) }),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      "verify-manifest": { type: "boolean" },
      manifest: { type: "boolean" },
      status: { type: "boolean" },
      check: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "adopt-through": { type: "string" },
      through: { type: "string" },
    },
  });
  const { migrations, valid, errors } = validateMigrationManifest();
  if (!valid) throw new Error(errors.join("\n"));
  if (values["verify-manifest"] || values.manifest) {
    console.log(`Verified ${migrations.length} immutable migrations.`);
    return;
  }
  const connection = process.env.SUPABASE_DB_URL ?? process.env.DATABASE_URL;
  if (!connection) {
    if (!(values.status || values["dry-run"]) || values.check) {
      throw new Error("Set SUPABASE_DB_URL or DATABASE_URL to the PostgreSQL connection for this upgrade.");
    }
    for (const entry of migrations) console.log(`#${entry.sequence} ${entry.filename} [${entry.id}]`);
    return;
  }
  const result = await migrateDatabase(postgres(connection), migrationsDir, {
    status: values.status || values.check,
    dryRun: values["dry-run"],
    adoptThrough: values["adopt-through"],
    through: values.through,
    onApplied: entry => console.log(`[APPLIED] #${entry.sequence} ${entry.filename}`),
  });
  if (result.legacy) console.log("Legacy ledger found. Verify the installed release before adopting its manifest prefix.");
  if (values.status || values.check || values["dry-run"]) {
    for (const entry of result.pending) console.log(`[PENDING] #${entry.sequence} ${entry.filename}`);
  }
  if (values.check && result.pending.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
