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

import { CashRunwayCard } from "./CashRunwayCard";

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

function mockCashRunway(cashRunway: unknown) {
  vi.mocked(fetch).mockImplementation((_input, init) => {
    const body = init?.body
      ? (JSON.parse(String(init.body)) as { query: string })
      : null;
    const query = body?.query ?? "";

    if (query.includes("cashRunway")) {
      return gqlResponse({ cashRunway });
    }

    return Promise.reject(new Error(`Unhandled GQL query: ${query}`));
  });
}

function renderCard() {
  const client = createTestClient();
  const result = render(
    <ApolloProvider client={client}>
      <UiStateProvider>
        <CashRunwayCard />
      </UiStateProvider>
    </ApolloProvider>,
  );
  return { ...result, client };
}

function getCashRunwayQuery(client: ApolloClient) {
  return [...client.getObservableQueries("active")].find(
    (q) => q.queryName === "CashRunway",
  );
}

async function flushReactUpdates() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("CashRunwayCard", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders nothing when no spending data is stored", async () => {
    mockCashRunway({
      status: "NO_SPENDING_DATA",
      displayCurrency: "EUR",
      cashAmount: "60000.000000",
      monthsUsed: [],
      isStale: false,
      allSpending: null,
      withoutExceptional: null,
    });

    const { client } = renderCard();

    await waitFor(() => {
      const query = getCashRunwayQuery(client);
      expect(query).toBeDefined();
      const result = query!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.ready);
    });
    await flushReactUpdates();

    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
  });

  it("renders nothing when initial load fails and keeps card when refetch fails", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network failure"));

    const { client, unmount } = renderCard();

    await waitFor(() => {
      const query = getCashRunwayQuery(client);
      expect(query).toBeDefined();
      const result = query!.getCurrentResult();
      expect(result.loading).toBe(false);
      expect(result.networkStatus).toBe(NetworkStatus.error);
    });
    await flushReactUpdates();

    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
    unmount();

    let shouldFail = false;
    vi.mocked(fetch).mockImplementation(() => {
      if (shouldFail) {
        return Promise.reject(new Error("refetch failed"));
      }
      return gqlResponse({
        cashRunway: {
          status: "OK",
          displayCurrency: "EUR",
          cashAmount: "30000.000000",
          monthsUsed: ["2026-03"],
          isStale: false,
          allSpending: {
            averageMonthlySpending: "3000.000000",
            runwayMonths: 10,
            runwayYears: 0,
            runwayRemainingMonths: 10,
            exactMonths: "10.000000",
          },
          withoutExceptional: null,
        },
      });
    });

    const second = renderCard();
    expect(await screen.findByText("10 months")).toBeTruthy();

    shouldFail = true;
    const query = getCashRunwayQuery(second.client);
    await expect(query!.refetch()).rejects.toThrow("refetch failed");
    await flushReactUpdates();

    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.getByText("10 months")).toBeTruthy();
  });

  it("shows main figure, smaller secondary figure without exceptional spending, averages, and disclaimer", async () => {
    mockCashRunway({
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
    });

    renderCard();

    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.getByText("Based on 3 complete months")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-stale-months")).toBeNull();

    const main = screen.getByTestId("cash-runway-main");
    expect(main.textContent).toContain("1 year 8 months");
    expect(main.textContent).toContain("€3,000.00");
    expect(main.textContent).toContain("€60,000.00");

    const secondary = screen.getByTestId("cash-runway-without-exceptional");
    expect(secondary.textContent).toContain("2 years");
    expect(secondary.textContent).toContain("€2,500.00");

    // Averages must stay visible on mobile (never hidden via responsive utility)
    expect(main.innerHTML).not.toContain("hidden sm:");
    expect(secondary.innerHTML).not.toContain("hidden sm:");

    expect(
      screen.getByText("Income, investments and future taxes are not counted."),
    ).toBeTruthy();
  });

  it("omits the secondary figure when there is no exceptional spending", async () => {
    mockCashRunway({
      status: "OK",
      displayCurrency: "EUR",
      cashAmount: "90000.000000",
      monthsUsed: ["2026-02", "2026-03"],
      isStale: false,
      allSpending: {
        averageMonthlySpending: "3000.000000",
        runwayMonths: 30,
        runwayYears: 2,
        runwayRemainingMonths: 6,
        exactMonths: "30.000000",
      },
      withoutExceptional: null,
    });

    renderCard();

    expect(await screen.findByText("2 years 6 months")).toBeTruthy();
    expect(screen.getByText("Based on 2 complete months")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-without-exceptional")).toBeNull();
  });

  it("shows which months were used when data are stale and handles 1 usable month", async () => {
    mockCashRunway({
      status: "OK",
      displayCurrency: "EUR",
      cashAmount: "1500.000000",
      monthsUsed: ["2026-01"],
      isStale: true,
      allSpending: {
        averageMonthlySpending: "3000.000000",
        runwayMonths: 0,
        runwayYears: 0,
        runwayRemainingMonths: 0,
        exactMonths: "0.500000",
      },
      withoutExceptional: null,
    });

    renderCard();

    expect(await screen.findByText("Less than 1 month")).toBeTruthy();
    expect(screen.getByText("Based on 1 complete month")).toBeTruthy();
    const stale = screen.getByTestId("cash-runway-stale-months");
    expect(stale.textContent).toContain("2026-01");
  });

  it("shows zero months when cash is zero", async () => {
    mockCashRunway({
      status: "OK",
      displayCurrency: "EUR",
      cashAmount: "0.000000",
      monthsUsed: ["2026-03"],
      isStale: false,
      allSpending: {
        averageMonthlySpending: "2000.000000",
        runwayMonths: 0,
        runwayYears: 0,
        runwayRemainingMonths: 0,
        exactMonths: "0.000000",
      },
      withoutExceptional: null,
    });

    renderCard();

    expect(await screen.findByText("0 months")).toBeTruthy();
  });

  it.each([
    [
      "NO_USABLE_MONTHS",
      /at least one complete past month/i,
    ],
    [
      "NON_POSITIVE_SPENDING",
      /zero or negative/i,
    ],
    [
      "CASH_CONVERSION_UNAVAILABLE",
      /cash balances could not be fully converted to EUR/i,
    ],
    [
      "SPENDING_CONVERSION_UNAVAILABLE",
      /monthly spending could not be fully converted to EUR/i,
    ],
  ])(
    "shows a brief explanation and no misleading number for %s",
    async (status, expectedPattern) => {
      mockCashRunway({
        status,
        displayCurrency: "EUR",
        cashAmount: null,
        monthsUsed: [],
        isStale: false,
        allSpending: null,
        withoutExceptional: null,
      });

      renderCard();

      expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
      expect(screen.getByText(expectedPattern)).toBeTruthy();
      expect(screen.queryByTestId("cash-runway-main")).toBeNull();
      expect(screen.queryByTestId("cash-runway-without-exceptional")).toBeNull();
      expect(screen.queryByTestId("cash-runway-stale-months")).toBeNull();
    },
  );

  it.each([
    [
      "NON_POSITIVE_SPENDING",
      /zero or negative/i,
      ["2025-11", "2025-12"],
    ],
    [
      "CASH_CONVERSION_UNAVAILABLE",
      /cash balances could not be fully converted to EUR/i,
      ["2025-12"],
    ],
    [
      "SPENDING_CONVERSION_UNAVAILABLE",
      /monthly spending could not be fully converted to EUR/i,
      ["2025-10", "2025-11", "2025-12"],
    ],
  ])(
    "shows which months were used when %s has stale months",
    async (status, expectedPattern, monthsUsed) => {
      mockCashRunway({
        status,
        displayCurrency: "EUR",
        cashAmount: null,
        monthsUsed,
        isStale: true,
        allSpending: null,
        withoutExceptional: null,
      });

      renderCard();

      expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
      expect(screen.getByText(expectedPattern)).toBeTruthy();
      expect(screen.queryByTestId("cash-runway-main")).toBeNull();
      const stale = screen.getByTestId("cash-runway-stale-months");
      expect(stale.textContent).toBe(`Months used: ${monthsUsed.join(", ")}`);
    },
  );

  it("does not show stale months when unavailable status has fresh months or no usable months", async () => {
    mockCashRunway({
      status: "CASH_CONVERSION_UNAVAILABLE",
      displayCurrency: "EUR",
      cashAmount: null,
      monthsUsed: ["2026-03"],
      isStale: false,
      allSpending: null,
      withoutExceptional: null,
    });

    const first = renderCard();
    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-stale-months")).toBeNull();
    first.unmount();

    mockCashRunway({
      status: "NO_USABLE_MONTHS",
      displayCurrency: "EUR",
      cashAmount: "10000.000000",
      monthsUsed: [],
      isStale: true,
      allSpending: null,
      withoutExceptional: null,
    });

    renderCard();
    expect(await screen.findByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-stale-months")).toBeNull();
  });

  it("hides monetary amounts when hide values mode is enabled", async () => {
    window.localStorage.setItem("ui.hide_values", "true");

    mockCashRunway({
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
    });

    renderCard();

    expect(await screen.findByText("1 year 8 months")).toBeTruthy();
    expect(screen.getByText("2 years")).toBeTruthy();
    expect(screen.queryByText("€60,000.00")).toBeNull();
    expect(screen.queryByText("€3,000.00")).toBeNull();
    expect(screen.queryByText("€2,500.00")).toBeNull();
    expect(screen.getAllByText("€••••")).toHaveLength(3);
  });
});
