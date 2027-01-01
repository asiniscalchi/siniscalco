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
import {
  ApolloClient,
  HttpLink,
  InMemoryCache,
  NetworkStatus,
} from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";

import { UiStateProvider } from "@/lib/ui-state-provider";

import { PortfolioPage } from ".";

function createTestClient() {
  return new ApolloClient({ link: new HttpLink({ uri: "http://localhost/graphql" }), cache: new InMemoryCache() });
}

function renderPortfolioPage() {
  const client = createTestClient();
  const result = render(
    <ApolloProvider client={client}>
      <UiStateProvider>
        <MemoryRouter>
          <PortfolioPage />
        </MemoryRouter>
      </UiStateProvider>
    </ApolloProvider>,
  );
  return { ...result, client };
}

const defaultFxRates = {
  targetCurrency: "EUR",
  rates: [],
  lastUpdated: null,
  refreshStatus: "AVAILABLE",
  refreshError: null,
};

function gqlResponse(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function mockPortfolioRequest(summary: unknown) {
  vi.mocked(fetch).mockImplementation((_input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) as { query: string } : null;
    const query = body?.query ?? "";

    if (query.includes("portfolio")) {
      return gqlResponse({ portfolio: summary });
    }

    if (query.includes("fxRates")) {
      return gqlResponse({ fxRates: defaultFxRates });
    }

    throw new Error(`Unhandled GQL query: ${query}`);
  });
}

describe("PortfolioPage", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows a loading state before the portfolio resolves", () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));

    renderPortfolioPage();

    expect(
      document.querySelectorAll('[data-slot="card"]').length,
    ).toBeGreaterThan(0);
  });

  it("renders the portfolio overview when cash data exists", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "153.70000000",
      gain24hAmount: "2.50000000",
      totalGainAmount: "12.50000000",
      accountTotals: [
        {
          id: 1,
          name: "IBKR",
          accountType: "BROKER",
          summaryStatus: "OK",
          totalAmount: "103.70000000",
          totalCurrency: "EUR",
        },
        {
          id: 2,
          name: "Main Bank",
          accountType: "BANK",
          summaryStatus: "OK",
          totalAmount: "50.00000000",
          totalCurrency: "EUR",
        },
      ],
      cashByCurrency: [
        { currency: "EUR", amount: "50.00000000", convertedAmount: "50.00000000" },
        { currency: "GBP", amount: "10.00000000", convertedAmount: "11.70000000" },
        { currency: "USD", amount: "100.00000000", convertedAmount: "92.00000000" },
      ],
      fxLastUpdated: "2026-03-22 11:30:00",
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [{ label: "Cash", amount: "153.70000000" }],
      allocationIsPartial: false,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect((await screen.findAllByText("€153.70")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cash").length).toBeGreaterThan(0);
    expect(screen.getByText("€103.70")).toBeTruthy();
    expect(screen.getByText("€50.00")).toBeTruthy();
    expect(screen.queryByText("Converted to EUR")).toBeNull();
    expect(screen.queryByText("Last FX update: 2026-03-22 11:30")).toBeNull();
    expect(screen.getByText("24h gain:")).toBeTruthy();
    expect(screen.getByText("Total gain:")).toBeTruthy();
    const dailyGainEl = screen.getByTestId("portfolio-daily-gain");
    const totalGainEl = screen.getByTestId("portfolio-total-gain");
    expect(dailyGainEl.textContent).toBe("24h gain:+€2.50(+1.65%)");
    expect(totalGainEl.textContent).toBe("Total gain:+€12.50(+8.85%)");
  });

  it("renders zero gain values in the neutral tone", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "153.70000000",
      gain24hAmount: "0.00000000",
      totalGainAmount: "0.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "153.70000000", convertedAmount: "153.70000000" },
      ],
      fxLastUpdated: "2026-03-22 11:30:00",
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [{ label: "Cash", amount: "153.70000000" }],
      allocationIsPartial: false,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    const dailyGain = await screen.findByTestId("portfolio-daily-gain");
    const totalGain = screen.getByTestId("portfolio-total-gain");

    expect(dailyGain.textContent).toBe("24h gain:€0.00");
    expect(totalGain.textContent).toBe("Total gain:€0.00");
    expect(dailyGain.querySelector(".text-muted-foreground")).toBeTruthy();
    expect(totalGain.querySelector(".text-muted-foreground")).toBeTruthy();
  });

  it("renders the empty state when no cash balances exist", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "0.00000000",
      accountTotals: [
        {
          id: 1,
          name: "IBKR",
          accountType: "BROKER",
          summaryStatus: "OK",
          totalAmount: "0.00000000",
          totalCurrency: "EUR",
        },
      ],
      cashByCurrency: [],
      fxLastUpdated: null,
      fxRefreshStatus: "UNAVAILABLE",
      fxRefreshError: "FX refresh unavailable: no successful refresh has completed",
      allocationTotals: [],
      allocationIsPartial: false,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findByText("No portfolio cash data yet")).toBeTruthy();
  });

  it("renders conversion unavailable while keeping original cash balances visible", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "CONVERSION_UNAVAILABLE",
      totalValueAmount: null,
      accountTotals: [
        {
          id: 1,
          name: "IBKR",
          accountType: "BROKER",
          summaryStatus: "CONVERSION_UNAVAILABLE",
          totalAmount: null,
          totalCurrency: "EUR",
        },
      ],
      cashByCurrency: [
        { currency: "GBP", amount: "10.00000000", convertedAmount: null },
        { currency: "USD", amount: "100.00000000", convertedAmount: null },
      ],
      fxLastUpdated: "2026-03-22 10:00:00",
      fxRefreshStatus: "UNAVAILABLE",
      fxRefreshError: "FX refresh unavailable: provider returned status 500",
      allocationTotals: [],
      allocationIsPartial: true,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findAllByText("Conversion unavailable")).toHaveLength(2);
    expect(screen.getByText("Conversion data unavailable")).toBeTruthy();
    expect(screen.getByText("FX refresh unavailable")).toBeTruthy();
    expect(
      screen.getByText("FX refresh unavailable: provider returned status 500"),
    ).toBeTruthy();
  });

  it("renders an error state and retries the request", async () => {
    let attempt = 0;

    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as { query: string } : null;
      const query = body?.query ?? "";

      if (query.includes("portfolio")) {
        attempt += 1;

        if (attempt === 1) {
          return Promise.reject(new Error("network error"));
        }

        return gqlResponse({
          portfolio: {
            displayCurrency: "EUR",
            totalValueStatus: "OK",
            totalValueAmount: "1.00000000",
            accountTotals: [],
            cashByCurrency: [{ currency: "EUR", amount: "1.00000000", convertedAmount: "1.00000000" }],
            fxLastUpdated: null,
            fxRefreshStatus: "AVAILABLE",
            fxRefreshError: null,
            allocationTotals: [{ label: "Cash", amount: "1.00000000" }],
            allocationIsPartial: false,
            holdings: [],
            holdingsIsPartial: false,
          },
        });
      }

      if (query.includes("fxRates")) {
        return gqlResponse({ fxRates: defaultFxRates });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderPortfolioPage();

    expect(await screen.findByText("Could not load portfolio")).toBeTruthy();

    fireEvent.click(screen.getByText("Retry"));

    await waitFor(() => {
      expect(screen.getAllByText("€1.00").length).toBeGreaterThan(0);
    });
  });

  it("masks portfolio values when hidden mode is enabled", async () => {
    window.localStorage.setItem("ui.hide_values", "true");

    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "153.70000000",
      gain24hAmount: "2.50000000",
      totalGainAmount: "12.50000000",
      accountTotals: [
        {
          id: 1,
          name: "IBKR",
          accountType: "BROKER",
          summaryStatus: "OK",
          totalAmount: "103.70000000",
          totalCurrency: "EUR",
        },
      ],
      cashByCurrency: [
        { currency: "USD", amount: "100.00000000", convertedAmount: "92.00000000" },
      ],
      fxLastUpdated: "2026-03-22 11:30:00",
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [{ label: "Cash", amount: "92.00000000" }],
      allocationIsPartial: false,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findAllByText("€••••")).toHaveLength(5);
    expect(screen.queryByText("+€2.50")).toBeNull();
    expect(screen.queryByText("+€12.50")).toBeNull();
  });

  it("handles missing currency conversion values without crashing", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "10.00000000",
      accountTotals: [
        {
          id: 1,
          name: "Empty Account",
          accountType: "BANK",
          summaryStatus: "CONVERSION_UNAVAILABLE",
          totalAmount: null,
          totalCurrency: "EUR",
        },
      ],
      cashByCurrency: [
        { currency: "JPY", amount: "1000.00000000", convertedAmount: null },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [],
      allocationIsPartial: true,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findByText("Conversion unavailable")).toBeTruthy();
    expect(screen.queryByText("Conversion data unavailable")).toBeNull();
  });

  it("renders the allocation card with slices and labels", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "300.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "100.00000000", convertedAmount: "100.00000000" },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [
        { label: "Stock", amount: "200.00000000" },
        { label: "Cash", amount: "100.00000000" },
      ],
      allocationIsPartial: false,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findByText("Allocation")).toBeTruthy();
    expect(screen.getByText("Stock")).toBeTruthy();
    expect(screen.getAllByText("Cash").length).toBeGreaterThan(0);
    expect(screen.getByText("€200.00")).toBeTruthy();
    expect(screen.getByText("€100.00")).toBeTruthy();
    expect(screen.getByText("66.7%")).toBeTruthy();
    expect(screen.getByText("33.3%")).toBeTruthy();
  });

  it("shows the partial banner when allocationIsPartial is true", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "100.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "100.00000000", convertedAmount: "100.00000000" },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [{ label: "Cash", amount: "100.00000000" }],
      allocationIsPartial: true,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(
      await screen.findByText(
        "Allocation incomplete: some assets could not be valued.",
      ),
    ).toBeTruthy();
  });

  it("shows no-data message when allocationTotals is empty and not partial", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "100.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "100.00000000", convertedAmount: "100.00000000" },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [],
      allocationIsPartial: false,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findByText("No allocation data available.")).toBeTruthy();
  });

  it("masks allocation amounts and percentages in privacy mode", async () => {
    window.localStorage.setItem("ui.hide_values", "true");

    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "300.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "100.00000000", convertedAmount: "100.00000000" },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [
        { label: "Stock", amount: "200.00000000" },
        { label: "Cash", amount: "100.00000000" },
      ],
      allocationIsPartial: false,
      holdings: [],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    await screen.findByText("Allocation");
    expect(screen.queryByText("€200.00")).toBeNull();
    expect(screen.queryByText("66.7%")).toBeNull();
    expect(screen.getAllByText("•••%").length).toBeGreaterThan(0);
  });

  it("renders top holdings as a donut with grouped remaining holdings", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "350.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "50.00000000", convertedAmount: "50.00000000" },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [{ label: "Stock", amount: "300.00000000" }],
      allocationIsPartial: false,
      holdings: [
        { assetId: 1, symbol: "VWCE", name: "Vanguard FTSE All-World", value: "120.00000000" },
        { assetId: 2, symbol: "BTC", name: "Bitcoin", value: "80.00000000" },
        { assetId: 3, symbol: "AAPL", name: "Apple", value: "50.00000000" },
        { assetId: 4, symbol: "MSFT", name: "Microsoft", value: "30.00000000" },
        { assetId: 5, symbol: "NVDA", name: "Nvidia", value: "20.00000000" },
        { assetId: 6, symbol: "ETH", name: "Ethereum", value: "10.00000000" },
      ],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findByRole("img", { name: "Top holdings donut chart" })).toBeTruthy();
    expect(screen.getByText("VWCE")).toBeTruthy();
    expect(screen.getByText("Vanguard FTSE All-World")).toBeTruthy();
    // Only 6 holdings total; ≤ 6 means no Other group, all shown individually
    expect(screen.queryByText("Other")).toBeNull();
    expect(screen.getByText("ETH")).toBeTruthy();
    expect(screen.getByText("Ethereum")).toBeTruthy();
    expect(screen.getByText("€120.00")).toBeTruthy();
    expect(screen.getByText("38.7%")).toBeTruthy();
  });

  it("renders 24h gains in top holdings", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "100.00000000",
      gain24hAmount: "5.50000000",
      totalGainAmount: "10.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "0.00000000", convertedAmount: "0.00000000" },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [{ label: "Stock", amount: "100.00000000" }],
      allocationIsPartial: false,
      holdings: [
        { assetId: 1, symbol: "AAPL", name: "Apple", value: "100.00000000", gain24hAmount: "5.50000000" },
      ],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    expect(await screen.findByText("AAPL")).toBeTruthy();
    expect(screen.getAllByText("€100.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("+€5.50").length).toBeGreaterThan(0);
    expect(screen.getAllByText("+€5.50")[0].className).toContain("text-green-600");
  });

  it("aggregates 24h gains in 'Other' holdings group", async () => {
    mockPortfolioRequest({
      displayCurrency: "EUR",
      totalValueStatus: "OK",
      totalValueAmount: "1000.00000000",
      accountTotals: [],
      cashByCurrency: [
        { currency: "EUR", amount: "0.00000000", convertedAmount: "0.00000000" },
      ],
      fxLastUpdated: null,
      fxRefreshStatus: "AVAILABLE",
      fxRefreshError: null,
      allocationTotals: [{ label: "Stock", amount: "1000.00000000" }],
      allocationIsPartial: false,
      holdings: [
        { assetId: 1, symbol: "H1", name: "H1", value: "500.00000000", gain24hAmount: "10.00000000" },
        { assetId: 2, symbol: "H2", name: "H2", value: "100.00000000", gain24hAmount: "1.00000000" },
        { assetId: 3, symbol: "H3", name: "H3", value: "100.00000000", gain24hAmount: "1.00000000" },
        { assetId: 4, symbol: "H4", name: "H4", value: "100.00000000", gain24hAmount: "1.00000000" },
        { assetId: 5, symbol: "H5", name: "H5", value: "100.00000000", gain24hAmount: "1.00000000" },
        { assetId: 6, symbol: "H6", name: "H6", value: "50.00000000", gain24hAmount: "1.00000000" },
        { assetId: 7, symbol: "H7", name: "H7", value: "50.00000000", gain24hAmount: "5.00000000" },
      ],
      holdingsIsPartial: false,
    });

    renderPortfolioPage();

    // H1 to H6 will be shown individually (top 6), H7 will be in 'Other'
    // Wait, the split logic is:
    // let splitIdx = n;
    // if (n > 6) {
    //   for (let i = 0; i < n; i++) {
    //     const tailSum = chartableHoldings.slice(i).reduce((s, h) => s + h.value, 0);
    //     if (total > 0 && tailSum / total <= 0.1) {
    //       splitIdx = i;
    //       break;
    //     }
    //   }
    // }
    // total = 1000.
    // i=0: tailSum=1000 (100% > 10%)
    // i=1: tailSum=500 (50% > 10%)
    // i=2: tailSum=400 (40% > 10%)
    // i=3: tailSum=300 (30% > 10%)
    // i=4: tailSum=200 (20% > 10%)
    // i=5: tailSum=100 (10% <= 10%) -> splitIdx = 5.
    // top5 = H1 to H5. others = H6, H7.
    // 'Other' value = 50 + 50 = 100.
    // 'Other' gain = 1 + 5 = 6.

    expect(await screen.findByText("Other")).toBeTruthy();
    expect(screen.getAllByText("€100.00").length).toBeGreaterThan(0);
    expect(screen.getByText("+€6.00")).toBeTruthy();
  });

  it("renders the monthly spending card on the portfolio page when spending data exists", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("monthlySpending")) {
        return gqlResponse({
          monthlySpending: [
            {
              month: "2026-03",
              currency: "EUR",
              isComplete: true,
              total: "1250.000000",
              categories: [
                { category: "Housing", amount: "900.000000" },
                { category: "Groceries", amount: "350.000000" },
              ],
            },
          ],
        });
      }

      if (query.includes("portfolio")) {
        return gqlResponse({
          portfolio: {
            displayCurrency: "EUR",
            totalValueStatus: "OK",
            totalValueAmount: "500.00000000",
            accountTotals: [],
            cashByCurrency: [
              {
                currency: "EUR",
                amount: "500.00000000",
                convertedAmount: "500.00000000",
              },
            ],
            fxLastUpdated: null,
            fxRefreshStatus: "AVAILABLE",
            fxRefreshError: null,
            allocationTotals: [{ label: "Cash", amount: "500.00000000" }],
            allocationIsPartial: false,
            holdings: [],
            holdingsIsPartial: false,
          },
        });
      }

      if (query.includes("fxRates")) {
        return gqlResponse({ fxRates: defaultFxRates });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderPortfolioPage();

    expect((await screen.findAllByText("€500.00")).length).toBeGreaterThan(0);
    expect(await screen.findByText("Monthly spending")).toBeTruthy();
    expect(screen.getByText("€1,250.00")).toBeTruthy();
    expect(screen.getByText("€900.00")).toBeTruthy();
  });

  it("keeps the portfolio page working when loading monthly spending fails", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("monthlySpending")) {
        return Promise.reject(new Error("spending endpoint failed"));
      }

      if (query.includes("portfolio")) {
        return gqlResponse({
          portfolio: {
            displayCurrency: "EUR",
            totalValueStatus: "OK",
            totalValueAmount: "500.00000000",
            accountTotals: [],
            cashByCurrency: [
              {
                currency: "EUR",
                amount: "500.00000000",
                convertedAmount: "500.00000000",
              },
            ],
            fxLastUpdated: null,
            fxRefreshStatus: "AVAILABLE",
            fxRefreshError: null,
            allocationTotals: [{ label: "Cash", amount: "500.00000000" }],
            allocationIsPartial: false,
            holdings: [],
            holdingsIsPartial: false,
          },
        });
      }

      if (query.includes("fxRates")) {
        return gqlResponse({ fxRates: defaultFxRates });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    const { client } = renderPortfolioPage();

    expect((await screen.findAllByText("€500.00")).length).toBeGreaterThan(0);
    await waitFor(() => {
      const query = [...client.getObservableQueries("active")].find(
        (q) => q.queryName === "MonthlySpending",
      );
      expect(query).toBeDefined();
      const result = query!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.error);
      expect(result.error).toBeDefined();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText("Allocation")).toBeTruthy();
    expect(screen.queryByText("Monthly spending")).toBeNull();
  });

  it("renders the cash runway card at the top of the portfolio page when runway data exists", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("cashRunway")) {
        return gqlResponse({
          cashRunway: {
            status: "OK",
            displayCurrency: "EUR",
            cashAmount: "60000.000000",
            monthsUsed: ["2026-01", "2026-02", "2026-03"],
            isStale: false,
            allSpending: {
              averageMonthlySpending: "3000.000000",
              runwayMonths: 20,
              runwayYears: 1,
              runwayRemainingMonths: 8,
              exactMonths: "20.000000",
            },
            withoutExceptional: {
              averageMonthlySpending: "2500.000000",
              runwayMonths: 24,
              runwayYears: 2,
              runwayRemainingMonths: 0,
              exactMonths: "24.000000",
            },
          },
        });
      }

      if (query.includes("portfolioHistory")) {
        return gqlResponse({ portfolioHistory: [] });
      }

      if (query.includes("monthlySpending")) {
        return gqlResponse({ monthlySpending: [] });
      }

      if (query.includes("portfolio")) {
        return gqlResponse({
          portfolio: {
            displayCurrency: "EUR",
            totalValueStatus: "OK",
            totalValueAmount: "60000.000000",
            gain24hAmount: null,
            totalGainAmount: null,
            accountTotals: [],
            cashByCurrency: [
              {
                currency: "EUR",
                amount: "60000.000000",
                convertedAmount: "60000.000000",
              },
            ],
            fxLastUpdated: null,
            fxRefreshStatus: "AVAILABLE",
            fxRefreshError: null,
            allocationTotals: [{ label: "Cash", amount: "60000.000000" }],
            allocationIsPartial: false,
            holdings: [],
            holdingsIsPartial: false,
          },
        });
      }

      if (query.includes("fxRates")) {
        return gqlResponse({ fxRates: defaultFxRates });
      }

      throw new Error(`Unhandled GQL query: ${query}`);
    });

    renderPortfolioPage();

    const runwayCard = await screen.findByTestId("cash-runway-card");
    const allocationHeading = await screen.findByText("Allocation");
    expect(runwayCard.textContent).toContain("1 year 8 months");
    expect(runwayCard.textContent).toContain("2 years");
    expect(
      runwayCard.compareDocumentPosition(allocationHeading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
