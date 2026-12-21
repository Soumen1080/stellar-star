import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const scalar = async (sql, args) => Object.values((await rows(sql, args))[0])[0];
const book = (id, seats = 1, booking = randomUUID()) =>
  rows("SELECT catalog_private.record_booking($1, $2, $3)", [booking, id, seats]);
const departure = (pkg, day, end = day, capacity = 4, deadline = "2099-01-01T00:00:00Z") =>
  scalar(`INSERT INTO catalog_departures
    (package_id, starts_on, ends_on, time_zone, booking_deadline, capacity, status)
    VALUES ($1, $2, $3, 'Asia/Kolkata', $4, $5, 'open') RETURNING id`,
    [pkg, day, end, deadline, capacity]);

try {
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
  await db.exec(readFileSync("migrations/0033_destination_catalog.sql", "utf8"));
  const privateColumns = await rows(`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('catalog_destinations', 'catalog_packages', 'catalog_departures')
      AND column_name ~ '(wallet|group|traveler|traveller|trip_id|member|user_id|booking_id)'`);
  assert.deepEqual(privateColumns, []);
  await db.exec(`
    SET ROLE service_role;
    INSERT INTO catalog_destinations (slug, name, region, summary, photo_urls, status) VALUES
      ('ridge', 'Ridge', 'North', 'Mountain trails', ARRAY['ridge.jpg'], 'published'),
      ('lake', 'Lake', 'West', 'Lakeside paths', '{}', 'draft'),
      ('coast', 'Coast', 'South', 'Sea cliffs', '{}', 'published');
    INSERT INTO catalog_packages (destination_id, slug, name, itinerary, price_minor, currency, status)
      SELECT id, 'walk', 'Weekend', ARRAY['Day walk'], 5000, 'INR', 'published' FROM catalog_destinations;
    INSERT INTO catalog_packages (destination_id, slug, name, itinerary, price_minor, currency, status)
      SELECT id, 'trek', 'Guided trek', ARRAY['Ascent','Camp','Return'], 25000, 'INR', 'published'
      FROM catalog_destinations WHERE slug = 'ridge';
  `);
  const packageId = (place, slug = "walk") => scalar(`SELECT p.id FROM catalog_packages p
    JOIN catalog_destinations d ON d.id = p.destination_id WHERE d.slug = $1 AND p.slug = $2`, [place, slug]);
  const walk = await packageId("ridge");
  const trek = await packageId("ridge", "trek");
  const first = await departure(walk, "2099-02-01", "2099-02-02");
  const second = await departure(walk, "2099-03-01");
  const guided = await departure(trek, "2099-02-01", "2099-02-03");
  const draft = await departure(await packageId("lake"), "2099-02-01");
  const expired = await departure(await packageId("coast"), "2001-02-01", "2001-02-01", 4, "2001-01-01Z");

  await assert.rejects(rows("UPDATE catalog_destinations SET slug = 'ridge' WHERE slug = 'lake'"), { code: "23505" });
  await assert.rejects(rows("UPDATE catalog_destinations SET slug = 'Bad slug'"), { code: "23514" });
  await assert.rejects(rows("UPDATE catalog_packages SET slug = 'walk' WHERE id = $1", [trek]), { code: "23505" });
  await assert.rejects(rows("UPDATE catalog_packages SET price_minor = -1"), { code: "23514" });
  await assert.rejects(rows("UPDATE catalog_packages SET itinerary = '{}'"), { code: "23514" });
  await assert.rejects(departure(randomUUID(), "2099-02-01"), { code: "23503" });
  await assert.rejects(departure(walk, "2099-02-01"), { code: "23505" });
  await assert.rejects(departure(walk, "2099-04-02", "2099-04-01"), { code: "23514" });
  await assert.rejects(departure(walk, "2099-04-02", "2099-04-02", 0), { code: "23514" });
  // 19:00 UTC is already the next day in Kolkata.
  await assert.rejects(departure(walk, "2099-04-02", "2099-04-02", 1, "2099-04-01T19:00Z"), { code: "23514" });
  await assert.rejects(book(randomUUID()), { code: "23514" });
  await assert.rejects(book(draft), { code: "23514" });
  await assert.rejects(book(expired), { code: "23514" });
  await assert.rejects(book(first, 0), { code: "23514" });
  await assert.rejects(book(first, 5), { code: "23514" });

  const booking = randomUUID();
  await book(first, 2, booking);
  await assert.rejects(book(first, 1, booking), { code: "23505" });
  await assert.rejects(rows("UPDATE catalog_departures SET capacity = 1 WHERE id = $1", [first]), { code: "23514" });
  await assert.rejects(rows("UPDATE catalog_departures SET reserved_seats = 0"), { code: "42501" });
  await rows("UPDATE catalog_departures SET status = 'closed' WHERE id = $1", [first]);
  await assert.rejects(book(first), { code: "23514" });

  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    assert.deepEqual(await rows("SELECT slug FROM catalog_destinations ORDER BY slug"), [{ slug: "coast" }, { slug: "ridge" }]);
    assert.equal(await scalar("SELECT count(*)::int FROM catalog_packages"), 3);
    assert.deepEqual(await rows("SELECT id FROM catalog_departures ORDER BY starts_on"), [{ id: guided }, { id: second }]);
    await assert.rejects(rows("SELECT * FROM catalog_private.booking_snapshots"), { code: "42501" });
    await assert.rejects(book(second), { code: "42501" });
    await assert.rejects(rows("UPDATE catalog_packages SET status = 'published'"), { code: "42501" });
  }

  await db.exec("SET ROLE service_role");
  const before = await rows("SELECT * FROM catalog_packages WHERE id = $1", [trek]);
  await rows("UPDATE catalog_packages SET price_minor = 9000, itinerary = ARRAY['New route'], status = 'archived' WHERE id = $1", [walk]);
  assert.deepEqual(await rows("SELECT * FROM catalog_packages WHERE id = $1", [trek]), before);
  await assert.rejects(book(second), { code: "23514" });
  await db.exec("SET ROLE anon");
  assert.deepEqual(await rows("SELECT id FROM catalog_departures"), [{ id: guided }]);
  await db.exec("SET ROLE service_role");
  const later = await departure(trek, "2099-06-01", "2099-06-03");
  const archived = await departure(trek, "2099-07-01", "2099-07-03");
  await rows("UPDATE catalog_departures SET status = 'archived' WHERE id = $1", [archived]);
  await assert.rejects(book(archived), { code: "23514" });
  await book(guided, 4);
  await assert.rejects(book(guided), { code: "23514" });
  await db.exec("UPDATE catalog_destinations SET status = 'archived', name = 'Renamed' WHERE slug = 'ridge'");
  await assert.rejects(book(later), { code: "23514" });
  await db.exec("SET ROLE authenticated");
  assert.deepEqual(await rows("SELECT id FROM catalog_departures"), []);
  await db.exec("SET ROLE service_role");
  const [receipt] = await rows("SELECT * FROM catalog_private.booking_snapshots WHERE booking_id = $1", [booking]);
  assert.equal(receipt.destination.name, "Ridge");
  assert.equal(receipt.package.id, walk);
  assert.equal(receipt.package.price_minor, 5000);
  assert.deepEqual(receipt.package.itinerary, ["Day walk"]);
  assert.equal(receipt.departure.starts_on, "2099-02-01");
  assert.equal(receipt.seats, 2);
  await assert.rejects(rows("DELETE FROM catalog_private.booking_snapshots"), { code: "42501" });
  await db.exec("RESET ROLE");
  await assert.rejects(rows("DELETE FROM catalog_departures WHERE id = $1", [first]), { code: "23001" });
  await assert.rejects(rows("DELETE FROM catalog_packages WHERE id = $1", [walk]), { code: "23001" });
} finally {
  await db.close();
}
