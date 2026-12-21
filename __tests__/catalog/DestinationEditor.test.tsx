/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DestinationEditor } from "@/components/catalog/DestinationEditor";
import { emptyDestination } from "@/lib/catalog/publishing";

jest.mock("@/lib/supabase/useSession", () => ({ useAccessToken: () => "staff-session" }));

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

test("validation targets real fields and a conflict keeps local edits until an explicit retry", async () => {
  const draft = { ...emptyDestination(), name: "Cove", summary: "Saved summary" };
  const saved = { slug: "cove", revision: 2, draft, published: { ...draft, summary: "Live summary" }, published_revision: 1 };
  const latest = { ...saved, revision: 3, draft: { ...draft, summary: "Other editor" } };
  const reply = (body: object, status = 200) => ({ ok: status === 200, status, json: async () => body });
  const fetch = jest.fn()
    .mockResolvedValueOnce(reply({ slugs: ["cove"], canPublish: false }))
    .mockResolvedValueOnce(reply({ edition: saved }))
    .mockResolvedValueOnce(reply({ edition: latest, error: "Conflict" }, 409))
    .mockResolvedValueOnce(reply({ edition: { ...latest, revision: 4, draft: { ...draft, summary: "My work" } } }));
  global.fetch = fetch;
  render(<DestinationEditor />);
  const picker = await screen.findByLabelText("Open destination");
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
    expect(document.getElementById(link.hash.slice(1))).not.toBeNull();
  }
  expect(screen.getByText("Write a summary.").getAttribute("href")).toBe("#summary");
  expect(screen.queryByText("Publish saved draft")).toBeNull();
  fireEvent.change(picker, { target: { value: "cove" } });
  await screen.findByDisplayValue("Saved summary");
  const summary = screen.getByLabelText("Summary") as HTMLTextAreaElement;
  fireEvent.change(summary, { target: { value: "My work" } });
  fireEvent.click(screen.getByText("Public"));
  expect(screen.getByText("Live summary")).toBeTruthy();
  fireEvent.click(screen.getByText("Saved draft"));
  expect(screen.getByText("Saved summary")).toBeTruthy();
  const save = screen.getByText("Save draft") as HTMLButtonElement;
  fireEvent.click(save);
  await screen.findByText("Other editor");
  expect(summary.value).toBe("My work");
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByText("Keep my text for review"));
  expect(fetch).toHaveBeenCalledTimes(3);
  fireEvent.click(save);
  await waitFor(() => expect(screen.getByText("Draft saved.")).toBeTruthy());
  expect(JSON.parse(fetch.mock.calls[3][1].body)).toMatchObject({ revision: 3, draft: { summary: "My work" } });
});
