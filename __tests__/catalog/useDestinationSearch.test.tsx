/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useDestinationSearch } from "@/hooks/useDestinationSearch";
import type { DestinationSearchResponse } from "@/types/catalog";

function Harness({ fetchImpl }: { fetchImpl: typeof fetch }) {
  const s = useDestinationSearch({
    initialRegion: "Japan",
    fetchImpl,
    debounceMs: 0,
  });
  return (
    <div>
      <input
        aria-label="q"
        value={s.query}
        onChange={(e) => s.setQuery(e.target.value)}
      />
      <button type="button" onClick={s.clearSearch}>
        Clear
      </button>
      <div data-testid="region">{s.region}</div>
      <div data-testid="count">{s.totalCount}</div>
      <div data-testid="results">{s.results.map((r) => r.name).join(",")}</div>
    </div>
  );
}

function makeResponse(query: string, names: string[]): DestinationSearchResponse {
  return {
    query,
    normalizedQuery: query.toLowerCase(),
    region: "Japan",
    results: names.map((name) => ({
      slug: name.toLowerCase(),
      name,
      region: "Japan",
      summary: "",
      image: "/guide/kyoto.jpg",
      aliases: [],
      matchField: "exact_name",
      score: 1000,
    })),
    totalCount: names.length,
    page: 1,
    pageSize: 12,
    totalPages: 1,
    availableRegions: ["Japan", "Portugal"],
  };
}

describe("useDestinationSearch cancellation & race protection (#558)", () => {
  it("ignores a slow response to an earlier query so the final query governs results and count", async () => {
    let resolveSlow!: (res: Response) => void;
    let resolveFast!: (res: Response) => void;

    const mockFetch: typeof fetch = jest.fn((input) => {
      const url = String(input);
      if (url.includes("/suggestions")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ suggestions: [] }),
        } as Response);
      }
      if (url.includes("q=ky")) {
        return new Promise<Response>((resolve) => {
          resolveSlow = resolve;
        });
      }
      if (url.includes("q=lisbon")) {
        return new Promise<Response>((resolve) => {
          resolveFast = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => makeResponse("", ["Kyoto", "Lisbon", "Jaipur"]),
      } as Response);
    });

    render(<Harness fetchImpl={mockFetch} />);

    const input = screen.getByLabelText("q");
    fireEvent.change(input, { target: { value: "ky" } });
    fireEvent.change(input, { target: { value: "lisbon" } });

    // Fast final response resolves FIRST
    await act(async () => {
      resolveFast({
        ok: true,
        json: async () => makeResponse("lisbon", ["Lisbon"]),
      } as Response);
    });

    await waitFor(() => {
      expect(screen.getByTestId("results").textContent).toBe("Lisbon");
      expect(screen.getByTestId("count").textContent).toBe("1");
    });

    // Slow earlier response resolves LATER — must NOT overwrite final query results!
    await act(async () => {
      resolveSlow({
        ok: true,
        json: async () => makeResponse("ky", ["Kyoto", "Kyushu"]),
      } as Response);
    });

    expect(screen.getByTestId("results").textContent).toBe("Lisbon");
    expect(screen.getByTestId("count").textContent).toBe("1");
  });

  it("clears only the search text while keeping the selected region filter", async () => {
    const mockFetch: typeof fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => makeResponse("", ["Kyoto"]),
    });

    render(<Harness fetchImpl={mockFetch} />);
    const input = screen.getByLabelText("q") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "kyoto" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(input.value).toBe("");
    expect(screen.getByTestId("region").textContent).toBe("Japan");
  });
});
