import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApolloClient, HttpLink, InMemoryCache } from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";

import {
  getApiBaseUrl,
  getConfigApiUrl,
  getVersionApiUrl,
} from "@/lib/env";
import { UiStateProvider } from "@/lib/ui-state-provider";
import { ResizeObserverMock } from "@/test/browser-mocks";
import App from "./App";

function createTestClient() {
  return new ApolloClient({ link: new HttpLink({ uri: "http://localhost/graphql" }), cache: new InMemoryCache() });
}

function renderApp(initialEntries: string[]) {
  return render(
    <ApolloProvider client={createTestClient()}>
      <UiStateProvider>
        <MemoryRouter initialEntries={initialEntries}>
          <App />
        </MemoryRouter>
      </UiStateProvider>
    </ApolloProvider>,
  );
}

function gqlResponse(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

const emptyPortfolio = {
  displayCurrency: "EUR",
  totalValueStatus: "OK",
  totalValueAmount: "0.00000000",
  accountTotals: [],
  cashByCurrency: [],
  fxLastUpdated: null,
  fxRefreshStatus: "AVAILABLE",
  fxRefreshError: null,
  allocationTotals: [],
  allocationIsPartial: false,
  holdings: [],
  holdingsIsPartial: false,
};

const emptyFxRates = {
  targetCurrency: "EUR",
  rates: [],
  lastUpdated: null,
  refreshStatus: "AVAILABLE",
  refreshError: null,
};

function mockGqlAndHealth(
  healthStatus: number,
  overrides?: (query: string) => Promise<Response> | null,
) {
  vi.mocked(fetch).mockImplementation((input, init) => {
    const url = String(input);

    if (url.endsWith("/health")) {
      return Promise.resolve(new Response(null, { status: healthStatus }));
    }

    if (url === getVersionApiUrl()) {
      return Promise.resolve(
        new Response(JSON.stringify({ version: "test-sha" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (url === getConfigApiUrl()) {
      return Promise.resolve(
        new Response(JSON.stringify({ markdown: "# Example config" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    const body = init?.body
      ? (JSON.parse(String(init.body)) as { query: string })
      : null;
    const query = body?.query ?? "";

    if (overrides) {
      const result = overrides(query);
      if (result !== null) return result;
    }

    if (query.includes("accounts {")) return gqlResponse({ accounts: [] });
    if (query.includes("portfolio {")) return gqlResponse({ portfolio: emptyPortfolio });
    if (query.includes("fxRates {")) return gqlResponse({ fxRates: emptyFxRates });
    if (query.includes("currencies")) return gqlResponse({ currencies: ["EUR", "USD"] });
    if (query.includes("account(")) return gqlResponse({ account: null });
    if (query.includes("accountPositions")) return gqlResponse({ accountPositions: [] });
    if (query.includes("assets {")) return gqlResponse({ assets: [] });
    if (query.includes("todos {")) return gqlResponse({ todos: [] });
    if (query.includes("transactions {")) return gqlResponse({ transactions: [] });
    if (query.includes("cashRunway")) {
      return gqlResponse({
        cashRunway: {
          status: "NO_SPENDING_DATA",
          displayCurrency: "EUR",
          cashAmount: null,
          monthsUsed: [],
          isStale: false,
          allSpending: null,
          withoutExceptional: null,
        },
      });
    }
    if (query.includes("monthlySpending")) {
      return gqlResponse({ monthlySpending: [] });
    }
    if (query.includes("monthlyIncome")) {
      return gqlResponse({ monthlyIncome: [] });
    }

    throw new Error(`Unhandled GQL query: ${query}`);
  });
}

describe("App shell", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    window.HTMLElement.prototype.scrollTo = vi.fn();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("requests health on shell mount and shows connected from the response status", async () => {
    mockGqlAndHealth(200);

    renderApp(["/accounts"]);

    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/health$/));
    expect(await screen.findByTitle("Backend: connected")).toBeTruthy();
    expect(screen.queryByText(getApiBaseUrl())).toBeNull();
  });

  it("shows unavailable when the health request returns a non-success status", async () => {
    mockGqlAndHealth(503);

    renderApp(["/accounts"]);

    expect(await screen.findByTitle("Backend: unavailable")).toBeTruthy();
    expect(screen.getByText(getApiBaseUrl())).toBeTruthy();
  });

  it("shows connected when the health request returns another successful status", async () => {
    mockGqlAndHealth(204);

    renderApp(["/accounts"]);

    expect(await screen.findByTitle("Backend: connected")).toBeTruthy();
  });

  it("renders the shell while page content and health are still loading", () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));

    renderApp(["/accounts"]);

    expect(screen.getByLabelText("Siniscalco")).toBeTruthy();
    expect(screen.queryByText(getApiBaseUrl())).toBeNull();
    expect(screen.getByRole("navigation", { name: "Primary" })).toBeTruthy();
    expect(screen.getByTitle("Backend: checking")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Portfolio" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Accounts" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Transfers" })).toBeNull();
  });

  it("shows the open todo count in the primary navigation", async () => {
    mockGqlAndHealth(200, (query) => {
      if (query.includes("todos {")) {
        return gqlResponse({
          todos: [
            { id: 1, completed: false },
            { id: 2, completed: true },
            { id: 3, completed: false },
          ],
        });
      }
      return null;
    });

    renderApp(["/accounts"]);

    const todosLink = await screen.findByRole("link", { name: /Todos/ });
    expect(within(todosLink).getByText("2")).toBeTruthy();
  });

  it("shows an asset daily gain ticker below the header and keeps percentages visible when values are hidden", async () => {
    mockGqlAndHealth(200, (query) => {
      if (query.includes("assets {")) {
        return gqlResponse({
          assets: [
            {
              id: 1,
              symbol: "AAPL",
              name: "Apple Inc.",
              assetType: "STOCK",
              quoteSymbol: "AAPL",
              isin: "US0378331005",
              quoteSourceSymbol: "AAPL",
              quoteSourceProvider: "yahoo",
              quoteSourceLastSuccessAt: "2026-03-24T14:30:00Z",
              currentPrice: "189.326789",
              currentPriceCurrency: "USD",
              currentPriceAsOf: "2026-03-24T14:30:00Z",
              totalQuantity: "10.5",
              avgCostBasis: null,
              avgCostBasisCurrency: null,
              previousClose: "180.000000",
              previousCloseCurrency: "USD",
              convertedTotalValue: "1250.500000",
              convertedTotalValueCurrency: "EUR",
            },
            {
              id: 2,
              symbol: "BTC",
              name: "Bitcoin",
              assetType: "CRYPTO",
              quoteSymbol: "BTC/USD",
              isin: null,
              quoteSourceSymbol: null,
              quoteSourceProvider: null,
              quoteSourceLastSuccessAt: null,
              currentPrice: "90.000000",
              currentPriceCurrency: "USD",
              currentPriceAsOf: null,
              totalQuantity: null,
              avgCostBasis: null,
              avgCostBasisCurrency: null,
              previousClose: "100.000000",
              previousCloseCurrency: "USD",
              convertedTotalValue: "420.000000",
              convertedTotalValueCurrency: "EUR",
            },
            {
              id: 3,
              symbol: "MSFT",
              name: "Microsoft",
              assetType: "STOCK",
              quoteSymbol: "MSFT",
              isin: "US5949181045",
              quoteSourceSymbol: "MSFT",
              quoteSourceProvider: "yahoo",
              quoteSourceLastSuccessAt: "2026-03-24T14:30:00Z",
              currentPrice: "300.000000",
              currentPriceCurrency: "USD",
              currentPriceAsOf: "2026-03-24T14:30:00Z",
              totalQuantity: "1",
              avgCostBasis: null,
              avgCostBasisCurrency: null,
              previousClose: "300.000000",
              previousCloseCurrency: "USD",
              convertedTotalValue: "300.000000",
              convertedTotalValueCurrency: "EUR",
            },
          ],
        });
      }

      return null;
    });

    renderApp(["/accounts"]);

    expect(await screen.findByTestId("asset-value-ticker")).toBeTruthy();
    expect(screen.getAllByText("AAPL").length).toBeGreaterThan(0);
    expect(screen.getAllByText("+5.18%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("BTC").length).toBeGreaterThan(0);
    expect(screen.getAllByText("-10.00%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("MSFT").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0.00%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("AAPL")[0].className).toContain("text-green");
    expect(screen.getAllByText("+5.18%")[0].className).toContain("text-green");
    expect(screen.getAllByText("BTC")[0].className).toContain("text-red");
    expect(screen.getAllByText("-10.00%")[0].className).toContain("text-red");
    expect(screen.getAllByText("MSFT")[0].className).toContain("text-muted");
    expect(screen.getAllByText("0.00%")[0].className).toContain("text-muted");

    fireEvent.click(
      screen.getByRole("button", { name: "Hide financial values" }),
    );

    // Percentages are not sensitive — they must remain visible even when values are hidden
    await waitFor(() => {
      expect(screen.getAllByText("+5.18%").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("-10.00%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0.00%").length).toBeGreaterThan(0);
  });

  it("keeps the shell rendered while navigating between wrapped routes", async () => {
    mockGqlAndHealth(200, (query) => {
      if (query.includes("accounts {")) {
        return gqlResponse({
          accounts: [
            {
              id: 7,
              name: "IBKR",
              accountType: "BROKER",
              baseCurrency: "EUR",
              summaryStatus: "OK",
              cashTotalAmount: null,
              assetTotalAmount: null,
              totalAmount: "1.00000000",
              totalCurrency: "EUR",
            },
          ],
        });
      }
      if (query.includes("portfolio {")) {
        return gqlResponse({
          portfolio: {
            ...emptyPortfolio,
            totalValueAmount: "1.00000000",
            accountTotals: [
              {
                id: 7,
                name: "IBKR",
                accountType: "BROKER",
                summaryStatus: "OK",
                cashTotalAmount: null,
                assetTotalAmount: null,
                totalAmount: "1.00000000",
                totalCurrency: "EUR",
              },
            ],
            cashByCurrency: [{ currency: "EUR", amount: "1.00000000", convertedAmount: null }],
          },
        });
      }
      if (query.includes("account(")) {
        return gqlResponse({
          account: {
            id: 7,
            name: "IBKR",
            accountType: "BROKER",
            baseCurrency: "EUR",
            summaryStatus: "OK",
            createdAt: "2026-03-22 00:00:00",
            cashTotalAmount: null,
            assetTotalAmount: null,
            totalAmount: null,
            totalCurrency: null,
            balances: [],
          },
        });
      }
      if (query.includes("currencies")) {
        return gqlResponse({ currencies: ["CHF", "EUR", "GBP", "USD"] });
      }
      return null;
    });

    renderApp(["/accounts"]);

    const portfolioLink = screen.getByRole("link", { name: "Portfolio" });
    const accountsLink = screen.getByRole("link", { name: "Accounts" });
    expect(portfolioLink.getAttribute("aria-current")).toBeNull();
    expect(accountsLink.getAttribute("aria-current")).toBe("page");
    expect(accountsLink.className).toContain("border-foreground");

    expect(await screen.findByText("IBKR")).toBeTruthy();
    expect(screen.getByTitle("Backend: connected")).toBeTruthy();

    fireEvent.click(screen.getByRole("link", { name: "Create account" }));

    expect(await screen.findByText("New Account")).toBeTruthy();
    expect(screen.getByLabelText("Siniscalco")).toBeTruthy();
    expect(screen.getByTitle("Backend: connected")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Accounts" })
        .getAttribute("aria-current"),
    ).toBe("page");

    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));

    expect(await screen.findByText("IBKR")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("link", { name: /IBKR/ }),
    );

    expect(await screen.findByText("Account Summary")).toBeTruthy();
    expect(screen.getByLabelText("Siniscalco")).toBeTruthy();
    expect(screen.getByTitle("Backend: connected")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Accounts" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("toggles hidden values, persists the choice, and keeps amount width stable", async () => {
    mockGqlAndHealth(200, (query) => {
      if (query.includes("portfolio {")) {
        return gqlResponse({
          portfolio: {
            displayCurrency: "EUR",
            totalValueStatus: "OK",
            totalValueAmount: "153.70000000",
            accountTotals: [
              {
                id: 1,
                name: "IBKR",
                accountType: "BROKER",
                summaryStatus: "OK",
                cashTotalAmount: null,
                assetTotalAmount: null,
                totalAmount: "103.70000000",
                totalCurrency: "EUR",
              },
            ],
            cashByCurrency: [
              {
                currency: "USD",
                amount: "100.00000000",
                convertedAmount: "92.00000000",
              },
            ],
            fxLastUpdated: null,
            fxRefreshStatus: "AVAILABLE",
            fxRefreshError: null,
            allocationTotals: [{ label: "Cash", amount: "92.00000000" }],
            allocationIsPartial: false,
            holdings: [],
            holdingsIsPartial: false,
          },
        });
      }
      if (query.includes("fxRates {")) {
        return gqlResponse({ fxRates: emptyFxRates });
      }
      return null;
    });

    const view = renderApp(["/portfolio"]);

    const totalAmounts = await screen.findAllByText("€153.70");
    const totalAmount = totalAmounts[0];
    // Visible amounts must not carry a fixed width (ch-based widths are
    // narrower than the rendered text and make values overlap neighbors).
    expect(totalAmount.getAttribute("style")).toBeNull();
    expect(screen.getByText("€103.70")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Hide financial values" }),
    );

    expect(await screen.findAllByText("€••••")).toHaveLength(3);
    expect(screen.queryByText("€153.70")).toBeNull();
    expect(screen.queryByText("€103.70")).toBeNull();
    expect(window.localStorage.getItem("ui.hide_values")).toBe("true");
    const hiddenWidth = screen
      .getAllByText("€••••")[0]
      .getAttribute("style");
    expect(hiddenWidth).toMatch(/^width: \d+ch;$/);
    // MoneyText elements (the totals) keep a fixed width so masked totals
    // stay aligned; plain-text masked labels have no style.
    for (const el of screen.getAllByText("€••••")) {
      expect([hiddenWidth, null]).toContain(el.getAttribute("style"));
    }

    view.unmount();
    renderApp(["/portfolio"]);

    expect(await screen.findAllByText("€••••")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Show financial values" })).toBeTruthy();
    expect(screen.queryByText("€153.70")).toBeNull();
  });

  it("keeps the header on a single row with inline primary navigation when all entries fit", () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));

    renderApp(["/accounts"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const headerRow = nav.parentElement;
    expect(headerRow).toBeTruthy();
    expect(headerRow!.className).not.toContain("flex-col");
    expect(headerRow!.firstElementChild).toBe(nav);
    expect(nav.className).not.toContain("order-2");
    expect(nav.className).not.toContain("overflow-x-auto");
    expect(nav.className).not.toContain("scrollbar-hide");
    expect(within(nav).queryByRole("button")).toBeNull();

    const navLinks = within(nav).getAllByRole("link");
    expect(navLinks).toHaveLength(5);
    expect(navLinks[0].parentElement?.className).not.toContain("flex-wrap");
    expect(navLinks[0].parentElement?.className).toContain("flex-nowrap");

    for (const label of [
      "Portfolio",
      "Cash flow",
      "Activity",
      "Assets",
      "Accounts",
    ]) {
      const link = within(nav).getByRole("link", { name: label });
      expect(link.className).not.toContain("truncate");
      expect(link.className).not.toContain("hidden");
    }
  });

  it("uses a single-row menu button when navigation does not fit, including with todos count and unavailable backend", async () => {
    let availableWidth = 124;
    const requiredWidth = 340;
    const observers: Array<{
      callback: ResizeObserverCallback;
      targets: Set<Element>;
    }> = [];

    class DynamicResizeObserver {
      private record: {
        callback: ResizeObserverCallback;
        targets: Set<Element>;
      };

      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, targets: new Set() };
        observers.push(this.record);
      }

      observe(target: Element) {
        this.record.targets.add(target);
      }

      unobserve(target: Element) {
        this.record.targets.delete(target);
      }

      disconnect() {
        this.record.targets.clear();
      }
    }

    vi.stubGlobal("ResizeObserver", DynamicResizeObserver);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        let width = 0;
        if (this.tagName === "NAV") {
          width = availableWidth;
        } else if (this.dataset.testid === "primary-nav-measure") {
          width = requiredWidth;
        }
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          bottom: 40,
          right: width,
          width,
          height: 40,
          toJSON: () => ({}),
        };
      },
    );

    mockGqlAndHealth(503, (query) => {
      if (query.includes("todos {")) {
        return gqlResponse({
          todos: [
            {
              id: 1,
              title: "Review sample allocation",
              completed: false,
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
            {
              id: 2,
              title: "Check example transfer",
              completed: false,
              createdAt: "2026-01-02T00:00:00Z",
              updatedAt: "2026-01-02T00:00:00Z",
            },
          ],
        });
      }
      return null;
    });

    renderApp(["/accounts/7"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const headerRow = nav.parentElement!;
    expect(headerRow.className).not.toContain("flex-col");
    expect(headerRow.firstElementChild).toBe(nav);

    const menuButton = within(nav).getByRole("button", {
      name: "Navigation menu",
    });
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(within(nav).getByText("Accounts")).toBeTruthy();
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);

    // Right controls keep working alongside the menu button, including badge + unavailable URL
    expect(await screen.findByTitle("Backend: unavailable")).toBeTruthy();
    const apiUrlText = screen.getByText(getApiBaseUrl());
    expect(apiUrlText.className).toContain("truncate");
    const todosLink = await screen.findByRole("link", { name: /Todos/ });
    expect(within(todosLink).getByText("2")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Settings" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Hide financial values" }),
    ).toBeTruthy();

    // Open menu, check current page mark, navigate to Cash flow
    fireEvent.click(menuButton);
    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(nav)
        .getByRole("link", { name: "Accounts" })
        .getAttribute("aria-current"),
    ).toBe("page");

    fireEvent.click(within(nav).getByRole("link", { name: "Cash flow" }));

    expect(await screen.findByTestId("spending-empty-state")).toBeTruthy();
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(within(nav).getByText("Cash flow")).toBeTruthy();
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);

    // Escape closes the menu and restores focus to the button
    fireEvent.click(menuButton);
    const activityLink = within(nav).getByRole("link", { name: "Activity" });
    activityLink.focus();
    fireEvent.keyDown(activityLink, { key: "Escape" });
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menuButton);

    // On non-main pages (Todos, Settings), button alone is shown without a main entry label
    fireEvent.click(todosLink);
    expect(within(nav).getByRole("button", { name: "Navigation menu" })).toBeTruthy();
    for (const label of [
      "Portfolio",
      "Cash flow",
      "Activity",
      "Assets",
      "Accounts",
    ]) {
      expect(within(nav).queryByText(label)).toBeNull();
    }

    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    expect(within(nav).getByRole("button", { name: "Navigation menu" })).toBeTruthy();
    for (const label of [
      "Portfolio",
      "Cash flow",
      "Activity",
      "Assets",
      "Accounts",
    ]) {
      expect(within(nav).queryByText(label)).toBeNull();
    }

    // When space becomes wide enough again, inline entries return without the menu button
    availableWidth = 500;
    act(() => {
      for (const observer of observers) {
        if (observer.targets.size === 0) continue;
        const entries = Array.from(observer.targets).map(
          (target) => ({ target }) as ResizeObserverEntry,
        );
        observer.callback(entries, {} as ResizeObserver);
      }
    });

    expect(within(nav).queryByRole("button")).toBeNull();
    expect(within(nav).getAllByRole("link")).toHaveLength(5);
  });

  it("navigates to Cash flow from the main navigation and keeps /spending opening it", async () => {
    const sampleSpendingOverrides = (query: string) => {
      if (query.includes("cashRunway")) {
        return gqlResponse({
          cashRunway: {
            status: "OK",
            displayCurrency: "EUR",
            cashAmount: "36000.000000",
            monthsUsed: ["2026-02", "2026-03"],
            isStale: false,
            allSpending: {
              averageMonthlySpending: "3000.000000",
              runwayMonths: 12,
              runwayYears: 1,
              runwayRemainingMonths: 0,
              exactMonths: "12.000000",
            },
            withoutExceptional: null,
          },
        });
      }
      if (query.includes("monthlySpending")) {
        return gqlResponse({
          monthlySpending: [
            {
              month: "2026-03",
              currency: "EUR",
              isComplete: true,
              total: "1800.000000",
              categories: [
                {
                  category: "Housing",
                  amount: "1800.000000",
                  isExceptional: false,
                },
              ],
            },
          ],
        });
      }
      if (query.includes("monthlyIncome")) {
        return gqlResponse({
          monthlyIncome: [
            {
              month: "2026-03",
              currency: "EUR",
              isComplete: true,
              total: "1250.000000",
              sources: [
                {
                  source: "Unemployment benefit",
                  amount: "1250.000000",
                  isOccasional: false,
                },
              ],
            },
          ],
        });
      }
      return null;
    };

    mockGqlAndHealth(200, sampleSpendingOverrides);

    const view = renderApp(["/portfolio"]);

    fireEvent.click(screen.getByRole("link", { name: "Cash flow" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Cash flow" }),
    ).toBeTruthy();
    const runwayCard = await screen.findByTestId("cash-runway-card");
    const cashFlowCard = await screen.findByTestId("cash-flow-card");
    const spendingCard = await screen.findByTestId("monthly-spending-card");
    expect(runwayCard.textContent).toContain("1 year");
    expect(cashFlowCard.textContent).toContain("Unemployment benefit");
    expect(spendingCard.textContent).toContain("€1,800.00");
    expect(
      screen
        .getByRole("link", { name: "Cash flow" })
        .getAttribute("aria-current"),
    ).toBe("page");

    // Direct entry on /cash-flow works
    view.unmount();
    const directCashFlow = renderApp(["/cash-flow"]);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Cash flow" }),
    ).toBeTruthy();
    expect(await screen.findByTestId("cash-flow-card")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Cash flow" })
        .getAttribute("aria-current"),
    ).toBe("page");

    // Legacy /spending address still opens Cash flow and supports Hide financial values
    directCashFlow.unmount();
    renderApp(["/spending"]);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Cash flow" }),
    ).toBeTruthy();
    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(await screen.findByTestId("cash-flow-card")).toBeTruthy();
    expect(await screen.findByTestId("monthly-spending-card")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Cash flow" })
        .getAttribute("aria-current"),
    ).toBe("page");

    fireEvent.click(
      screen.getByRole("button", { name: "Hide financial values" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("€36,000.00")).toBeNull();
      expect(screen.queryByText("€1,800.00")).toBeNull();
      expect(screen.queryByText("€1,250.00")).toBeNull();
    });
    expect(screen.getAllByText("€••••").length).toBeGreaterThanOrEqual(4);
  });
});
