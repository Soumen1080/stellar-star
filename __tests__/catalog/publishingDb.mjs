import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const append = (version, action, summary, actor = "publisher") => db.query(
  "INSERT INTO destination_revisions (slug, revision, action, content, actor_wallet) VALUES ('cove',$1,$2,$3,$4)",
  [version, action, JSON.stringify({ summary, image: `/${summary}.jpg` }), actor],
);
const visible = async () => (await db.query("SELECT * FROM published_destinations")).rows;
try {
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
  await db.exec(readFileSync("migrations/0034_destination_publishing.sql", "utf8"));
  await db.exec("SET ROLE service_role");
  await append(1, "save", "first", "editor");
  assert.deepEqual(await visible(), []);
  await append(2, "publish", "first");
  await append(3, "save", "replacement", "editor");
  await assert.rejects(append(3, "save", "conflict"), { code: "23505" });
  await assert.rejects(db.exec("UPDATE destination_revisions SET actor_wallet='other'"), { code: "42501" });
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(db.exec("SELECT * FROM destination_heads"), { code: "42501" });
    await assert.rejects(db.exec("SELECT * FROM destination_revisions"), { code: "42501" });
    await assert.rejects(append(4, "publish", "unauthorized"), { code: "42501" });
    assert.deepEqual(await visible(), [{ slug: "cove", revision: 2, content: { summary: "first", image: "/first.jpg" } }]);
  }
  await db.exec("SET ROLE service_role");
  await append(4, "publish", "replacement");
  assert.deepEqual(await visible(), [{ slug: "cove", revision: 4, content: { summary: "replacement", image: "/replacement.jpg" } }]);
  await append(5, "archive", "replacement", "archiver");
  await append(6, "save", "unpublished", "editor");
  assert.deepEqual(await visible(), []);
  const { rows } = await db.query("SELECT action,actor_wallet FROM destination_revisions WHERE revision IN (4,5) ORDER BY revision");
  assert.deepEqual(rows, [{ action: "publish", actor_wallet: "publisher" }, { action: "archive", actor_wallet: "archiver" }]);
} finally {
  await db.close();
}
