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
import {
  MONTHLY_INCOME_MAX_MONTHS,
  MONTHLY_SPENDING_MAX_MONTHS,
} from "./spending-queries";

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

const sampleMonthlyIncome = [
  {
    month: "2026-03",
    currency: "EUR",
    isComplete: true,
    total: "1200.000000",
    sources: [
      {
        source: "Unemployment benefit",
        amount: "1000.000000",
        isOccasional: false,
      },
      { source: "Family", amount: "200.000000", isOccasional: true },
    ],
  },
  {
    month: "2026-02",
    currency: "EUR",
    isComplete: true,
    total: "1000.000000",
    sources: [
      {
        source: "Unemployment benefit",
        amount: "1000.000000",
        isOccasional: false,
      },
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

  it("shows a brief loading state while all requests are pending", () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));

    renderSpendingPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Cash flow" }),
    ).toBeTruthy();
    expect(screen.getByTestId("spending-loading-state")).toBeTruthy();
    expect(screen.getByText(/loading cash flow/i)).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("cash-flow-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("renders Cash flow heading, cash runway, income vs spending, spending trend, and breakdown in order without duplicate requests", async () => {
    let runwayCalls = 0;
    let spendingCalls = 0;
    let incomeCalls = 0;
    let requestedSpendingLimit: number | null | undefined;
    let requestedIncomeLimit: number | null | undefined;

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
      if (query.includes("monthlyIncome")) {
        incomeCalls += 1;
        requestedIncomeLimit = body?.variables?.limit;
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Cash flow" }),
    ).toBeTruthy();
    const runwayCard = await screen.findByTestId("cash-runway-card");
    const cashFlowCard = await screen.findByTestId("cash-flow-card");
    const spendingCard = await screen.findByTestId("monthly-spending-card");
    const trendCard = screen.getByTestId("spending-trend-card");
    const breakdownCard = screen.getByTestId("spending-breakdown-card");

    expect(runwayCard.textContent).toContain("1 year 8 months");
    expect(runwayCard.textContent).toContain("2 years");
    expect(cashFlowCard.textContent).toContain("Unemployment benefit");
    expect(spendingCard.textContent).toContain("€1,450.00");
    expect(breakdownCard.textContent).toContain("Housing");
    expect(
      runwayCard.compareDocumentPosition(cashFlowCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      cashFlowCard.compareDocumentPosition(trendCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      trendCard.compareDocumentPosition(breakdownCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(runwayCalls).toBe(1);
    expect(spendingCalls).toBe(1);
    expect(incomeCalls).toBe(1);
    expect(requestedSpendingLimit).toBe(MONTHLY_SPENDING_MAX_MONTHS);
    expect(requestedSpendingLimit).toBe(6);
    expect(requestedIncomeLimit).toBe(MONTHLY_INCOME_MAX_MONTHS);
    expect(requestedIncomeLimit).toBe(6);
  });

  it("explains missing income in one line between cash runway and spending trend when no income is saved", async () => {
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const emptyIncome = await screen.findByTestId("cash-flow-empty-income");
    const trendCard = await screen.findByTestId("spending-trend-card");
    expect(emptyIncome.textContent).toContain("No monthly income recorded yet.");
    expect(
      runwayCard.compareDocumentPosition(emptyIncome) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      emptyIncome.compareDocumentPosition(trendCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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

  it("shows a brief empty state when no spending or income is stored yet", async () => {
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(await screen.findByTestId("spending-empty-state")).toBeTruthy();
    expect(screen.getByText("No cash flow data yet")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("cash-flow-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("shows a brief error state when all requests fail and retries all", async () => {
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(await screen.findByTestId("spending-error-state")).toBeTruthy();
    expect(screen.getByText("Could not load cash flow")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("cash-flow-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();

    shouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("cash-flow-card")).toBeTruthy();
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const cashFlowCard = await screen.findByTestId("cash-flow-card");
    const spendingError = await screen.findByTestId(
      "monthly-spending-error-state",
    );
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
    expect(runwayCard.textContent).toContain("1 year 8 months");
    expect(cashFlowCard.textContent).toContain("Unemployment benefit");
    expect(cashFlowCard.textContent).toContain("Spending could not be loaded");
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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

    const distinctiveIncome = [
      {
        month: "2026-03",
        currency: "EUR",
        isComplete: true,
        total: "1657.890000",
        sources: [
          {
            source: "Unemployment benefit",
            amount: "1423.450000",
            isOccasional: false,
          },
          { source: "Family", amount: "234.440000", isOccasional: true },
        ],
      },
      {
        month: "2026-02",
        currency: "EUR",
        isComplete: true,
        total: "987.650000",
        sources: [
          {
            source: "Unemployment benefit",
            amount: "987.650000",
            isOccasional: false,
          },
        ],
      },
    ];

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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: distinctiveIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { container } = renderSpendingPage();

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("cash-flow-card")).toBeTruthy();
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
      "1,657",
      "1657",
      "1,658",
      "1658",
      "1,423",
      "1423",
      "234.44",
      "987.65",
      "988",
      "1,322.77",
      "1322",
      "450",
    ]) {
      expect(html).not.toContain(forbidden);
    }
    expect(screen.getAllByText("€••••").length).toBeGreaterThanOrEqual(6);
    expect(
      screen.getByTestId("cash-flow-chart-bars").getAttribute("data-hidden"),
    ).toBe("true");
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: [] });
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { client } = renderSpendingPage();

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("cash-flow-card")).toBeTruthy();
    expect(await screen.findByTestId("monthly-spending-card")).toBeTruthy();

    shouldFail = true;
    const runwayQuery = getActiveQuery(client, "CashRunway");
    const spendingQuery = getActiveQuery(client, "MonthlySpending");
    const incomeQuery = getActiveQuery(client, "MonthlyIncome");
    expect(runwayQuery).toBeDefined();
    expect(spendingQuery).toBeDefined();
    expect(incomeQuery).toBeDefined();
    await expect(runwayQuery!.refetch()).rejects.toThrow("refetch failed");
    await expect(spendingQuery!.refetch()).rejects.toThrow("refetch failed");
    await expect(incomeQuery!.refetch()).rejects.toThrow("refetch failed");

    await waitFor(() => {
      for (const query of [runwayQuery!, spendingQuery!, incomeQuery!]) {
        const result = query.getCurrentResult();
        expect(result.loading).toBe(false);
        expect(result.networkStatus).toBe(NetworkStatus.error);
        expect(result.error).toBeDefined();
      }
    });
    await flushReactUpdates();

    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.getByText("1 year 8 months")).toBeTruthy();
    expect(screen.getByTestId("cash-flow-card")).toBeTruthy();
    expect(screen.getByTestId("monthly-spending-card")).toBeTruthy();
    expect(screen.getAllByText("€1,450.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId("cash-runway-error-state")).toBeNull();
    expect(screen.queryByTestId("monthly-income-error-state")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-error-state")).toBeNull();
    expect(screen.queryByTestId("spending-error-state")).toBeNull();
  });

  it("keeps cash runway and spending working when only monthly income fails and allows retrying income", async () => {
    let incomeShouldFail = true;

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
      if (query.includes("monthlyIncome")) {
        if (incomeShouldFail) {
          return Promise.reject(new Error("income failed"));
        }
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const incomeError = await screen.findByTestId("monthly-income-error-state");
    const spendingCard = await screen.findByTestId("monthly-spending-card");
    expect(screen.queryByTestId("cash-flow-card")).toBeNull();
    expect(incomeError.textContent).toContain("Could not load monthly income");
    expect(runwayCard.textContent).toContain("1 year 8 months");
    expect(spendingCard.textContent).toContain("€1,450.00");
    expect(
      runwayCard.compareDocumentPosition(incomeError) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      incomeError.compareDocumentPosition(spendingCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    incomeShouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    const cashFlowCard = await screen.findByTestId("cash-flow-card");
    expect(cashFlowCard.textContent).toContain("Unemployment benefit");
    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.getByTestId("monthly-spending-card")).toBeTruthy();
  });

  it("renders Income vs spending when only income is stored (no spending yet)", async () => {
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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const cashFlowCard = await screen.findByTestId("cash-flow-card");
    expect(cashFlowCard.textContent).toContain("Unemployment benefit");
    expect(cashFlowCard.textContent).toContain("Spending not loaded");
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
    expect(screen.queryByTestId("spending-empty-state")).toBeNull();
  });

  it("stays non-blank when cash runway and monthly spending resolve before monthly income finishes loading", async () => {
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
      if (query.includes("monthlyIncome")) {
        return new Promise(() => {});
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    expect(
      await screen.findByTestId("monthly-income-loading-state"),
    ).toBeTruthy();
    expect(screen.getByText(/loading monthly income/i)).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    expect(screen.queryByTestId("cash-flow-card")).toBeNull();
    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("keeps showing Income vs spending when its background refetch fails after data is already shown", async () => {
    let incomeShouldFail = false;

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
      if (query.includes("monthlyIncome")) {
        if (incomeShouldFail) {
          return Promise.reject(new Error("income refetch failed"));
        }
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { client } = renderSpendingPage();

    expect(await screen.findByTestId("cash-flow-card")).toBeTruthy();
    expect(screen.getByTestId("cash-flow-card").textContent).toContain(
      "Unemployment benefit",
    );

    incomeShouldFail = true;
    const incomeQuery = getActiveQuery(client, "MonthlyIncome");
    expect(incomeQuery).toBeDefined();
    await expect(incomeQuery!.refetch()).rejects.toThrow(
      "income refetch failed",
    );

    await waitFor(() => {
      const result = incomeQuery!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.error);
      expect(result.error).toBeDefined();
    });
    await flushReactUpdates();

    expect(screen.getByTestId("cash-flow-card")).toBeTruthy();
    expect(screen.getByTestId("cash-flow-card").textContent).toContain(
      "Unemployment benefit",
    );
    expect(screen.queryByTestId("monthly-income-error-state")).toBeNull();
    expect(screen.queryByTestId("spending-error-state")).toBeNull();
  });

  it("shows the same 3-month average spending in cash runway, income vs spending, trend, and donut when 4 complete months exist", async () => {
    const fourMonthsSpending = [
      {
        month: "2026-03",
        currency: "EUR",
        isComplete: true,
        total: "4145.000000",
        categories: [{ category: "Living", amount: "4145.000000", isExceptional: false }],
      },
      {
        month: "2026-02",
        currency: "EUR",
        isComplete: true,
        total: "4145.000000",
        categories: [{ category: "Living", amount: "4145.000000", isExceptional: false }],
      },
      {
        month: "2026-01",
        currency: "EUR",
        isComplete: true,
        total: "4145.000000",
        categories: [{ category: "Living", amount: "4145.000000", isExceptional: false }],
      },
      {
        month: "2025-12",
        currency: "EUR",
        isComplete: true,
        total: "3405.000000",
        categories: [{ category: "Living", amount: "3405.000000", isExceptional: false }],
      },
    ];
    const fourMonthsIncome = [
      {
        month: "2026-03",
        currency: "EUR",
        isComplete: true,
        total: "2000.000000",
        sources: [{ source: "Benefit", amount: "2000.000000", isOccasional: false }],
      },
      {
        month: "2026-02",
        currency: "EUR",
        isComplete: true,
        total: "2000.000000",
        sources: [{ source: "Benefit", amount: "2000.000000", isOccasional: false }],
      },
      {
        month: "2026-01",
        currency: "EUR",
        isComplete: true,
        total: "2000.000000",
        sources: [{ source: "Benefit", amount: "2000.000000", isOccasional: false }],
      },
      {
        month: "2025-12",
        currency: "EUR",
        isComplete: true,
        total: "2000.000000",
        sources: [{ source: "Benefit", amount: "2000.000000", isOccasional: false }],
      },
    ];

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({
          cashRunway: {
            ...sampleRunway,
            monthsUsed: ["2026-01", "2026-02", "2026-03"],
            allSpending: {
              averageMonthlySpending: "4145.000000",
              runwayMonths: 11,
              runwayYears: 0,
              runwayRemainingMonths: 11,
              exactMonths: "11.580000",
            },
            withoutExceptional: null,
          },
        });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: fourMonthsSpending });
      }
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: fourMonthsIncome });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const cashFlowCard = await screen.findByTestId("cash-flow-card");
    const trendCard = await screen.findByTestId("spending-trend-card");
    const donutCenter = await screen.findByTestId("spending-donut-center");

    expect(runwayCard.textContent).toContain("€4,145.00");
    expect(cashFlowCard.textContent).toContain("€4,145.00");
    expect(cashFlowCard.textContent).not.toContain("€3,960");
    expect(trendCard.textContent).toContain("€4,145.00");
    expect(donutCenter.textContent).toContain("€4,145.00");
  });

  it("keeps the income card on screen and preserves the selected month while retrying failed monthly spending", async () => {
    let spendingAttempt = 0;
    let resolveRetrySpending: ((value: Response) => void) | null = null;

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
      if (query.includes("monthlyIncome")) {
        return gqlResponse({ monthlyIncome: sampleMonthlyIncome });
      }
      if (query.includes("monthlySpending")) {
        spendingAttempt += 1;
        if (spendingAttempt === 1) {
          return Promise.reject(new Error("spending failed"));
        }
        return new Promise<Response>((resolve) => {
          resolveRetrySpending = resolve;
        });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderSpendingPage();

    await screen.findByTestId("cash-flow-card");
    await screen.findByTestId("monthly-spending-error-state");

    // Select Feb 2026 before retrying spending
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-02"));
    expect(
      screen.getByTestId("cash-flow-column-2026-02").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toBe(
      "Feb 2026",
    );

    // Retry failed spending: while the retry is in flight, the income card and selection must stay
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByTestId("monthly-spending-loading-state");

    expect(screen.getByTestId("cash-flow-card")).toBeTruthy();
    expect(
      screen.getByTestId("cash-flow-column-2026-02").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toBe(
      "Feb 2026",
    );

    // Once spending resolves, the selected month stays selected and gains spending & difference
    resolveRetrySpending!(
      new Response(
        JSON.stringify({ data: { monthlySpending: sampleMonthlySpending } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await screen.findByTestId("monthly-spending-card");
    expect(screen.getByTestId("cash-flow-card")).toBeTruthy();
    expect(
      screen.getByTestId("cash-flow-column-2026-02").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toBe(
      "Feb 2026",
    );
    expect(screen.getByTestId("cash-flow-detail").textContent).toContain(
      "€1,300.00",
    );
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "From savings",
    );
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "€300.00",
    );
  });
});
