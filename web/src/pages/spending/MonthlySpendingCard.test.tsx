import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type MonthlySpendingQuery } from "@/gql/types";
import { UiStateProvider } from "@/lib/ui-state-provider";

import { MonthlySpendingCard } from "./MonthlySpendingCard";

type MonthlySpendingData = MonthlySpendingQuery["monthlySpending"];

function renderCard(months: MonthlySpendingData) {
  return render(
    <UiStateProvider>
      <MonthlySpendingCard months={months} />
    </UiStateProvider>,
  );
}

describe("MonthlySpendingCard", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    window.localStorage.clear();
  });

  it("renders nothing when no spending data is stored", () => {
    renderCard([]);

    expect(screen.queryByTestId("monthly-spending-card")).toBeNull();
    expect(screen.queryByText("Monthly spending")).toBeNull();
  });

  it("shows up to 6 months with readable totals, exact category amounts, and consistent colours", () => {
    renderCard([
      {
        month: "2026-06",
        currency: "EUR",
        isComplete: true,
        total: "1300.500000",
        categories: [
          { category: "Housing", amount: "950.000000", isExceptional: false },
          { category: "Groceries", amount: "350.500000", isExceptional: false },
        ],
      },
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "1200.000000",
        categories: [
          { category: "Housing", amount: "900.000000", isExceptional: false },
          { category: "Groceries", amount: "300.000000", isExceptional: false },
        ],
      },
      {
        month: "2026-04",
        currency: "EUR",
        isComplete: false,
        total: "500.000000",
        categories: [
          { category: "Dining", amount: "500.000000", isExceptional: false },
        ],
      },
      {
        month: "2026-03",
        currency: "EUR",
        isComplete: true,
        total: "400.000000",
        categories: [
          { category: "Groceries", amount: "400.000000", isExceptional: false },
        ],
      },
      {
        month: "2026-02",
        currency: "EUR",
        isComplete: true,
        total: "300.000000",
        categories: [
          { category: "Housing", amount: "300.000000", isExceptional: false },
        ],
      },
      {
        month: "2026-01",
        currency: "EUR",
        isComplete: true,
        total: "200.000000",
        categories: [
          { category: "Dining", amount: "200.000000", isExceptional: false },
        ],
      },
      {
        month: "2025-12",
        currency: "EUR",
        isComplete: true,
        total: "100.000000",
        categories: [
          { category: "Dining", amount: "100.000000", isExceptional: false },
        ],
      },
    ]);

    expect(screen.getByText("Monthly spending")).toBeTruthy();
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

  it("marks incomplete months and the current calendar month as partial", () => {
    renderCard([
      {
        // Current calendar month (2026-06) even with isComplete=true must be marked partial
        month: "2026-06",
        currency: "EUR",
        isComplete: true,
        total: "400.000000",
        categories: [
          { category: "Groceries", amount: "400.000000", isExceptional: false },
        ],
      },
      {
        // Past month with isComplete=false must be marked partial
        month: "2026-05",
        currency: "EUR",
        isComplete: false,
        total: "600.000000",
        categories: [
          { category: "Groceries", amount: "600.000000", isExceptional: false },
        ],
      },
      {
        // Past month with isComplete=true must NOT be marked partial
        month: "2026-04",
        currency: "EUR",
        isComplete: true,
        total: "700.000000",
        categories: [
          { category: "Groceries", amount: "700.000000", isExceptional: false },
        ],
      },
    ]);

    expect(screen.getByTestId("spending-partial-2026-06")).toBeTruthy();
    expect(screen.getByTestId("spending-partial-2026-05")).toBeTruthy();
    expect(screen.queryByTestId("spending-partial-2026-04")).toBeNull();
  });

  it("handles negative category amounts and all-negative months without breaking bar drawing", () => {
    renderCard([
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "250.000000",
        categories: [
          { category: "Groceries", amount: "400.000000", isExceptional: false },
          { category: "Travel", amount: "-150.000000", isExceptional: false },
        ],
      },
      {
        month: "2026-04",
        currency: "EUR",
        isComplete: true,
        total: "-80.000000",
        categories: [
          { category: "Travel", amount: "-80.000000", isExceptional: false },
        ],
      },
    ]);

    expect(screen.getByText("€250.00")).toBeTruthy();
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

  it("shows months in different currencies in their own currency without summing them", () => {
    renderCard([
      {
        month: "2026-05",
        currency: "CHF",
        isComplete: true,
        total: "800.000000",
        categories: [
          { category: "Housing", amount: "800.000000", isExceptional: false },
        ],
      },
      {
        month: "2026-04",
        currency: "EUR",
        isComplete: true,
        total: "1000.000000",
        categories: [
          { category: "Housing", amount: "1000.000000", isExceptional: false },
        ],
      },
    ]);

    expect(screen.getByText("Monthly spending")).toBeTruthy();
    expect(screen.getAllByText("800.00 CHF")).toHaveLength(2);
    expect(screen.getAllByText("€1,000.00")).toHaveLength(2);
    expect(screen.getByText(/bars scaled per currency/i)).toBeTruthy();

    // Each currency's largest month fills 100% of its own currency scale (not cross-currency)
    expect(screen.getByTestId("spending-bar-2026-05").style.width).toBe("100%");
    expect(screen.getByTestId("spending-bar-2026-04").style.width).toBe("100%");
    // No cross-currency summed value like 1,800.00 appears anywhere
    expect(screen.queryByText(/1,800/)).toBeNull();
  });

  it("hides all amounts when hide values mode is enabled", () => {
    window.localStorage.setItem("ui.hide_values", "true");

    renderCard([
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "950.000000",
        categories: [
          { category: "Housing", amount: "1000.000000", isExceptional: false },
          { category: "Refunds", amount: "-50.000000", isExceptional: false },
        ],
      },
    ]);

    expect(screen.getByText("Monthly spending")).toBeTruthy();
    expect(screen.queryByText("€950.00")).toBeNull();
    expect(screen.queryByText("€1,000.00")).toBeNull();
    expect(screen.queryByText("-€50.00")).toBeNull();
    expect(screen.getAllByText("€••••").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("-€••••")).toBeTruthy();
    expect(screen.getByTestId("spending-bar-track-2026-05").className).toContain(
      "blur-sm",
    );
  });

  it("assigns the same colour and one legend entry to categories differing only by case while keeping each month's spelling", () => {
    renderCard([
      {
        month: "2026-06",
        currency: "EUR",
        isComplete: true,
        total: "1300.000000",
        categories: [
          { category: "Housing", amount: "900.000000", isExceptional: false },
          { category: "Food", amount: "400.000000", isExceptional: false },
        ],
      },
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "1200.000000",
        categories: [
          { category: "HOUSING", amount: "850.000000", isExceptional: false },
          { category: "food", amount: "350.000000", isExceptional: false },
        ],
      },
    ]);

    expect(screen.getByText("Monthly spending")).toBeTruthy();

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

  it("wraps long and unbroken category names without truncation or horizontal overflow", () => {
    const longWithSpaces =
      "Household utilities, repairs and recurring home maintenance";
    const longWithoutSpaces =
      "SuperLongUnbrokenMacroCategoryNameWithoutAnySpacesAtAllForMobileTesting";

    renderCard([
      {
        month: "2026-05",
        currency: "EUR",
        isComplete: true,
        total: "650.000000",
        categories: [
          { category: longWithSpaces, amount: "400.000000", isExceptional: false },
          {
            category: longWithoutSpaces,
            amount: "250.000000",
            isExceptional: false,
          },
        ],
      },
    ]);

    expect(screen.getByText("Monthly spending")).toBeTruthy();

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
