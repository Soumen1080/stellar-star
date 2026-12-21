// Fictional development content only. Keep the UUID suffixes stable when
// reordering examples. A package's ordered itinerary has one entry per day.
export const demoDestinations = [
  {
    key: 1, slug: "brasswater", name: "Brasswater", region: "Lantern Delta",
    summary: "Trams rattle past copper workshops and a canal market lit by paper lanterns.",
    packages: [{
      key: 11, slug: "tram-and-tapas", name: "Tram Bells & Market Suppers", price_minor: 18900,
      itinerary: [
        "Ride the old tram to Foundry Square and taste saffron buns at the evening market.",
        "Browse the book barges, then join a printmaker for a canal-side workshop.",
      ],
      dates: [
        { key: 111, offset: 10, capacity: 12, reserved: 12 },
        { key: 112, offset: 24, capacity: 12, reserved: 5 },
      ],
    }],
  },
  {
    key: 2, slug: "cloudstair", name: "Cloudstair Pass and the Seven Hanging Valleys of North Asterfell",
    region: "Asterfell Highlands",
    summary: "Follow old shepherd paths through silver pines to a chain of glacial lakes.",
    packages: [
      {
        key: 21, slug: "hut-weekend", name: "Blue Hut Weekend", price_minor: 23500,
        itinerary: [
          "Walk the lower ridge with a guide and share supper at Blue Hut.",
          "Watch sunrise over Mirror Tarn and descend through the pine meadows.",
        ],
        dates: [{ key: 211, offset: 14, capacity: 10, reserved: 8 }],
      },
      {
        key: 22, slug: "seven-valleys", name: "Seven Valleys Traverse", price_minor: 68500,
        itinerary: [
          "Meet the guide in Bell Village for a gear check and short forest walk.",
          "Climb the stone steps to the first two valleys and camp beside Reed Tarn.",
          "Cross the three central valleys to the high refuge.",
          "Follow the last two valleys down to the orchard shuttle.",
        ],
        dates: [
          { key: 221, offset: 21, capacity: 8, reserved: 2 },
          { key: 222, offset: 42, capacity: 8, reserved: 0 },
        ],
      },
    ],
  },
  {
    key: 3, slug: "moonpearl", name: "Moonpearl Cove", region: "Opal Isles",
    summary: "A sheltered lagoon, shell-pink sand and a family-run inn a few steps from the water.",
    packages: [{
      key: 31, slug: "lagoon-stay", name: "Three Tides at Pearl Inn", price_minor: 34900,
      itinerary: [
        "Check in at the inn and explore the tide pools at low water.",
        "Spend the day on the beach. Optional activity: join a sunset paddle with a local guide.",
        "Visit the shell museum before the afternoon ferry.",
      ],
      dates: [{ key: 311, offset: 28, capacity: 16, reserved: 12 }],
    }],
  },
  {
    key: 4, slug: "saffron-line", name: "The Saffron Line", region: "Ember Coast",
    summary: "A slow railway journey linking three towns known for their kilns, vineyards and harbor cafés.",
    packages: [{
      key: 41, slug: "kilns-to-coast", name: "From Kilns to Coast", price_minor: 47900,
      itinerary: [
        "Start in Claywick with a tour of the tiled station and pottery quarter.",
        "Take the valley train to Redvine for an orchard picnic.",
        "Ride the coastal branch to Gullport and walk the harbor wall.",
      ],
      dates: [{ key: 411, offset: -30, capacity: 18, reserved: 11 }],
    }],
  },
];

function id(key: number) {
  return `00000553-0000-4000-8000-${String(key).padStart(12, "0")}`;
}

export function buildDemoCatalog(referenceDate: string) {
  const anchor = Date.parse(`${referenceDate}T00:00:00Z`);
  const day = (offset: number) => new Date(anchor + offset * 86_400_000).toISOString().slice(0, 10);
  if (!Number.isFinite(anchor) || day(0) !== referenceDate) {
    throw new Error("Expected a valid reference date in YYYY-MM-DD format");
  }

  const destinations = demoDestinations.map(({ key, packages: _packages, ...place }) => ({
    ...place, id: id(key), photo_urls: [`data/demo-covers/${place.slug}.svg`], status: "published" as const,
  }));
  const packages = demoDestinations.flatMap(place => place.packages.map(({ key, dates: _dates, ...pkg }) => ({
    ...pkg, itinerary: [...pkg.itinerary], id: id(key), destination_id: id(place.key),
    currency: "USD", status: "published" as const,
  })));
  const departures = demoDestinations.flatMap(place => place.packages.flatMap(pkg =>
    pkg.dates.map(({ key, offset, capacity, reserved }) => ({
      id: id(key), package_id: id(pkg.key),
      starts_on: day(offset), ends_on: day(offset + pkg.itinerary.length - 1),
      time_zone: "UTC", booking_deadline: `${day(offset - 2)}T18:00:00Z`,
      capacity, reserved_seats: reserved, status: offset > 0 ? "open" as const : "closed" as const,
    })),
  ));
  return { referenceDate, destinations, packages, departures };
}

export type DemoCatalog = ReturnType<typeof buildDemoCatalog>;
