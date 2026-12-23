import { GET as searchGet } from "@/app/api/destinations/search/route";
import { GET as suggestionsGet } from "@/app/api/destinations/suggestions/route";
import { catalog } from "@/lib/catalog/links";
import { guides, type Guide } from "@/lib/catalog/guides";

jest.mock("@/lib/catalog/links", () => ({
  catalog: jest.fn(),
}));

describe("Destination search & suggestions API routes (#558)", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    const map = new Map<string, Guide | null>(guides);
    // Simulate a withdrawn/archived destination that mentions Kyoto
    map.set("withdrawn-kyoto", null);
    jest.mocked(catalog).mockResolvedValue(map);
  });

  it("GET /api/destinations/search matches aliases without duplicating cards and excludes withdrawn places", async () => {
    const res = await searchGet(
      new Request("https://example.com/api/destinations/search?q=lisboa"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.totalCount).toBe(1);
    expect(body.results[0]).toMatchObject({
      slug: "lisbon",
      name: "Lisbon",
      matchedAlias: "Lisboa",
      matchField: "exact_alias",
    });
  });

  it("GET /api/destinations/suggestions never returns withdrawn destinations", async () => {
    const res = await suggestionsGet(
      new Request("https://example.com/api/destinations/suggestions?q=ky%C5%8Dto"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.suggestions.map((s: { slug: string }) => s.slug)).toEqual(["kyoto"]);
  });
});
