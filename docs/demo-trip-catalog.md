# Review the fictional trip catalog

From the repository root with dependencies installed, run

```sh
NODE_ENV=development npm run seed:catalog -- --as-of 2028-02-20
```

Open `.demo-trip-catalog/index.html` in a browser. Expand or collapse a package to compare its daily itinerary, per-person price and dates. The four illustrated covers work offline. No database, wallet or account is required.

| Place | What to look for |
| --- | --- |
| Brasswater | Two-day city break. The first departure is sold out and the second has seven spaces. |
| Cloudstair Pass and the Seven Hanging Valleys of North Asterfell | Long title and shared cover. Compare the two-day Blue Hut Weekend with the four-day Seven Valleys Traverse and its two departure dates. |
| Moonpearl Cove | Three days at the beach, an optional sunset paddle on day two and exactly four free seats out of sixteen. |
| The Saffron Line | Three stops by train. The only departure is in the past, so the place remains visible with no upcoming dates. |

## Repeat or restore a demonstration

The importer writes only local, ignored files under `.demo-trip-catalog/`. It has no connection to the booking database. The JSON contains four places, five packages and seven departures. Never load these fictional rows into live inventory.

On the first run, omitting `--as-of` selects today's UTC date. Further runs reuse the saved date. Pass another ISO date to move all departures together. Each itinerary entry represents one calendar day including arrival and departure. The samples use UTC and close sales at 18:00 two days before departure.

Edit a summary in `data/demoDestinations.ts` and rerun the command. Stable IDs let the importer replace matching examples while keeping extra local rows. Rerunning with the same inputs leaves both files unchanged.

To rebuild the demo files from the checked-in examples and discard extra rows in this **local demo only**, run

```sh
NODE_ENV=development npm run seed:catalog -- --reset --as-of 2028-02-20
```

The command requires a local development or test environment and rejects production settings and public Stellar networks before creating output. Run `npm test -- --runInBand __tests__/catalog/seed.test.ts` to check the scenarios and safeguards.
