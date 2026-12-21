import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDemoCatalog } from "@/data/demoDestinations";
import { assertLocal, mergeExamples, seedTripCatalog } from "@/scripts/seed-trip-catalog";

const anchor = "2028-02-20";
const root = process.cwd();

test.each([anchor, "2029-12-27"])("catalog scenarios and calendar dates from %s", reference => {
  const { destinations, packages, departures } = buildDemoCatalog(reference);
  const ids = [...destinations, ...packages, ...departures].map(item => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  const shifted = buildDemoCatalog("2031-01-01");
  expect(ids).toEqual([...shifted.destinations, ...shifted.packages, ...shifted.departures].map(row => row.id));
  const covers = destinations.map(place => fs.readFileSync(path.join(root, place.photo_urls[0]), "utf8"));
  expect(new Set(covers).size).toBe(destinations.length);
  expect(destinations.some(place => place.name.length > 50)).toBe(true);
  const offers = (slug: string) => packages.filter(pkg =>
    pkg.destination_id === destinations.find(place => place.slug === slug)?.id);
  expect(offers("cloudstair")).toHaveLength(2);
  expect(offers("moonpearl")[0].itinerary.join(" ")).toContain("Optional activity");
  const dates = (slug: string) => departures.filter(date =>
    offers(slug).some(pkg => pkg.id === date.package_id));
  expect(dates("brasswater").map(d => d.capacity - d.reserved_seats)).toEqual([0, 7]);
  expect(dates("moonpearl").map(d => d.capacity - d.reserved_seats)).toEqual([4]);
  expect(dates("saffron-line").filter(d => d.starts_on >= reference)).toHaveLength(0);
  for (const date of departures) {
    const pkg = packages.find(p => p.id === date.package_id)!;
    const duration = (Date.parse(date.ends_on) - Date.parse(date.starts_on)) / 86_400_000 + 1;
    expect(pkg.itinerary).toHaveLength(duration);
    expect(Date.parse(date.booking_deadline)).toBeLessThan(Date.parse(date.starts_on));
    expect(date.reserved_seats).toBeLessThanOrEqual(date.capacity);
    if (date.status === "open") expect(Date.parse(date.booking_deadline)).toBeGreaterThan(Date.parse(reference));
  }
});

test("changing one summary leaves every other record unchanged", () => {
  const current = buildDemoCatalog(anchor);
  current.destinations.push({ ...current.destinations[0], id: "local", slug: "extra" });
  const next = buildDemoCatalog(anchor);
  next.destinations[0].summary = "New market hours.";
  const merged = mergeExamples(current, next);
  expect(merged.destinations[0].summary).toBe("New market hours.");
  expect(merged.destinations.slice(1)).toEqual(current.destinations.slice(1));
  expect(merged.packages).toEqual(current.packages);
  expect(merged.departures).toEqual(current.departures);
});

describe("local importer", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sample-trips-"));
    jest.spyOn(process, "cwd").mockReturnValue(dir);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("repeat imports preserve bytes and counts, reset restores the original examples", () => {
    const first = seedTripCatalog(["--as-of", anchor]);
    const file = path.join(dir, ".demo-trip-catalog/catalog.json");
    const initial = fs.readFileSync(file, "utf8");
    const second = seedTripCatalog([]);
    for (const catalog of [first, second]) {
      expect([catalog.destinations.length, catalog.packages.length, catalog.departures.length]).toEqual([4, 5, 7]);
    }
    expect(fs.readFileSync(file, "utf8")).toEqual(initial);
    second.destinations[0].summary = "Changed locally";
    second.departures.pop();
    fs.writeFileSync(file, JSON.stringify(second));
    expect(seedTripCatalog(["--reset"])).toEqual(first);
    expect(fs.readFileSync(file, "utf8")).toEqual(initial);
  });

  test("refuses a live target before any output is created, even for reset", () => {
    jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "production" });
    expect(() => seedTripCatalog(["--reset"])).toThrow(/local testnet/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("rejects invalid dates before writing", () => {
    expect(() => seedTripCatalog(["--as-of", "2027-02-29"])).toThrow(/reference date/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

test.each([
  { VERCEL_ENV: "production" }, { APP_ENV: "live" }, { NEXT_PUBLIC_STELLAR_NETWORK: "PUBLIC" },
  { VALIDATE_PRODUCTION: "1" }, { PRODUCTION_CHECK: "1" },
])("development mode cannot override a live setting %j", flags => {
  expect(() => assertLocal({ NODE_ENV: "development", ...flags })).toThrow(/local testnet/);
});
