import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { type CashRunwayQuery } from "@/gql/types";
import { UiStateProvider } from "@/lib/ui-state-provider";

import { CashRunwayCard } from "./CashRunwayCard";

type CashRunwayData = CashRunwayQuery["cashRunway"];

function renderCard(runway: CashRunwayData) {
  return render(
    <UiStateProvider>
      <CashRunwayCard runway={runway} />
    </UiStateProvider>,
  );
}

describe("CashRunwayCard", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("renders nothing when no spending data is stored", () => {
    renderCard({
      status: "NO_SPENDING_DATA",
      displayCurrency: "EUR",
      cashAmount: "60000.000000",
      monthsUsed: [],
      isStale: false,
      allSpending: null,
      withoutExceptional: null,
    });

    expect(screen.queryByTestId("cash-runway-card")).toBeNull();
  });

  it("shows main figure, smaller secondary figure without exceptional spending, averages, and disclaimer", () => {
    renderCard({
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

    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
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

  it("omits the secondary figure when there is no exceptional spending", () => {
    renderCard({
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

    expect(screen.getByText("2 years 6 months")).toBeTruthy();
    expect(screen.getByText("Based on 2 complete months")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-without-exceptional")).toBeNull();
  });

  it("shows which months were used when data are stale and handles 1 usable month", () => {
    renderCard({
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

    expect(screen.getByText("Less than 1 month")).toBeTruthy();
    expect(screen.getByText("Based on 1 complete month")).toBeTruthy();
    const stale = screen.getByTestId("cash-runway-stale-months");
    expect(stale.textContent).toContain("Jan 2026");
    expect(stale.textContent).not.toContain("2026-01");
  });

  it("shows zero months when cash is zero", () => {
    renderCard({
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

    expect(screen.getByText("0 months")).toBeTruthy();
  });

  it.each([
    [
      "NO_USABLE_MONTHS" as const,
      /at least one complete past month/i,
    ],
    [
      "NON_POSITIVE_SPENDING" as const,
      /zero or negative/i,
    ],
    [
      "CASH_CONVERSION_UNAVAILABLE" as const,
      /cash balances could not be fully converted to EUR/i,
    ],
    [
      "SPENDING_CONVERSION_UNAVAILABLE" as const,
      /monthly spending could not be fully converted to EUR/i,
    ],
  ])(
    "shows a brief explanation and no misleading number for %s",
    (status, expectedPattern) => {
      renderCard({
        status,
        displayCurrency: "EUR",
        cashAmount: null,
        monthsUsed: [],
        isStale: false,
        allSpending: null,
        withoutExceptional: null,
      });

      expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
      expect(screen.getByText(expectedPattern)).toBeTruthy();
      expect(screen.queryByTestId("cash-runway-main")).toBeNull();
      expect(screen.queryByTestId("cash-runway-without-exceptional")).toBeNull();
      expect(screen.queryByTestId("cash-runway-stale-months")).toBeNull();
    },
  );

  it.each([
    [
      "NON_POSITIVE_SPENDING" as const,
      /zero or negative/i,
      ["2025-11", "2025-12"],
      "Nov 2025, Dec 2025",
    ],
    [
      "CASH_CONVERSION_UNAVAILABLE" as const,
      /cash balances could not be fully converted to EUR/i,
      ["2025-12"],
      "Dec 2025",
    ],
    [
      "SPENDING_CONVERSION_UNAVAILABLE" as const,
      /monthly spending could not be fully converted to EUR/i,
      ["2025-10", "2025-11", "2025-12"],
      "Oct 2025, Nov 2025, Dec 2025",
    ],
  ])(
    "shows which months were used when %s has stale months",
    (status, expectedPattern, monthsUsed, expectedFormatted) => {
      renderCard({
        status,
        displayCurrency: "EUR",
        cashAmount: null,
        monthsUsed,
        isStale: true,
        allSpending: null,
        withoutExceptional: null,
      });

      expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
      expect(screen.getByText(expectedPattern)).toBeTruthy();
      expect(screen.queryByTestId("cash-runway-main")).toBeNull();
      const stale = screen.getByTestId("cash-runway-stale-months");
      expect(stale.textContent).toBe(`Months used: ${expectedFormatted}`);
    },
  );

  it("does not show stale months when unavailable status has fresh months or no usable months", () => {
    const first = renderCard({
      status: "CASH_CONVERSION_UNAVAILABLE",
      displayCurrency: "EUR",
      cashAmount: null,
      monthsUsed: ["2026-03"],
      isStale: false,
      allSpending: null,
      withoutExceptional: null,
    });
    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-stale-months")).toBeNull();
    first.unmount();

    renderCard({
      status: "NO_USABLE_MONTHS",
      displayCurrency: "EUR",
      cashAmount: "10000.000000",
      monthsUsed: [],
      isStale: true,
      allSpending: null,
      withoutExceptional: null,
    });
    expect(screen.getByTestId("cash-runway-card")).toBeTruthy();
    expect(screen.queryByTestId("cash-runway-stale-months")).toBeNull();
  });

  it("hides monetary amounts when hide values mode is enabled", () => {
    window.localStorage.setItem("ui.hide_values", "true");

    renderCard({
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

    expect(screen.getByText("1 year 8 months")).toBeTruthy();
    expect(screen.getByText("2 years")).toBeTruthy();
    expect(screen.queryByText("€60,000.00")).toBeNull();
    expect(screen.queryByText("€3,000.00")).toBeNull();
    expect(screen.queryByText("€2,500.00")).toBeNull();
    expect(screen.getAllByText("€••••")).toHaveLength(3);
  });
});
