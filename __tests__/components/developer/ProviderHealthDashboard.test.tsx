/**
 * @jest-environment jsdom
 */

import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { ProviderHealthDashboard } from "@/components/developer/ProviderHealthDashboard";

const mockUseToast = jest.fn();

jest.mock("@/components/ui/Toast", () => ({
  useToast: () => mockUseToast(),
}));

function makeProviders(latencyMs: number) {
  return [
    {
      id: "stellar-horizon",
      name: "Stellar Horizon",
      domain: "stellar",
      priority: 1,
      capabilities: ["stellar:submit"],
      health: "healthy" as const,
      disabled: false,
      averageLatencyMs: latencyMs,
      consecutiveFailures: 0,
      consecutiveSuccesses: 5,
      totalRequests: 10,
      totalFailures: 0,
    },
  ];
}

describe("ProviderHealthDashboard polling stability (issue #513)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    // Simulate a caller/context returning fresh toast callback identities every render.
    mockUseToast.mockImplementation(() => ({
      success: jest.fn(),
      error: jest.fn(),
      info: jest.fn(),
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("keeps a single polling interval across rerenders, cleans up on unmount, and ignores stale responses", async () => {
    const setIntervalSpy = jest.spyOn(global, "setInterval");
    const clearIntervalSpy = jest.spyOn(global, "clearInterval");

    let resolveInitial!: (res: Response) => void;
    const fetchMock = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveInitial = resolve;
          }),
      )
      .mockResolvedValue({
        ok: true,
        json: async () => ({ providers: makeProviders(42) }),
      } as unknown as Response);

    global.fetch = fetchMock as unknown as typeof fetch;

    const { rerender, unmount } = render(<ProviderHealthDashboard />);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    // Rerender while useToast returns new callback identities: must not restart polling or duplicate initial request.
    rerender(<ProviderHealthDashboard />);
    rerender(<ProviderHealthDashboard />);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    // Trigger a newer scheduled poll before the initial request resolves.
    await act(async () => {
      jest.advanceTimersByTime(15_000);
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByText("42ms")).toBeTruthy());

    // Now resolve the earlier initial request with stale latency (999ms); screen must keep 42ms.
    await act(async () => {
      resolveInitial({
        ok: true,
        json: async () => ({ providers: makeProviders(999) }),
      } as unknown as Response);
      await Promise.resolve();
    });

    expect(screen.getByText("42ms")).toBeTruthy();
    expect(screen.queryByText("999ms")).toBeNull();

    // Unmount clears the interval and prevents further refreshes.
    unmount();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(45_000);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
