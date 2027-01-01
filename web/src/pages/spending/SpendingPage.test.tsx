import {
  ApolloClient,
  HttpLink,
  InMemoryCache,
  NetworkStatus,
} from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UiStateProvider } from "@/lib/ui-state-provider";

import { SpendingPage } from ".";
import { MONTHLY_SPENDING_MAX_MONTHS } from "./spending-queries";

function createTestClient() {
  return new ApolloClient({
    link: new HttpLink({ uri: "http://localhost/graphql" }),
    cache: new InMemoryCache(),
  });
}

function renderSpendingPage() {
  const client = createTestClient();
  const result = render(
    <ApolloProvider client={client}>
      <UiStateProvider>
        <MemoryRouter>
          <SpendingPage />
        </MemoryRouter>
      </UiStateProvider>
    </ApolloProvider>,
  );
  return { ...result, client };
}

function gqlResponse(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function getActiveQuery(client: ApolloClient, queryName: string) {
  return [...client.getObservableQueries("active")].find(
    (q) => q.queryName === queryName,
  );
}

async function flushReactUpdates() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const sampleRunway = {
  status: "OK",
  displayCurrency: "EUR",
  cashAmount: "48000.000000",
  monthsUsed: ["2026-01", "2026-02", "2026-03"],
  isStale: false,
  allSpending: {
    averageMonthlySpending: "2400.000000",
    runwayMonths: 20,
    runwayYears: 1,
    runwayRemainingMonths: 8,
    exactMonths: "20.000000",
  },
  withoutExceptional: {
    averageMonthlySpending: "2000.000000",
    runwayMonths: 24,
    runwayYears: 2,
    runwayRemainingMonths: 0,
    exactMonths: "24.000000",
  },
};

const emptyRunway = {
  status: "NO_SPENDING_DATA",
  displayCurrency: "EUR",
  cashAmount: "48000.000000",
  monthsUsed: [],
  isStale: false,
  allSpending: null,
  withoutExceptional: null,
};

const sampleMonthlySpending = [
  {
    month: "2026-03",
    currency: "EUR",
    isComplete: true,
    total: "1450.000000",
    categories: [
      { category: "Housing", amount: "1000.000000", isExceptional: false },
      { category: "Groceries", amount: "450.000000", isExceptional: false },
    ],
  },
  {
    month: "2026-02",
    currency: "EUR",
    isComplete: true,
    total: "1300.000000",
    categories: [
      { category: "Housing", amount: "1000.000000", isExceptional: false },
      { category: "Groceries", amount: "300.000000", isExceptional: false },
    ],
  },
];

describe("SpendingPage", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows a brief loading state while both requests are pending", () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));

    renderSpendingPage();

    expect(screen.getByTestId("spending-loading-state")).toBeTruthy();
    expect(screen.getByText(/loading spending/i)).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("renders cash runway first and monthly spending below without duplicate requests and requests 6 months", async () => {
    let runwayCalls = 0;
    let spendingCalls = 0;
    let requestedSpendingLimit: number | null | undefined;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as {
            query: string;
            variables?: { limit?: number | null };
          })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        runwayCalls += 1;
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        spendingCalls += 1;
        requestedSpendingLimit = body?.variables?.limit;
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const spendingCard = await screen.findByTestId("monthly-spending-card");
    const trendCard = screen.getByTestId("spending-trend-card");
    const breakdownCard = screen.getByTestId("spending-breakdown-card");

    expect(runwayCard.textContent).toContain("1 year 8 months");
    expect(runwayCard.textContent).toContain("2 years");
    expect(spendingCard.textContent).toContain("€1,450.00");
    expect(breakdownCard.textContent).toContain("Housing");
    expect(
      runwayCard.compareDocumentPosition(trendCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      trendCard.compareDocumentPosition(breakdownCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(runwayCalls).toBe(1);
    expect(spendingCalls).toBe(1);
    expect(requestedSpendingLimit).toBe(MONTHLY_SPENDING_MAX_MONTHS);
    expect(requestedSpendingLimit).toBe(6);
  });

  it("synchronizes selected period between tapping a trend column and the breakdown period selector", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({
          cashRunway: {
            ...sampleRunway,
            monthsUsed: ["2026-02", "2026-03"],
          },
        });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    await screen.findByTestId("spending-trend-card");

    // Opens on the average of the complete months used by cash runway
    expect(
      screen
        .getByTestId("spending-period-option-average")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "€1,375.00",
    );

    // Tapping a trend column selects that month in BOTH the trend chart and period selector
    fireEvent.click(screen.getByTestId("spending-trend-column-2026-03"));
    expect(
      screen
        .getByTestId("spending-trend-column-2026-03")
        .getAttribute("data-selected"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("spending-period-option-2026-03")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "€1,450.00",
    );
    expect(
      screen.getByTestId("spending-trend-selected-summary").textContent,
    ).toContain("Mar 2026");
    expect(
      screen.getByTestId("spending-delta-Groceries").textContent,
    ).toContain("+€150.00 vs avg");

    // Switching via period selector updates the trend column selection too
    fireEvent.click(screen.getByTestId("spending-period-option-2026-02"));
    expect(
      screen
        .getByTestId("spending-trend-column-2026-02")
        .getAttribute("data-selected"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("spending-trend-column-2026-03")
        .getAttribute("data-selected"),
    ).toBe("false");
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "€1,300.00",
    );
  });

  it("omits the average period and opens on the newest month when not all cash runway months are loaded", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    await screen.findByTestId("spending-breakdown-card");

    expect(screen.queryByTestId("spending-period-option-average")).toBeNull();
    expect(
      screen
        .getByTestId("spending-period-option-2026-03")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByTestId("spending-breakdown-period-title").textContent,
    ).toBe("Mar 2026");
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "€1,450.00",
    );
  });

  it("shows a brief empty state when no spending is stored yet", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: emptyRunway });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: [] });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(await screen.findByTestId("spending-empty-state")).toBeTruthy();
    expect(screen.getByText("No spending data yet")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("shows a brief error state when both requests fail and retries both", async () => {
    let shouldFail = true;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (shouldFail) {
        return Promise.reject(new Error("network failure"));
      }

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(await screen.findByTestId("spending-error-state")).toBeTruthy();
    expect(screen.getByText("Could not load spending")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();

    shouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("monthly-spending-card")).toBeTruthy();
  });

  it("keeps monthly spending working when only cash runway fails and allows retrying runway", async () => {
    let runwayShouldFail = true;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        if (runwayShouldFail) {
          return Promise.reject(new Error("runway failed"));
        }
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayError = await screen.findByTestId("cash-runway-error-state");
    const spendingCard = await screen.findByTestId("monthly-spending-card");
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(runwayError.textContent).toContain("Could not load cash runway");
    expect(spendingCard.textContent).toContain("€1,450.00");
    // No average reference line when cash runway failed
    expect(
      screen
        .getByTestId("spending-trend-chart-bars")
        .querySelector("line.recharts-reference-line-line"),
    ).toBeNull();
    expect(screen.getByTestId("spending-breakdown-card")).toBeTruthy();
    expect(
      runwayError.compareDocumentPosition(spendingCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    runwayShouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    const runwayCard = await screen.findByTestId("cash-runway-card");
    expect(runwayCard.textContent).toContain("1 year 8 months");
    expect(screen.getByTestId("monthly-spending-card")).toBeTruthy();
  });

  it("keeps cash runway working when only monthly spending fails and allows retrying monthly spending", async () => {
    let spendingShouldFail = true;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        if (spendingShouldFail) {
          return Promise.reject(new Error("spending failed"));
        }
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const spendingError = await screen.findByTestId(
      "monthly-spending-error-state",
    );
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
    expect(runwayCard.textContent).toContain("1 year 8 months");
    expect(spendingError.textContent).toContain(
      "Could not load monthly spending",
    );
    expect(
      runwayCard.compareDocumentPosition(spendingError) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    spendingShouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    const spendingCard = await screen.findByTestId("monthly-spending-card");
    expect(spendingCard.textContent).toContain("€1,450.00");
    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
  });

  it("stays non-blank when monthly spending resolves before cash runway finishes loading", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return new Promise(() => {});
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: [] });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(await screen.findByTestId("cash-runway-loading-state")).toBeTruthy();
    expect(screen.getByText(/loading cash runway/i)).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("stays non-blank when cash runway resolves before monthly spending finishes loading", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: emptyRunway });
      }
      if (query.includes("monthlySpending")) {
        return new Promise(() => {});
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(
      await screen.findByTestId("monthly-spending-loading-state"),
    ).toBeTruthy();
    expect(screen.getByText(/loading monthly spending/i)).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("shows cash runway explanation above monthly spending when only partial months exist", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({
          cashRunway: {
            status: "NO_USABLE_MONTHS",
            displayCurrency: "EUR",
            cashAmount: "48000.000000",
            monthsUsed: [],
            isStale: false,
            allSpending: null,
            withoutExceptional: null,
          },
        });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({
          monthlySpending: [
            {
              month: "2026-04",
              currency: "EUR",
              isComplete: false,
              total: "600.000000",
              categories: [
                {
                  category: "Groceries",
                  amount: "600.000000",
                  isExceptional: false,
                },
              ],
            },
          ],
        });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const spendingCard = await screen.findByTestId("monthly-spending-card");
    expect(runwayCard.textContent).toContain(
      "Needs at least one complete past month of spending.",
    );
    expect(spendingCard.textContent).toContain("€600.00");
    expect(
      runwayCard.compareDocumentPosition(spendingCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("masks monetary values on both cards when hide values mode is enabled", async () => {
    window.localStorage.setItem("ui.hide_values", "true");

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { container } = renderSpendingPage();

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("monthly-spending-card")).toBeTruthy();

    expect(screen.getByText("1 year 8 months")).toBeTruthy();
    const html = container.innerHTML;
    for (const forbidden of [
      "48,000",
      "48000",
      "2,400",
      "2400",
      "2,000",
      "1,450",
      "1450",
      "1,300",
      "1300",
      "450",
    ]) {
      expect(html).not.toContain(forbidden);
    }
    expect(screen.getAllByText("€••••").length).toBeGreaterThanOrEqual(6);
    expect(
      screen.getByTestId("spending-trend-chart-bars").getAttribute("data-hidden"),
    ).toBe("true");
    expect(
      screen.getByTestId("spending-donut-figure").getAttribute("aria-label"),
    ).not.toContain("1,450");
  });

  it("keeps showing cash runway when its background refetch fails after data is already shown", async () => {
    let runwayShouldFail = false;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        if (runwayShouldFail) {
          return Promise.reject(new Error("runway refetch failed"));
        }
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { client } = renderSpendingPage();

    expect(await screen.findByText("1 year 8 months")).toBeTruthy();
    expect(await screen.findByTestId("monthly-spending-card")).toBeTruthy();

    runwayShouldFail = true;
    const runwayQuery = getActiveQuery(client, "CashRunway");
    expect(runwayQuery).toBeDefined();
    await expect(runwayQuery!.refetch()).rejects.toThrow(
      "runway refetch failed",
    );

    await waitFor(() => {
      const result = runwayQuery!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.error);
      expect(result.error).toBeDefined();
    });
    await flushReactUpdates();

    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.getByText("1 year 8 months")).toBeTruthy();
    expect(screen.getByTestId("monthly-spending-card")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-error-state")).toBeNull();
    expect(screen.queryByTestId("spending-error-state")).toBeNull();
  });

  it("keeps showing monthly spending when its background refetch fails after data is already shown", async () => {
    let spendingShouldFail = false;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        if (spendingShouldFail) {
          return Promise.reject(new Error("spending refetch failed"));
        }
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { client } = renderSpendingPage();

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("spending-trend-card")).toBeTruthy();
    expect(screen.getAllByText("€1,450.00").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByTestId("spending-category-row-Groceries").textContent,
    ).toContain("€450.00");

    spendingShouldFail = true;
    const spendingQuery = getActiveQuery(client, "MonthlySpending");
    expect(spendingQuery).toBeDefined();
    await expect(spendingQuery!.refetch()).rejects.toThrow(
      "spending refetch failed",
    );

    await waitFor(() => {
      const result = spendingQuery!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.error);
      expect(result.error).toBeDefined();
    });
    await flushReactUpdates();

    expect(screen.getByTestId("monthly-spending-card")).toBeTruthy();
    expect(screen.getAllByText("€1,450.00").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByTestId("spending-category-row-Groceries").textContent,
    ).toContain("€450.00");
    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.queryByTestId("monthly-spending-error-state")).toBeNull();
    expect(screen.queryByTestId("spending-error-state")).toBeNull();
  });

  it("keeps showing both cards when both background refetches fail", async () => {
    let shouldFail = false;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (shouldFail) {
        return Promise.reject(new Error("refetch failed"));
      }

      if (query.includes("cashRunway")) {
        return gqlResponse({ cashRunway: sampleRunway });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: sampleMonthlySpending });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { client } = renderSpendingPage();

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("monthly-spending-card")).toBeTruthy();

    shouldFail = true;
    const runwayQuery = getActiveQuery(client, "CashRunway");
    const spendingQuery = getActiveQuery(client, "MonthlySpending");
    expect(runwayQuery).toBeDefined();
    expect(spendingQuery).toBeDefined();
    await expect(runwayQuery!.refetch()).rejects.toThrow("refetch failed");
    await expect(spendingQuery!.refetch()).rejects.toThrow("refetch failed");

    await waitFor(() => {
      for (const query of [runwayQuery!, spendingQuery!]) {
        const result = query.getCurrentResult();
        expect(result.loading).toBe(false);
        expect(result.networkStatus).toBe(NetworkStatus.error);
        expect(result.error).toBeDefined();
      }
    });
    await flushReactUpdates();

    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.getByText("1 year 8 months")).toBeTruthy();
    expect(screen.getByTestId("monthly-spending-card")).toBeTruthy();
    expect(screen.getAllByText("€1,450.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId("cash-runway-error-state")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-error-state")).toBeNull();
    expect(screen.queryByTestId("spending-error-state")).toBeNull();
  });
});
