import {
  indexCatalogReleases,
  indexDestination,
  normalizeAliases,
  normalizeSearchTerm,
  searchDestinations,
  suggestDestinations,
} from "@/lib/catalog/search";
import { clearSearchTermKeepFilters, parseSearchParams, buildSearchQueryString } from "@/lib/catalog/searchParams";
import type { Guide } from "@/lib/catalog/guides";

describe("Destination search normalization, aliases, ranking & pagination (#558)", () => {
  it("normalizes accents, case, punctuation, and extra spaces identically", () => {
    expect(normalizeSearchTerm("  Kyōto  ")).toBe("kyoto");
    expect(normalizeSearchTerm("Belém-do-Pará")).toBe("belem do para");
    expect(normalizeSearchTerm("São   Paulo!")).toBe("sao paulo");
    expect(normalizeAliases(["  Kyōto ", "kyoto", "Miyako", ""])).toEqual(["Kyōto", "Miyako"]);
  });

  it("ranks exact place match above alias match above itinerary-only mention across pages", () => {
    const docs = [
      indexDestination({
        slug: "itinerary-only",
        name: "Emerald Valley",
        region: "Northern Highlands",
        summary: "Scenic mountain trails.",
        image: "/valley.jpg",
        aliases: [],
        highlights: [],
        itineraryText: "Day 2 takes a bus toward Verona old square.",
        status: "published",
      }),
      indexDestination({
        slug: "alias-match",
        name: "Città dell'Amore",
        region: "Veneto, Italy",
        summary: "Historic river bend town.",
        image: "/amore.jpg",
        aliases: ["Verona", "Vérôna"],
        highlights: [],
        itineraryText: "Walk across the stone bridge.",
        status: "published",
      }),
      indexDestination({
        slug: "exact-match",
        name: "Verona",
        region: "Veneto, Italy",
        summary: "Roman arena and balconies.",
        image: "/verona.jpg",
        aliases: [],
        highlights: [],
        itineraryText: "Morning coffee in the piazza.",
        status: "published",
      }),
    ];

    const page1 = searchDestinations(docs, { q: "  Vérôna ", page: 1, pageSize: 2 });
    const page2 = searchDestinations(docs, { q: "  Vérôna ", page: 2, pageSize: 2 });

    expect(page1.totalCount).toBe(3);
    expect(page1.totalPages).toBe(2);
    expect(page1.results.map((r) => r.slug)).toEqual(["exact-match", "alias-match"]);
    expect(page1.results[0].matchField).toBe("exact_name");
    expect(page1.results[1].matchField).toBe("exact_alias");
    // Original display spelling preserved
    expect(page1.results[1].name).toBe("Città dell'Amore");
    expect(page1.results[1].matchedAlias).toBe("Verona");

    expect(page2.results.map((r) => r.slug)).toEqual(["itinerary-only"]);
    expect(page2.results[0].matchField).toBe("itinerary");
  });

  it("finds the same card via alias without duplicating it in results", () => {
    const docs = [
      indexDestination({
        slug: "lisbon",
        name: "Lisbon",
        region: "Tagus estuary, Portugal",
        summary: "Tiled hills and trams.",
        image: "/guide/lisbon.jpg",
        aliases: ["Lisboa", "Lisbôa", "Olisipo"],
        highlights: [],
        itineraryText: "Explore Belém Tower.",
        status: "published",
      }),
    ];

    const res = searchDestinations(docs, { q: "lisboa" });
    expect(res.totalCount).toBe(1);
    expect(res.results).toHaveLength(1);
    expect(res.results[0].slug).toBe("lisbon");
    expect(res.results[0].name).toBe("Lisbon");
    expect(res.results[0].matchedAlias).toBe("Lisboa");
  });

  it("excludes withdrawn/archived destinations from both main search and suggestions", () => {
    const places = new Map<string, (Guide & { aliases?: string[] }) | null>([
      [
        "kyoto",
        {
          name: "Kyoto",
          location: "Kansai, Japan",
          aliases: ["Miyako"],
          summary: "Bamboo groves and temples.",
          image: "/guide/kyoto.jpg",
          imageAlt: "Kyoto street",
          packages: [{ name: "Day Walk", duration: "1", days: ["Arashiyama"] }],
        },
      ],
      ["kyoto-retired", null], // Withdrawn release
    ]);
    const docs = indexCatalogReleases(places);
    docs.push(
      indexDestination({
        slug: "kyoto-draft",
        name: "Kyoto Secret",
        region: "Japan",
        summary: "Unpublished draft.",
        image: "/draft.jpg",
        aliases: ["Kyoto Draft"],
        highlights: [],
        itineraryText: "",
        status: "archived",
      }),
    );

    const searchRes = searchDestinations(docs, { q: "kyoto" });
    expect(searchRes.results.map((r) => r.slug)).toEqual(["kyoto"]);

    const suggestions = suggestDestinations(docs, "kyoto");
    expect(suggestions.map((s) => s.slug)).toEqual(["kyoto"]);
  });

  it("clears only the search term while preserving other selected filters", () => {
    const filters = parseSearchParams(new URLSearchParams("q=lisboa&region=Portugal&page=3&pageSize=6"));
    const cleared = clearSearchTermKeepFilters(filters);

    expect(cleared).toEqual({
      q: "",
      region: "Portugal",
      page: 1,
      pageSize: 6,
    });
    expect(buildSearchQueryString(cleared)).toBe("?region=Portugal&pageSize=6");
  });
});
