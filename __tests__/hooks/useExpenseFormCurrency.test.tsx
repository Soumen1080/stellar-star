/**
 * @jest-environment jsdom
 */

// Regression tests for issue #222.
//
// handleSubmit omitted `currency` from its useCallback dependency array while
// reading it in the body, so the callback held the value from the render that
// created it — "XLM", the initial state. Switching the dropdown re-rendered the
// hook and produced a new callback, but the form submitted whichever one it had
// captured, so a USD or INR expense took the `currency === "XLM"` branch: no
// rate was fetched, no conversion applied, and the amount was stored tagged XLM.
//
// These tests drive the hook the way the form does — change the currency, then
// submit — and assert on what reaches addExpense. They fail against the old
// dependency array and pass with `currency` present.

import type { FormEvent, ReactNode } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useExpenseForm } from "@/hooks/useExpenseForm";
import { useExpense } from "@/hooks/useExpense";
import { fetchExchangeRate } from "@/lib/fx/quote";
import { CorrectExpenseModal } from "@/components/expenses/CorrectExpenseModal";
import type { Expense, Member } from "@/types/expense";

let mockLocale = "en-US";

jest.mock("@/context/LocaleContext", () => {
  const actual = jest.requireActual("@/context/LocaleContext");
  return {
    ...actual,
    useLocale: () => ({
      ...actual.useLocale(),
      locale: mockLocale,
    }),
  };
});

jest.mock("@/components/ui/Modal", () => ({
  Modal: ({
    open,
    title,
    description,
    children,
  }: {
    open: boolean;
    title?: string;
    description?: string;
    children: ReactNode;
  }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        {title && <h2>{title}</h2>}
        {description && <p>{description}</p>}
        {children}
      </div>
    ) : null,
}));

jest.mock("@/hooks/useExpense", () => ({ useExpense: jest.fn() }));
jest.mock("@/lib/fx/quote", () => ({
  fetchExchangeRate: jest.fn(),
  describeAge: () => "3 minutes",
}));

jest.mock("@/components/ui/Toast", () => ({
  useToast: () => ({
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  }),
}));

const mockedUseExpense = useExpense as jest.MockedFunction<typeof useExpense>;
const mockedFetchRate = fetchExchangeRate as jest.MockedFunction<typeof fetchExchangeRate>;

const ADDR_A = "GDQAXCC66ZI3RLPA72TTWGI2MN6K4LH3JEM6NKXKR7LPJ3R7OYIJF5LV";
const ADDR_B = "GAYP4BR4UCI2OT6T7OMVZWWDGCFXHCB7NH64UNGPUHSND3F5SJKBS7AU";

const defaultMembers: Member[] = [
  { id: "member-1", name: "Asha", walletAddress: ADDR_A, weight: 1 },
  { id: "member-2", name: "Ravi", walletAddress: ADDR_B, weight: 1 },
];

/** A submit event whose preventDefault the hook calls. */
function submitEvent() {
  return { preventDefault: () => undefined } as unknown as FormEvent;
}

describe("useExpenseForm currency freshness (issue #222)", () => {
  let addExpense: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockLocale = "en-US";
    addExpense = jest.fn().mockResolvedValue(undefined);
    mockedUseExpense.mockReturnValue({ addExpense } as unknown as ReturnType<typeof useExpense>);
  });

  /** Fills in a valid form, then switches the currency — the reported sequence. */
  async function fillAndSwitch(to: string) {
    const hook = renderHook(() => useExpenseForm({ defaultMembers }));

    await act(async () => {
      hook.result.current.setTitle("Dinner");
      hook.result.current.setTotalAmount("100");
    });
    await act(async () => {
      hook.result.current.setCurrency(to);
    });

    return hook;
  }

  it("submits the currency selected after mount, not the initial XLM", async () => {
    mockedFetchRate.mockResolvedValue({
      rate: "0.25",
      fetchedAtIso: "2026-01-01T00:00:00.000Z",
      stale: false,
      rateAgeMs: 0,
      source: "test",
    } as Awaited<ReturnType<typeof fetchExchangeRate>>);

    const hook = await fillAndSwitch("USD");

    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));

    const saved = addExpense.mock.calls[0][0] as Expense;
    expect(saved.currency).toBe("USD");
    // The rate was actually applied: 100 USD * 0.25 = 25 XLM. Under the stale
    // closure this stayed "100.0000000" because the conversion was skipped.
    expect(saved.totalAmount).toBe("25.0000000");
    expect(saved.exchangeRate).toBe("0.25");
  });

  it("fetches a rate for the selected currency instead of skipping conversion", async () => {
    mockedFetchRate.mockResolvedValue({
      rate: "0.012",
      fetchedAtIso: "2026-01-01T00:00:00.000Z",
      stale: false,
      rateAgeMs: 0,
      source: "test",
    } as Awaited<ReturnType<typeof fetchExchangeRate>>);

    const hook = await fillAndSwitch("INR");

    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));

    // The stale closure never reached this call at all.
    expect(mockedFetchRate).toHaveBeenCalledWith("INR");
    expect((addExpense.mock.calls[0][0] as Expense).currency).toBe("INR");
  });

  it("converts a fractional fiat amount without floating-point drift", async () => {
    mockedFetchRate.mockResolvedValue({
      rate: "0.123456789",
      fetchedAtIso: "2026-01-01T00:00:00.000Z",
      stale: false,
      rateAgeMs: 0,
      source: "test",
    } as Awaited<ReturnType<typeof fetchExchangeRate>>);

    const hook = renderHook(() => useExpenseForm({ defaultMembers }));
    await act(async () => {
      hook.result.current.setTitle("Exact conversion");
      hook.result.current.setTotalAmount("10.01");
      hook.result.current.setCurrency("USD");
    });
    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));
    expect((addExpense.mock.calls[0][0] as Expense).totalAmount).toBe("1.2358025");
  });

  it("honours the degraded path for the freshly selected currency", async () => {
    // Rate unavailable: the expense must not be created, and the form must say
    // so naming the currency the user actually chose.
    mockedFetchRate.mockResolvedValue(null);

    const hook = await fillAndSwitch("USD");

    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    expect(addExpense).not.toHaveBeenCalled();
    await waitFor(() => expect(hook.result.current.rateUnavailable).toBe(true));
  });

  it("still short-circuits conversion when XLM is chosen", async () => {
    // The other direction: switching away and back must not leave a currency
    // behind that triggers a pointless rate fetch.
    const hook = await fillAndSwitch("USD");

    await act(async () => {
      hook.result.current.setCurrency("XLM");
    });

    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));

    expect(mockedFetchRate).not.toHaveBeenCalled();

    const saved = addExpense.mock.calls[0][0] as Expense;
    expect(saved.currency).toBe("XLM");
    expect(saved.totalAmount).toBe("100.0000000");
    expect(saved.exchangeRate).toBeUndefined();
  });

  it("blocks conversion with a stale (degraded) quote instead of saving it", async () => {
    // #323: a cached rate past its TTL is a degraded state. It used to be
    // saved with an info toast; now it must not convert at all.
    mockedFetchRate.mockResolvedValue({
      rate: "0.25",
      fetchedAtIso: "2026-01-01T00:00:00.000Z",
      stale: true,
      rateAgeMs: 180_000,
      source: "cache",
    } as Awaited<ReturnType<typeof fetchExchangeRate>>);

    const hook = await fillAndSwitch("USD");

    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    expect(addExpense).not.toHaveBeenCalled();
    expect(hook.result.current.quoteState).toBe("stale");
    expect(hook.result.current.errors.quote).toMatch(/cached rate/i);
  });

  it("blocks conversion when providers disagree", async () => {
    mockedFetchRate.mockResolvedValue({
      rate: "0.25",
      fetchedAtIso: "2026-01-01T00:00:00.000Z",
      stale: false,
      rateAgeMs: 0,
      source: "coingecko",
      spreadBps: 450,
    } as Awaited<ReturnType<typeof fetchExchangeRate>>);

    const hook = await fillAndSwitch("EUR");
    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    expect(addExpense).not.toHaveBeenCalled();
    expect(hook.result.current.quoteState).toBe("disagreement");
  });

  it("still allows direct settlement-asset entry after a degraded quote", async () => {
    mockedFetchRate.mockResolvedValue(null);
    const hook = await fillAndSwitch("USD");
    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });
    expect(addExpense).not.toHaveBeenCalled();

    await act(async () => {
      hook.result.current.setCurrency("XLM");
    });
    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));
    expect((addExpense.mock.calls[0][0] as Expense).totalAmount).toBe("100.0000000");
  });

  it("saves the full, immutable provenance of the locked quote", async () => {
    mockedFetchRate.mockResolvedValue({
      rate: "3.2493827",
      fetchedAtIso: "2026-10-20T08:00:00.000Z",
      stale: false,
      rateAgeMs: 0,
      source: "coingecko",
      spreadBps: 12,
    } as Awaited<ReturnType<typeof fetchExchangeRate>>);

    const hook = renderHook(() => useExpenseForm({ defaultMembers }));
    await act(async () => {
      hook.result.current.setTitle("Museum");
      hook.result.current.setTotalAmount("25.00");
      hook.result.current.setCurrency("EUR");
    });
    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));
    const saved = addExpense.mock.calls[0][0] as Expense;
    expect(saved).toMatchObject({
      currency: "EUR",
      enteredAmount: "25.00",
      totalAmount: "81.2345675",
      exchangeRate: "3.2493827",
      exchangeRateSource: "coingecko",
      exchangeRateTimestamp: "2026-10-20T08:00:00.000Z",
      settlementAsset: "native",
    });
  });

  it("records no quote and no conversion for native-asset input", async () => {
    const hook = renderHook(() => useExpenseForm({ defaultMembers }));
    await act(async () => {
      hook.result.current.setTitle("Fuel");
      hook.result.current.setTotalAmount("12.5");
    });
    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));
    expect(mockedFetchRate).not.toHaveBeenCalled();
    const saved = addExpense.mock.calls[0][0] as Expense;
    expect(saved.totalAmount).toBe("12.5000000");
    expect(saved.exchangeRate).toBeUndefined();
    expect(saved.exchangeRateSource).toBeUndefined();
    expect(hook.result.current.quoteState).toBe("native");
  });

  it("retains amount across locale switch, re-validates with current locale, and submits latest members", async () => {
    mockLocale = "en-US";
    const hook = renderHook(() => useExpenseForm({ defaultMembers }));

    // Enter a comma-decimal amount while in en-US and attempt submit -> fails en-US validation.
    await act(async () => {
      hook.result.current.setTitle("Cafe");
      hook.result.current.setTotalAmount("12,50");
    });
    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    expect(addExpense).not.toHaveBeenCalled();
    expect(hook.result.current.errors.totalAmount).toBeTruthy();
    expect(hook.result.current.totalAmount).toBe("12,50");

    // Switch to de-DE where comma is the decimal separator and update members.
    mockLocale = "de-DE";
    hook.rerender();

    expect(hook.result.current.totalAmount).toBe("12,50");
    expect(hook.result.current.errors.totalAmount).toBeUndefined();

    await act(async () => {
      hook.result.current.updateMember("member-2", { name: "Ravi Updated" });
      hook.result.current.addMember();
    });

    const addedId = hook.result.current.members[2].id;
    await act(async () => {
      hook.result.current.updateMember(addedId, { name: "Meera" });
    });

    await act(async () => {
      await hook.result.current.handleSubmit(submitEvent());
    });

    await waitFor(() => expect(addExpense).toHaveBeenCalledTimes(1));
    const saved = addExpense.mock.calls[0][0] as Expense;
    expect(saved.enteredAmount).toBe("12.50");
    expect(saved.totalAmount).toBe("12.5000000");
    expect(saved.members.map((m) => m.name)).toEqual(["Asha", "Ravi Updated", "Meera"]);
  });
});

describe("CorrectExpenseModal active target freshness (issue #513)", () => {
  const mkExpense = (id: string, title: string, totalAmount: string): Expense => ({
    id,
    title,
    totalAmount,
    currency: "XLM",
    settlementAsset: "native",
    splitMode: "equal",
    paidByMemberId: "member-1",
    members: defaultMembers,
    shares: [
      { memberId: "member-1", name: "Asha", walletAddress: ADDR_A, amount: "25.0000000", paid: true },
      { memberId: "member-2", name: "Ravi", walletAddress: ADDR_B, amount: "25.0000000", paid: true },
    ],
    createdAt: "2026-10-01T00:00:00.000Z",
    settled: true,
  });

  it("targets the currently displayed expense when the expense prop changes while open", async () => {
    const exp1 = mkExpense("exp-first", "Dinner", "50.0000000");
    const exp2 = mkExpense("exp-second", "Hotel", "80.0000000");
    const onCreateCorrection = jest.fn(async (correction: Expense) => correction);
    const onClose = jest.fn();

    const { rerender } = render(
      <CorrectExpenseModal
        open={true}
        onClose={onClose}
        expense={exp1}
        currentUserPublicKey={ADDR_A}
        onCreateCorrection={onCreateCorrection}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Adjustment \/ Offset/i }));
    expect((screen.getByLabelText(/Adjusted Total Amount/i) as HTMLInputElement).value).toBe("50.0000000");
    fireEvent.change(screen.getByLabelText(/Audit Reason/i), {
      target: { value: "Old reason for first expense" },
    });

    // Switch displayed expense while the dialog remains open.
    rerender(
      <CorrectExpenseModal
        open={true}
        onClose={onClose}
        expense={exp2}
        currentUserPublicKey={ADDR_A}
        onCreateCorrection={onCreateCorrection}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Adjustment \/ Offset/i }));
    expect((screen.getByLabelText(/Adjusted Total Amount/i) as HTMLInputElement).value).toBe("80.0000000");

    fireEvent.change(screen.getByLabelText(/Adjusted Total Amount/i), {
      target: { value: "70.0000000" },
    });
    fireEvent.change(screen.getByLabelText(/Audit Reason/i), {
      target: { value: "Adjusting hotel total" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Create Linked Correction/i }));

    await waitFor(() => expect(onCreateCorrection).toHaveBeenCalledTimes(1));
    const submitted = onCreateCorrection.mock.calls[0][0] as Expense;
    expect(submitted.correctionOfExpenseId).toBe("exp-second");
    expect(submitted.totalAmount).toBe("70.0000000");
  });
});
