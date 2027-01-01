import {
  ApolloClient,
  HttpLink,
  InMemoryCache,
  NetworkStatus,
} from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UiStateProvider } from "@/lib/ui-state-provider";

import { MonthlySpendingCard } from "./MonthlySpendingCard";

function createTestClient() {
  return new ApolloClient({
    link: new HttpLink({ uri: "http://localhost/graphql" }),
    cache: new InMemoryCache(),
  });
}

function gqlResponse(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function mockSpending(months: unknown[]) {
  vi.mocked(fetch).mockImplementation((_input, init) => {
    const body = init?.body
      ? (JSON.parse(String(init.body)) as { query: string })
      : null;
    const query = body?.query ?? "";

    if (query.includes("monthlySpending")) {
      return gqlResponse({ monthlySpending: months });
    }

    return Promise.reject(new Error(`Unhandled GQL query: ${query}`));
  });
}

function renderCard() {
  const client = createTestClient();
  const result = render(
    <ApolloProvider client={client}>
      <UiStateProvider>
        <MonthlySpendingCard />
      </UiStateProvider>
    </ApolloProvider>,
  );
  return { ...result, client };
}

function getMonthlySpendingQuery(client: ApolloClient) {
  return [...client.getObservableQueries("active")].find(
    (q) => q.queryName === "MonthlySpending",
  );
}

async function flushReactUpdates() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("MonthlySpendingCard", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders nothing when no spending data is stored", async () => {
    mockSpending([]);

    const { client } = renderCard();

    await waitFor(() => {
      const query = getMonthlySpendingQuery(client);
      expect(query).toBeDefined();
      const result = query!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.ready);
      expect(result.data).toEqual({ monthlySpending: [] });
    });
    await flushReactUpdates();

    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
    expect(screen.queryByText("Monthly spending")).toBeNull();
  });

  it("renders nothing when loading monthly spending fails", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("network failure"));

    const { client } = renderCard();

    await waitFor(() => {
      const query = getMonthlySpendingQuery(client);
      expect(query).toBeDefined();
      const result = query!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.error);
      expect(result.error).toBeDefined();
    });
    await flushReactUpdates();

    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
  });

  it("keeps showing the card when a refetch fails after data is already shown", async () => {
    let shouldFail = false;
    vi.mocked(fetch).mockImplementation((_input, init) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { query: string })
        : null;
      const query = body?.query ?? "";

      if (query.includes("monthlySpending")) {
        if (shouldFail) {
          return Promise.reject(new Error("refetch network failure"));
        }
        return gqlResponse({
          monthlySpending: [
            {
              month: "2026-05",
              currency: "EUR",
              isComplete: true,
              total: "950.000000",
              categories: [
                { category: "Housing", amount: "650.000000" },
                { category: "Groceries", amount: "300.000000" },
              ],
            },
          ],
        });
      }

      return Promise.reject(new Error(`Unhandled GQL query: ${query}`));
    });

    const { client } = renderCard();

    expect(await screen.findByText("Monthly spending")).toBeTruthy();
    expect(screen.getByText("€950.00")).toBeTruthy();
    expect(screen.getByText("€650.00")).toBeTruthy();

    shouldFail = true;
    const query = getMonthlySpendingQuery(client);
    expect(query).toBeDefined();
    await expect(query!.refetch()).rejects.toThrow("refetch network failure");

    await waitFor(() => {
      const result = query!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.error);
      expect(result.error).toBeDefined();
    });
    await flushReactUpdates();

    expect(screen.getByTestId("monthly-spending-card")).toBeTruthy();
    expect(screen.getByText("Monthly spending")).toBeTruthy();
    expect(screen.getByText("€950.00")).toBeTruthy();
    expect(screen.getByText("€650.00")).toBeTruthy();
  });

  it("shows up to 6 months with readable totals, exact category amounts, and consistent colours", async () => {
    mockSpending([
      {
        month: "2026-06",
        currency: "EUR",
        isComplete: true,
        total: "1300.500000",
        categories: [
          { category: "Housing", amount: "950.000000" },
          { category: "Groceries", amount: "350.500000" },
        ],
      },
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "1200.000000",
        categories: [
          { category: "Housing", amount: "900.000000" },
          { category: "Groceries", amount: "300.000000" },
        ],
      },
      {
        month: "2026-04",
        currency: "EUR",
        isComplete: false,
        total: "500.000000",
        categories: [{ category: "Dining", amount: "500.000000" }],
      },
      {
        month: "2026-03",
        currency: "EUR",
        isComplete: true,
        total: "400.000000",
        categories: [{ category: "Groceries", amount: "400.000000" }],
      },
      {
        month: "2026-02",
        currency: "EUR",
        isComplete: true,
        total: "300.000000",
        categories: [{ category: "Housing", amount: "300.000000" }],
      },
      {
        month: "2026-01",
        currency: "EUR",
        isComplete: true,
        total: "200.000000",
        categories: [{ category: "Dining", amount: "200.000000" }],
      },
      {
        month: "2025-12",
        currency: "EUR",
        isComplete: true,
        total: "100.000000",
        categories: [{ category: "Dining", amount: "100.000000" }],
      },
    ]);

    renderCard();

    expect(await screen.findByText("Monthly spending")).toBeTruthy();
    expect(screen.getByText("Last 6 months")).toBeTruthy();
    expect(screen.getByTestId("spending-month-2026-06")).toBeTruthy();
    expect(screen.getByTestId("spending-month-2026-01")).toBeTruthy();
    expect(screen.queryByTestId("spending-month-2025-12")).toBeNull();

    // Exact amounts directly visible without hover
    expect(screen.getByText("€1,300.50")).toBeTruthy();
    expect(screen.getByText("€950.00")).toBeTruthy();
    expect(screen.getByText("€350.50")).toBeTruthy();

    // Category keeps the same colour in every month
    const housingJun = screen
      .getByTestId("spending-dot-2026-06-Housing")
      .getAttribute("data-color");
    const housingMay = screen
      .getByTestId("spending-dot-2026-05-Housing")
      .getAttribute("data-color");
    const housingFeb = screen
      .getByTestId("spending-dot-2026-02-Housing")
      .getAttribute("data-color");
    expect(housingJun).toBeTruthy();
    expect(housingMay).toBe(housingJun);
    expect(housingFeb).toBe(housingJun);

    const segJun = screen
      .getByTestId("spending-segment-2026-06-Housing")
      .getAttribute("data-color");
    expect(segJun).toBe(housingJun);
  });

  it("marks incomplete months and the current calendar month as partial", async () => {
    mockSpending([
      {
        // Current calendar month (2026-06) even with isComplete=true must be marked partial
        month: "2026-06",
        currency: "EUR",
        isComplete: true,
        total: "400.000000",
        categories: [{ category: "Groceries", amount: "400.000000" }],
      },
      {
        // Past month with isComplete=false must be marked partial
        month: "2026-05",
        currency: "EUR",
        isComplete: false,
        total: "600.000000",
        categories: [{ category: "Groceries", amount: "600.000000" }],
      },
      {
        // Past month with isComplete=true must NOT be marked partial
        month: "2026-04",
        currency: "EUR",
        isComplete: true,
        total: "700.000000",
        categories: [{ category: "Groceries", amount: "700.000000" }],
      },
    ]);

    renderCard();

    expect(await screen.findByTestId("spending-partial-2026-06")).toBeTruthy();
    expect(screen.getByTestId("spending-partial-2026-05")).toBeTruthy();
    expect(screen.queryByTestId("spending-partial-2026-04")).toBeNull();
  });

  it("handles negative category amounts and all-negative months without breaking bar drawing", async () => {
    mockSpending([
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "250.000000",
        categories: [
          { category: "Groceries", amount: "400.000000" },
          { category: "Travel", amount: "-150.000000" },
        ],
      },
      {
        month: "2026-04",
        currency: "EUR",
        isComplete: true,
        total: "-80.000000",
        categories: [{ category: "Travel", amount: "-80.000000" }],
      },
    ]);

    renderCard();

    expect(await screen.findByText("€250.00")).toBeTruthy();
    expect(screen.getByText("€400.00")).toBeTruthy();
    expect(screen.getByText("-€150.00")).toBeTruthy();
    expect(screen.getAllByText("-€80.00")).toHaveLength(2);

    // Positive segment is drawn; negative category has no broken bar segment
    const groceriesSeg = screen.getByTestId(
      "spending-segment-2026-05-Groceries",
    );
    expect(groceriesSeg.style.width).toBe("100%");
    expect(
      screen.queryByTestId("spending-segment-2026-05-Travel"),
    ).toBeNull();

    // All-negative month renders clean empty track (no bar element with NaN width)
    expect(screen.getByTestId("spending-bar-track-2026-04")).toBeTruthy();
    expect(screen.queryByTestId("spending-bar-2026-04")).toBeNull();
  });

  it("shows months in different currencies in their own currency without summing them", async () => {
    mockSpending([
      {
        month: "2026-05",
        currency: "CHF",
        isComplete: true,
        total: "800.000000",
        categories: [{ category: "Housing", amount: "800.000000" }],
      },
      {
        month: "2026-04",
        currency: "EUR",
        isComplete: true,
        total: "1000.000000",
        categories: [{ category: "Housing", amount: "1000.000000" }],
      },
    ]);

    renderCard();

    expect(await screen.findByText("Monthly spending")).toBeTruthy();
    expect(screen.getAllByText("800.00 CHF")).toHaveLength(2);
    expect(screen.getAllByText("€1,000.00")).toHaveLength(2);
    expect(screen.getByText(/bars scaled per currency/i)).toBeTruthy();

    // Each currency's largest month fills 100% of its own currency scale (not cross-currency)
    expect(screen.getByTestId("spending-bar-2026-05").style.width).toBe("100%");
    expect(screen.getByTestId("spending-bar-2026-04").style.width).toBe("100%");
    // No cross-currency summed value like 1,800.00 appears anywhere
    expect(screen.queryByText(/1,800/)).toBeNull();
  });

  it("hides all amounts when hide values mode is enabled", async () => {
    window.localStorage.setItem("ui.hide_values", "true");

    mockSpending([
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "950.000000",
        categories: [
          { category: "Housing", amount: "1000.000000" },
          { category: "Refunds", amount: "-50.000000" },
        ],
      },
    ]);

    renderCard();

    expect(await screen.findByText("Monthly spending")).toBeTruthy();
    expect(screen.queryByText("€950.00")).toBeNull();
    expect(screen.queryByText("€1,000.00")).toBeNull();
    expect(screen.queryByText("-€50.00")).toBeNull();
    expect(screen.getAllByText("€••••").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("-€••••")).toBeTruthy();
    expect(screen.getByTestId("spending-bar-track-2026-05").className).toContain(
      "blur-sm",
    );
  });

  it("assigns the same colour and one legend entry to categories differing only by case while keeping each month's spelling", async () => {
    mockSpending([
      {
        month: "2026-06",
        currency: "EUR",
        isComplete: true,
        total: "1300.000000",
        categories: [
          { category: "Housing", amount: "900.000000" },
          { category: "Food", amount: "400.000000" },
        ],
      },
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "1200.000000",
        categories: [
          { category: "HOUSING", amount: "850.000000" },
          { category: "food", amount: "350.000000" },
        ],
      },
    ]);

    renderCard();

    expect(await screen.findByText("Monthly spending")).toBeTruthy();

    const foodJunColor = screen
      .getByTestId("spending-dot-2026-06-Food")
      .getAttribute("data-color");
    const foodMayColor = screen
      .getByTestId("spending-dot-2026-05-food")
      .getAttribute("data-color");
    const foodJunSegColor = screen
      .getByTestId("spending-segment-2026-06-Food")
      .getAttribute("data-color");
    const foodMaySegColor = screen
      .getByTestId("spending-segment-2026-05-food")
      .getAttribute("data-color");

    expect(foodJunColor).toBeTruthy();
    expect(foodMayColor).toBe(foodJunColor);
    expect(foodJunSegColor).toBe(foodJunColor);
    expect(foodMaySegColor).toBe(foodJunColor);

    const housingJunColor = screen
      .getByTestId("spending-dot-2026-06-Housing")
      .getAttribute("data-color");
    const housingMayColor = screen
      .getByTestId("spending-dot-2026-05-HOUSING")
      .getAttribute("data-color");
    expect(housingJunColor).toBeTruthy();
    expect(housingMayColor).toBe(housingJunColor);
    expect(housingJunColor).not.toBe(foodJunColor);

    // Legend must deduplicate case variants (only 2 entries total)
    const legend = screen.getByTestId("spending-category-legend");
    expect(legend.children).toHaveLength(2);

    // Each month keeps its own spelling in its rows
    expect(
      screen.getByTestId("spending-row-2026-06-Food").textContent,
    ).toContain("Food");
    expect(
      screen.getByTestId("spending-row-2026-05-food").textContent,
    ).toContain("food");
    expect(
      screen.getByTestId("spending-row-2026-06-Housing").textContent,
    ).toContain("Housing");
    expect(
      screen.getByTestId("spending-row-2026-05-HOUSING").textContent,
    ).toContain("HOUSING");
  });

  it("wraps long and unbroken category names without truncation or horizontal overflow", async () => {
    const longWithSpaces =
      "Household utilities, repairs and recurring home maintenance";
    const longWithoutSpaces =
      "SuperLongUnbrokenMacroCategoryNameWithoutAnySpacesAtAllForMobileTesting";

    mockSpending([
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "650.000000",
        categories: [
          { category: longWithSpaces, amount: "400.000000" },
          { category: longWithoutSpaces, amount: "250.000000" },
        ],
      },
    ]);

    renderCard();

    expect(await screen.findByText("Monthly spending")).toBeTruthy();

    const legend = screen.getByTestId("spending-category-legend");
    for (const name of [longWithSpaces, longWithoutSpaces]) {
      const legendLabel = Array.from(legend.querySelectorAll("span")).find(
        (el) => el.textContent === name,
      );
      expect(legendLabel).toBeTruthy();
      expect(legendLabel!.className).not.toContain("truncate");
      expect(legendLabel!.className).not.toContain("whitespace-nowrap");
      expect(legendLabel!.className).toContain("min-w-0");
      expect(legendLabel!.className).toContain("wrap-anywhere");
      expect(legendLabel!.parentElement?.className).toContain("min-w-0");
      expect(legendLabel!.parentElement?.className).toContain("max-w-full");

      const row = screen.getByTestId(`spending-row-2026-05-${name}`);
      const rowLabel = Array.from(row.querySelectorAll("span")).find(
        (el) => el.textContent === name,
      );
      expect(rowLabel).toBeTruthy();
      expect(rowLabel!.className).not.toContain("truncate");
      expect(rowLabel!.className).not.toContain("whitespace-nowrap");
      expect(rowLabel!.className).toContain("min-w-0");
      expect(rowLabel!.className).toContain("wrap-anywhere");
      expect(row.className).toContain("min-w-0");
      expect(rowLabel!.parentElement?.className).toContain("min-w-0");
    }
  });
});
