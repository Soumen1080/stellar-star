import { loadEnvConfig } from "@next/env";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildDemoCatalog, type DemoCatalog } from "../data/demoDestinations";

export function assertLocal(env: NodeJS.ProcessEnv) {
  const modes = [env.NODE_ENV, env.APP_ENV, env.VERCEL_ENV, env.DEPLOYMENT_ENV, env.NEXT_PUBLIC_APP_ENV];
  if (!env.NODE_ENV?.trim() || modes.some(value => value && !["development", "test", "local"].includes(value.trim().toLowerCase()))
    || [env.NEXT_PUBLIC_STELLAR_NETWORK, env.STELLAR_NETWORK].some(value => value && value.trim().toUpperCase() !== "TESTNET")
    || [env.PRODUCTION_CHECK, env.VALIDATE_PRODUCTION].some(value => value && !["0", "false"].includes(value))) {
    throw new Error("Demo catalog requires NODE_ENV=development or test and a local testnet environment.");
  }
}

function upsert<T extends { id: string }>(current: T[], examples: T[]): T[] {
  const byId = new Map(current.map(row => [row.id, row]));
  for (const example of examples) byId.set(example.id, example);
  return [...byId.values()];
}

export function mergeExamples(current: DemoCatalog, examples: DemoCatalog): DemoCatalog {
  return {
    referenceDate: examples.referenceDate,
    destinations: upsert(current.destinations, examples.destinations),
    packages: upsert(current.packages, examples.packages),
    departures: upsert(current.departures, examples.departures),
  };
}

function save(file: string, content: string) {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return;
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, file);
}

// A standalone local preview. No account, remote images or booking actions.
function preview({ referenceDate, destinations, packages, departures }: DemoCatalog) {
  const text = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const price = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const cards = destinations.map(place => {
    const offers = packages.filter(pkg => pkg.destination_id === place.id).map(pkg => {
      const dates = departures.filter(date => date.package_id === pkg.id && date.starts_on >= referenceDate && date.status === "open");
      const schedule = dates.map(date => {
        const left = date.capacity - date.reserved_seats;
        return `<li>${text(date.starts_on)} – ${text(date.ends_on)} · <strong>${left ? left + " spaces left" : "Sold out"}</strong></li>`;
      }).join("");
      return `<details open><summary>${text(pkg.name)} · ${pkg.itinerary.length} days · ${price.format(pkg.price_minor / 100)}</summary>
        <ol>${pkg.itinerary.map(day => `<li>${text(day)}</li>`).join("")}</ol>
        ${schedule ? `<ul>${schedule}</ul>` : "<strong>No upcoming departures</strong>"}</details>`;
    }).join("");
    return `<article><img alt="" src="../data/demo-covers/${encodeURIComponent(place.slug)}.svg">
      <section><small>${text(place.region)}</small><h2>${text(place.name)}</h2><p>${text(place.summary)}</p>${offers}</section></article>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Demo destinations</title><style>
    body{background:#f3f5f1;color:#162e30;font:16px/1.55 system-ui;margin:4vw auto;padding:0 4vw;max-width:1100px}
    main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,390px),1fr));gap:24px;align-items:start}
    article{border-radius:20px;overflow:hidden;background:white}img{width:100%;display:block}section{padding:24px}
    h1,h2{line-height:1.2;margin:8px 0}small,strong{color:#086556}details{border-top:1px solid #dde6df;padding:14px 0}
    summary{font-weight:700;cursor:pointer}ol,ul{padding-inline-start:22px}li{margin-bottom:6px}
    </style><h1>Demo destinations</h1><p>As of ${text(referenceDate)} · Fictional trips · USD per person · Bookings disabled</p>
    <main>${cards.join("")}</main></html>\n`;
}

export function seedTripCatalog(args: string[]) {
  assertLocal(process.env);
  const { values } = parseArgs({ args, options: { "as-of": { type: "string" }, reset: { type: "boolean" } } });
  const directory = join(process.cwd(), ".demo-trip-catalog");
  const file = join(directory, "catalog.json");
  const current: DemoCatalog | undefined = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  const reference = values["as-of"] ?? current?.referenceDate ?? new Date().toISOString().slice(0, 10);
  const examples = buildDemoCatalog(reference);
  const catalog = current && !values.reset ? mergeExamples(current, examples) : examples;
  const html = preview(catalog);
  mkdirSync(directory, { recursive: true });
  save(file, JSON.stringify(catalog, null, 2) + "\n");
  save(join(directory, "index.html"), html);
  return catalog;
}

if (require.main === module) {
  loadEnvConfig(process.cwd(), true);
  const catalog = seedTripCatalog(process.argv.slice(2));
  console.log(`${catalog.destinations.length} places, ${catalog.packages.length} packages, ${catalog.departures.length} departures as of ${catalog.referenceDate}`);
  console.log("Open .demo-trip-catalog/index.html to review the examples offline.");
}
