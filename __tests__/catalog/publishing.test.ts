import { execFileSync } from "node:child_process";
import { revalidatePath } from "next/cache";
import { GET, POST } from "@/app/api/manage/destinations/route";
import { signWalletSession } from "@/lib/supabase/serverAuth";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { auditDestinationRelease } from "@/lib/audit/privilegedAudit";
import { emptyDestination, publicationErrors, type Edition } from "@/lib/catalog/publishing";

jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));
jest.mock("@/lib/config/serverEnv", () => ({
  serverEnv: { destinationEditors: "ALICE,BOB", destinationPublishers: "PUBLISHER" },
}));
jest.mock("@/lib/supabase/server", () => ({ createServiceRoleClient: jest.fn() }));
jest.mock("@/lib/audit/privilegedAudit", () => ({ auditDestinationRelease: jest.fn() }));

const draft = {
  name: "Cove", summary: "Old beach", image: "/old.jpg", imageAlt: "Palm trees",
  packages: [{ name: "Walk", duration: "1", days: ["Explore the tide pools"] }],
};
const current: Edition = { slug: "cove", revision: 3, draft, published: draft, published_revision: 2 };
const read = jest.fn();
const insert = jest.fn();
const client = {
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }), insert }),
};

function request(actor: string, body?: object) {
  return new Request("https://example.com/api/manage/destinations?slug=cove", {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${signWalletSession(actor)}`, "Content-Type": "application/json" },
    body: body && JSON.stringify({ slug: "cove", revision: 3, ...body }),
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(createServiceRoleClient).mockReturnValue(client as unknown as ReturnType<typeof createServiceRoleClient>);
  read.mockResolvedValue({ data: current });
  insert.mockResolvedValue({ error: null });
});

test("the database protects drafts, release history and concurrent appends", () => {
  execFileSync(process.execPath, ["__tests__/catalog/publishingDb.mjs"], { timeout: 20_000 });
}, 25_000);

test("anonymous and ordinary wallets cannot access staff storage", async () => {
  expect((await GET(new Request("https://example.com"))).status).toBe(401);
  expect((await GET(request("VISITOR"))).status).toBe(403);
  expect((await POST(request("VISITOR", { action: "save", draft }))).status).toBe(403);
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});

test.each(["publish", "archive"])("editor cannot %s even with a forged role", async action => {
  const response = await POST(request("ALICE", { action, canPublish: true, actor_wallet: "PUBLISHER" }));
  expect(response.status).toBe(403);
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});

test("saving incomplete changes preserves the publication", async () => {
  const response = await POST(request("ALICE", { action: "save", draft: { ...emptyDestination(), private: true } }));
  expect(await response.json()).toEqual({ edition: { ...current, draft: emptyDestination(), revision: 4 } });
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({ actor_wallet: "ALICE", content: emptyDestination() }));
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("publication validates the saved version and returns field targets", async () => {
  const invalid = { ...draft, imageAlt: " ", summary: "", packages: [{ name: "Walk", duration: "-2", days: [""] }] };
  read.mockResolvedValue({ data: { ...current, draft: invalid } });
  const response = await POST(request("PUBLISHER", { action: "publish", draft }));
  expect(response.status).toBe(422);
  expect((await response.json()).issues).toEqual(publicationErrors(invalid));
  expect(publicationErrors(invalid).map(issue => issue.field)).toEqual(["summary", "imageAlt", "duration-0", "day-0-0"]);
  expect(insert).not.toHaveBeenCalled();
});

test("stale clients and a racing insert receive the new draft for comparison", async () => {
  const latest = { ...current, revision: 4, draft: { ...draft, summary: "Alice's changes" } };
  const save = () => POST(request("BOB", { action: "save", draft }));
  read.mockResolvedValueOnce({ data: latest });
  const stale = await save();
  expect(stale.status).toBe(409);
  expect((await stale.json()).edition).toEqual(latest);
  expect(insert).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ data: current }).mockResolvedValueOnce({ data: latest });
  insert.mockResolvedValue({ error: { code: "23505" } });
  const race = await save();
  expect(race.status).toBe(409);
  expect((await race.json()).edition).toEqual(latest);
  expect(auditDestinationRelease).not.toHaveBeenCalled();
});

test.each(["publish", "archive"])("%s attributes the action and refreshes both pages", async action => {
  const response = await POST(request("PUBLISHER", { action, draft: emptyDestination() }));
  expect(response.status).toBe(200);
  expect(insert).toHaveBeenCalledWith({ action, slug: "cove", revision: 4, actor_wallet: "PUBLISHER", content: draft });
  expect(auditDestinationRelease).toHaveBeenCalledWith(client, expect.objectContaining({ action, wallet: "PUBLISHER", revision: 4 }));
  expect(revalidatePath).toHaveBeenCalledWith("/destinations");
  expect(revalidatePath).toHaveBeenCalledWith("/destinations/cove");
  expect((await response.json()).edition.published).toEqual(action === "publish" ? draft : null);
});
