import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { migrateDatabase } from "../../../scripts/migrate.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-manifest-"));
const manifestPath = path.join(dir, "manifest.json");
const scenario = process.argv[2];

function writeEntry(filename, sequence, sql) {
  fs.writeFileSync(path.join(dir, filename), sql);
  const name = filename.slice(0, -4);
  const sha256 = crypto.createHash("sha256").update(sql).digest("hex");
  return { id: name, name, filename, sequence, version: filename.split("_")[0], sha256, checksum: sha256.slice(0, 16) };
}

const firstSql = `CREATE TABLE first_object (id integer PRIMARY KEY);
  INSERT INTO first_object VALUES (10);
  CREATE TABLE migration_trace (sequence integer GENERATED ALWAYS AS IDENTITY, label text);
  INSERT INTO migration_trace (label) VALUES ('first');`;
const manifest = {
  totalMigrations: 3,
  migrations: [
    writeEntry("0001_z_first.sql", 1, firstSql),
    writeEntry("0001_a_second.sql", 2, `CREATE TABLE second_object (id integer PRIMARY KEY);
      INSERT INTO second_object VALUES (20);
      INSERT INTO migration_trace (label) VALUES ('second');`),
    writeEntry("0002_combined.sql", 3, `CREATE VIEW combined AS
      SELECT a.id + b.id AS result FROM first_object a CROSS JOIN second_object b;
      INSERT INTO migration_trace (label) VALUES ('third');`),
  ],
};
const writeManifest = () => fs.writeFileSync(manifestPath, JSON.stringify(manifest));

const cases = {
  missing: [() => fs.unlinkSync(path.join(dir, "0001_a_second.sql")), /0001_a_second\.sql.*not found on disk.*Restore the original/],
  unlisted: [() => fs.writeFileSync(path.join(dir, "0003_unlisted.sql"), "SELECT 1;"), /Untracked SQL file.*0003_unlisted\.sql.*Append its manifest entry/],
  duplicate: [() => { manifest.migrations[1].id = manifest.migrations[0].id; }, /Duplicate migration id.*0001_z_first\.sql.*0001_a_second\.sql.*Restore the original IDs/],
  gap: [() => { manifest.migrations[1].sequence = 4; }, /0001_a_second\.sql.*sequence 4; expected 2.*Restore the entry/],
  total: [() => { manifest.totalMigrations = 2; }, /totalMigrations is 2.*lists 3 entries.*disk has 3 SQL files/],
  checksum: [() => { manifest.migrations[1].sha256 = "0".repeat(64); }, /Checksum mismatch.*0001_a_second\.sql.*Restore the original SQL/],
};

try {
  if (scenario in cases) {
    const [mutate, error] = cases[scenario];
    mutate();
    writeManifest();
    const db = {
      query() { assert.fail("Invalid manifest must fail before querying the database"); },
      exec() { assert.fail("Invalid manifest must fail before changing the database"); },
    };
    await assert.rejects(migrateDatabase(db, dir), error);
  } else {
    writeManifest();
    const db = new PGlite();
    try {
      const entry = manifest.migrations[0];
      const target = { through: entry.id };
      if (scenario === "adopt") {
        await db.exec(firstSql);
        await db.exec(`CREATE TABLE public.schema_migrations (version text, name text, checksum text);`);
        await db.query("INSERT INTO schema_migrations VALUES ($1, $2, $3)", [entry.version, entry.name, entry.checksum]);
        await assert.rejects(migrateDatabase(db, dir), /Verify the installed manifest prefix/);
        assert.equal((await db.query("SELECT to_regclass('stellar_migrations.applied') AS ledger")).rows[0].ledger, null);
        await migrateDatabase(db, dir, { adoptThrough: entry.id });
      } else if (scenario === "tamper") {
        await migrateDatabase(db, dir, target);
        fs.appendFileSync(path.join(dir, entry.filename), "\n-- Edited history");
        await assert.rejects(migrateDatabase(db, dir), /Checksum mismatch.*0001_z_first\.sql/);
        // Updating the manifest to match the edited source still conflicts with the committed ledger.
        manifest.migrations[0] = writeEntry(entry.filename, entry.sequence, firstSql + "\n-- Edited history");
        writeManifest();
        await assert.rejects(migrateDatabase(db, dir), /Applied migration conflict.*0001_z_first\.sql/);
        assert.equal((await db.query("SELECT count(*)::int AS count FROM stellar_migrations.applied")).rows[0].count, 1);
        assert.equal((await db.query("SELECT to_regclass('second_object') AS pending")).rows[0].pending, null);
      } else {
        assert.equal(scenario, "resume");
        const readdirSync = fs.readdirSync;
        let listings = 0;
        fs.readdirSync = (directory, ...args) => {
          const listing = readdirSync(directory, ...args);
          if (directory !== dir) return listing;
          listings++;
          return listing.sort((a, b) => a.name.localeCompare(b.name) * (listings === 1 ? 1 : -1));
        };
        try {
          await assert.rejects(migrateDatabase(db, dir, {
            onApplied() { throw new Error("Interrupted after first commit"); },
          }), /Interrupted after first commit/);
          assert.deepEqual((await db.query("SELECT label FROM migration_trace ORDER BY sequence")).rows, [{ label: "first" }]);
          assert.equal((await db.query("SELECT to_regclass('second_object') AS pending")).rows[0].pending, null);
          await migrateDatabase(db, dir);
          await migrateDatabase(db, dir);
          assert.equal(listings, 3);
        } finally {
          fs.readdirSync = readdirSync;
        }
      }

      if (scenario !== "tamper") {
        assert.deepEqual((await db.query("SELECT result FROM combined")).rows, [{ result: 30 }]);
        assert.deepEqual((await db.query("SELECT label FROM migration_trace ORDER BY sequence")).rows,
          ["first", "second", "third"].map(label => ({ label })));
        const { rows } = await db.query("SELECT migration_id, version FROM stellar_migrations.applied ORDER BY sequence");
        assert.deepEqual(rows, manifest.migrations.map(({ id, version }) => ({ migration_id: id, version })));
      }
    } finally {
      await db.close();
    }
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
