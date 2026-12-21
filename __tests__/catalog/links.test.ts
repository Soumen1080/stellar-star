import { lookup, mergeReleases } from "@/lib/catalog/links";
import { guides } from "@/lib/catalog/guides";

const mockReply = jest.fn();
jest.mock("react", () => ({ ...jest.requireActual("react"), cache: (fn: unknown) => fn }));
jest.mock("@/lib/supabase/server", () => ({
  isServerSupabaseConfigured: () => true,
  createServerAnonClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ abortSignal: mockReply }) }) }),
  }),
}));

test("malformed links never query storage", async () => {
  expect(await lookup("bad_slug")).toBe("missing");
  expect(mockReply).not.toHaveBeenCalled();
});

test("archiving replaces even a bundled guide", async () => {
  mockReply.mockResolvedValueOnce({ data: [{ slug: "kyoto", content: null }] });
  expect(await lookup("kyoto")).toBe("archived");
});

test("a service outage does not become a 404 or a stale guide", async () => {
  mockReply.mockRejectedValueOnce(new Error("timeout"));
  expect(await lookup("kyoto")).toBe("offline");
});

test("release projection drops private fields", () => {
  const content = { ...guides.get("kyoto")!, traveler: "private", draftImage: "/private.jpg" };
  expect(JSON.stringify(mergeReleases([{ slug: "kyoto", content }]).get("kyoto"))).not.toContain("private");
});
