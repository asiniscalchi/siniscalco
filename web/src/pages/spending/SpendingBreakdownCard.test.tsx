import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SMALLER_CATEGORIES_COLOR } from "@/lib/colors";
import { UiStateProvider } from "@/lib/ui-state-provider";

import { SpendingBreakdownCard } from "./SpendingBreakdownCard";
import {
  buildSpendingModel,
  type CashRunwayData,
  formatExactAmount,
  parseExactAmount,
  type SpendingMonthData,
  type SpendingPeriodId,
} from "./spending-model";

function makeCategory(
  category: string,
  amount: string,
  isExceptional = false,
) {
  return { category, amount, isExceptional };
}

function makeMonth(
  month: string,
  categories: ReturnType<typeof makeCategory>[],
  options: { currency?: string; isComplete?: boolean; total?: string } = {},
): SpendingMonthData {
  const sum = categories.reduce(
    (acc, item) => acc + parseExactAmount(item.amount),
    0n,
  );
  return {
    month,
    currency: options.currency ?? "EUR",
    isComplete: options.isComplete ?? true,
    total: options.total ?? formatExactAmount(sum),
    categories,
  };
}

function makeRunway(overrides: Partial<CashRunwayData> = {}): CashRunwayData {
  return {
    status: "OK",
    displayCurrency: "EUR",
    cashAmount: "48000.000000",
    monthsUsed: ["2026-01", "2026-02", "2026-03"],
    isStale: false,
    allSpending: {
      averageMonthlySpending: "1500.000000",
      runwayMonths: 32,
      runwayYears: 2,
      runwayRemainingMonths: 8,
      exactMonths: "32.000000",
    },
    withoutExceptional: null,
    ...overrides,
  };
}

function renderBreakdown(
  months: SpendingMonthData[],
  options: {
    runway?: CashRunwayData;
    selectedPeriod?: SpendingPeriodId;
    onSelectPeriod?: (period: SpendingPeriodId) => void;
    currentMonth?: string;
  } = {},
) {
  const model = buildSpendingModel(
    months,
    options.runway,
    options.currentMonth ?? "2026-04",
  );
  const selectedPeriod = options.selectedPeriod ?? model.defaultPeriod;
  const onSelectPeriod = options.onSelectPeriod ?? vi.fn();
  const breakdown = model.getPeriodBreakdown(selectedPeriod);

  const result = render(
    <UiStateProvider>
      <SpendingBreakdownCard
        breakdown={breakdown}
        onSelectPeriod={onSelectPeriod}
        periodOptions={model.periodOptions}
        selectedPeriod={selectedPeriod}
      />
    </UiStateProvider>,
  );

  return { ...result, model, onSelectPeriod };
}

describe("SpendingBreakdownCard", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("opens on the cash runway average, renders donut center total, period selector, and marks exceptional categories", () => {
    const onSelectPeriod = vi.fn();
    const months = [
      makeMonth("2026-03", [
        makeCategory("Living", "2500.000000"),
        makeCategory("Taxes", "1500.000000", true),
      ]),
      makeMonth("2026-02", [makeCategory("Living", "3000.000000")]),
      makeMonth("2026-01", [makeCategory("Living", "2000.000000")]),
    ];

    renderBreakdown(months, { runway: makeRunway(), onSelectPeriod });

    expect(screen.getByTestId("spending-breakdown-card")).toBeTruthy();

    // Average period is selected by default with formatted month labels (never YYYY-MM)
    const avgButton = screen.getByTestId("spending-period-option-average");
    expect(avgButton.getAttribute("aria-pressed")).toBe("true");
    expect(avgButton.className).toContain("min-h-11");
    expect(screen.getByTestId("spending-period-option-2026-03").textContent).toBe(
      "Mar 2026",
    );
    expect(
      screen.getByTestId("spending-breakdown-period-title").textContent,
    ).toBe("Average (3 complete months)");
    expect(screen.getByTestId("spending-breakdown-card").textContent).toContain(
      "Jan 2026, Feb 2026, Mar 2026",
    );
    expect(
      screen.getByTestId("spending-breakdown-card").textContent,
    ).not.toContain("2026-03");

    // Center total shows exact average €3,000.00
    const center = screen.getByTestId("spending-donut-center");
    expect(center.textContent).toContain("€3,000.00");

    // Category list shows exact amounts, shares, and Exceptional badge
    const livingRow = screen.getByTestId("spending-category-row-Living");
    expect(livingRow.textContent).toContain("€2,500.00");
    expect(livingRow.textContent).toContain("83.3%");

    const taxesRow = screen.getByTestId("spending-category-row-Taxes");
    expect(taxesRow.textContent).toContain("€500.00");
    expect(taxesRow.textContent).toContain("16.7%");
    expect(screen.getByTestId("spending-exceptional-Taxes")).toBeTruthy();

    // Clicking a month button selects it
    fireEvent.click(screen.getByTestId("spending-period-option-2026-03"));
    expect(onSelectPeriod).toHaveBeenCalledWith("2026-03");
  });

  it("shows top 6 categories plus Smaller categories with all grouped items listed underneath, and keeps a single leftover ungrouped", () => {
    const seven = [
      makeCategory("Housing", "700.000000"),
      makeCategory("Groceries", "600.000000"),
      makeCategory("Dining", "500.000000"),
      makeCategory("Transport", "400.000000"),
      makeCategory("Utilities", "300.000000"),
      makeCategory("Health", "200.000000"),
      makeCategory("Books", "100.000000"),
    ];

    const first = renderBreakdown([makeMonth("2026-03", seven)]);
    expect(screen.queryByTestId("spending-smaller-group")).toBeNull();
    expect(screen.getByTestId("spending-category-row-Books")).toBeTruthy();
    first.unmount();

    const eight = [...seven, makeCategory("Subscriptions", "50.000000")];
    renderBreakdown([makeMonth("2026-03", eight)]);

    const group = screen.getByTestId("spending-smaller-group");
    expect(group.textContent).toContain("Smaller categories");
    expect(group.textContent).toContain("€150.00");
    expect(
      screen
        .getByTestId("spending-smaller-group-dot")
        .getAttribute("data-color"),
    ).toBe(SMALLER_CATEGORIES_COLOR);

    const nested = screen.getByTestId("spending-smaller-group-items");
    expect(within(nested).getByText("Books")).toBeTruthy();
    expect(within(nested).getByText("€100.00")).toBeTruthy();
    expect(within(nested).getByText("Subscriptions")).toBeTruthy();
    expect(within(nested).getByText("€50.00")).toBeTruthy();

    // Every rendered donut slice fill color matches its corresponding list dot color
    const donutFigure = screen.getByTestId("spending-donut-figure");
    const sectorFills = Array.from(
      donutFigure.querySelectorAll("path.recharts-sector"),
    ).map((path) => path.getAttribute("fill"));
    const expectedDotColors = [
      "Housing",
      "Groceries",
      "Dining",
      "Transport",
      "Utilities",
      "Health",
    ].map((name) =>
      screen
        .getByTestId(`spending-category-dot-${name}`)
        .getAttribute("data-color"),
    );
    expectedDotColors.push(
      screen
        .getByTestId("spending-smaller-group-dot")
        .getAttribute("data-color"),
    );
    expect(sectorFills).toEqual(expectedDotColors);
  });

  it("has no keyboard tab stops inside the donut image", () => {
    renderBreakdown([
      makeMonth("2026-03", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Groceries", "400.000000"),
      ]),
    ]);

    const donutFigure = screen.getByTestId("spending-donut-figure");
    const focusable = Array.from(
      donutFigure.querySelectorAll("[tabindex], a, button, input, select, textarea"),
    ).filter((el) => {
      const tabIndex = el.getAttribute("tabindex");
      return tabIndex === null || Number(tabIndex) >= 0;
    });
    expect(focusable).toEqual([]);
  });

  it("renders a non-EUR month with its own currency in the center, rows, deltas, and hidden mask", () => {
    const months = [
      makeMonth(
        "2026-03",
        [
          makeCategory("Housing", "600.000000"),
          makeCategory("Groceries", "200.000000"),
        ],
        { currency: "CHF" },
      ),
      makeMonth(
        "2026-02",
        [
          makeCategory("Housing", "600.000000"),
          makeCategory("Groceries", "150.000000"),
        ],
        { currency: "CHF" },
      ),
    ];

    const visible = renderBreakdown(months, { selectedPeriod: "2026-03" });
    expect(
      screen.getByTestId("spending-breakdown-period-title").textContent,
    ).toBe("Mar 2026");
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "800.00 CHF",
    );
    expect(
      screen.getByTestId("spending-category-row-Housing").textContent,
    ).toContain("600.00 CHF");
    expect(screen.getByTestId("spending-delta-Groceries").textContent).toContain(
      "+50.00 CHF vs avg",
    );
    expect(
      screen.getByTestId("spending-breakdown-card").textContent,
    ).not.toContain("€");
    visible.unmount();

    window.localStorage.setItem("ui.hide_values", "true");
    renderBreakdown(months, { selectedPeriod: "2026-03" });
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "•••• CHF",
    );
    expect(
      screen.getByTestId("spending-breakdown-card").textContent,
    ).not.toContain("€");
  });

  it("lists absent zero-spend categories with a relevant average after the others", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Housing", "1000.000000")]),
      makeMonth("2026-02", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Travel", "500.000000", true),
      ]),
    ];

    renderBreakdown(months, { selectedPeriod: "2026-03" });

    const housingRow = screen.getByTestId("spending-category-row-Housing");
    const travelRow = screen.getByTestId("spending-category-row-Travel");
    expect(
      housingRow.compareDocumentPosition(travelRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(travelRow.textContent).toContain("€0.00");
    expect(screen.getByTestId("spending-delta-Travel").textContent).toContain(
      "-€500.00 vs avg",
    );

    // Zero-spend category gets no donut slice (only Housing is sliced)
    const sectors = screen
      .getByTestId("spending-donut-figure")
      .querySelectorAll("path.recharts-sector");
    expect(sectors).toHaveLength(1);
  });

  it("shows signed comparison deltas vs other complete months (>= 10 only) and omits them on partial months", () => {
    const months = [
      makeMonth(
        "2026-04",
        [makeCategory("Groceries", "900.000000")],
        { isComplete: false },
      ),
      makeMonth("2026-03", [
        makeCategory("Housing", "1005.000000"), // +5 -> hidden
        makeCategory("Groceries", "450.000000"), // avg 300 -> +150 -> shown
        makeCategory("Dining", "100.000000"), // avg 150 -> -50 -> shown
      ]),
      makeMonth("2026-02", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Groceries", "300.000000"),
        makeCategory("Dining", "150.000000"),
      ]),
    ];

    const completeView = renderBreakdown(months, {
      selectedPeriod: "2026-03",
      currentMonth: "2026-05",
    });

    expect(screen.queryByTestId("spending-delta-Housing")).toBeNull();
    expect(screen.getByTestId("spending-delta-Groceries").textContent).toContain(
      "+€150.00 vs avg",
    );
    expect(screen.getByTestId("spending-delta-Dining").textContent).toContain(
      "-€50.00 vs avg",
    );
    completeView.unmount();

    renderBreakdown(months, {
      selectedPeriod: "2026-04",
      currentMonth: "2026-05",
    });
    expect(screen.getByTestId("spending-breakdown-partial-badge")).toBeTruthy();
    expect(screen.queryByTestId("spending-delta-Groceries")).toBeNull();
  });

  it("keeps the same colour for a category across periods including case variants", () => {
    const months = [
      makeMonth("2026-03", [
        makeCategory("Housing", "900.000000"),
        makeCategory("Food", "400.000000"),
      ]),
      makeMonth("2026-02", [
        makeCategory("HOUSING", "850.000000"),
        makeCategory("food", "350.000000"),
      ]),
    ];

    const mar = renderBreakdown(months, { selectedPeriod: "2026-03" });
    const foodMarColor = screen
      .getByTestId("spending-category-dot-Food")
      .getAttribute("data-color");
    const housingMarColor = screen
      .getByTestId("spending-category-dot-Housing")
      .getAttribute("data-color");
    expect(foodMarColor).toBeTruthy();
    expect(housingMarColor).toBeTruthy();
    expect(foodMarColor).not.toBe(housingMarColor);
    mar.unmount();

    renderBreakdown(months, { selectedPeriod: "2026-02" });
    expect(
      screen.getByTestId("spending-category-dot-food").getAttribute("data-color"),
    ).toBe(foodMarColor);
    expect(
      screen
        .getByTestId("spending-category-dot-HOUSING")
        .getAttribute("data-color"),
    ).toBe(housingMarColor);
  });

  it("handles negative categories and all-negative months with clear non-misleading share notes", () => {
    const months = [
      makeMonth("2026-03", [
        makeCategory("Groceries", "400.000000"),
        makeCategory("Travel", "-150.000000"),
      ]),
      makeMonth("2026-02", [makeCategory("Travel", "-80.000000")]),
    ];

    const mixed = renderBreakdown(months, { selectedPeriod: "2026-03" });
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "€250.00",
    );
    expect(
      screen.getByTestId("spending-category-row-Groceries").textContent,
    ).toContain("100.0%");
    expect(
      screen.getByTestId("spending-category-row-Travel").textContent,
    ).toContain("-€150.00");
    expect(
      screen.getByTestId("spending-shares-note").textContent,
    ).toMatch(/positive spending/i);
    mixed.unmount();

    renderBreakdown(months, { selectedPeriod: "2026-02" });
    expect(screen.getByTestId("spending-donut-center").textContent).toContain(
      "-€80.00",
    );
    expect(screen.getByTestId("spending-donut-empty")).toBeTruthy();
    expect(
      screen.getByTestId("spending-shares-note").textContent,
    ).toMatch(/shares are omitted/i);
  });

  it("wraps long and unbroken category names cleanly without truncation", () => {
    const longWithSpaces =
      "Household utilities, repairs and recurring home maintenance";
    const longWithoutSpaces =
      "SuperLongUnbrokenMacroCategoryNameWithoutAnySpacesAtAllForMobileTesting";

    renderBreakdown([
      makeMonth("2026-03", [
        makeCategory(longWithSpaces, "400.000000"),
        makeCategory(longWithoutSpaces, "250.000000"),
      ]),
    ]);

    for (const name of [longWithSpaces, longWithoutSpaces]) {
      const row = screen.getByTestId(`spending-category-row-${name}`);
      const label = Array.from(row.querySelectorAll("span")).find(
        (el) => el.textContent === name,
      );
      expect(label).toBeTruthy();
      expect(label!.className).not.toContain("truncate");
      expect(label!.className).not.toContain("whitespace-nowrap");
      expect(label!.className).toContain("min-w-0");
      expect(label!.className).toContain("wrap-anywhere");
    }
  });

  it("hides all amounts, shares, deltas, and accessible donut summary when hide values is enabled", () => {
    window.localStorage.setItem("ui.hide_values", "true");

    const months = [
      makeMonth("2026-03", [
        makeCategory("Housing", "1234.560000"),
        makeCategory("Groceries", "478.900000"),
        makeCategory("Refunds", "-56.780000"),
      ]),
      makeMonth("2026-02", [
        makeCategory("Housing", "1234.560000"),
        makeCategory("Groceries", "312.340000"),
      ]),
    ];

    const { container } = renderBreakdown(months, {
      selectedPeriod: "2026-03",
    });

    const html = container.innerHTML;
    for (const forbidden of [
      "1,656",
      "1656",
      "1,234",
      "1234",
      "478.90",
      "478.9",
      "166.56",
      "56.78",
      "72.1%",
    ]) {
      expect(html).not.toContain(forbidden);
    }

    const text = container.textContent ?? "";
    expect(text).toContain("€••••");
    expect(text).toContain("-€••••");
    expect(text).toContain("•••%");

    const donutImg = screen.getByTestId("spending-donut-figure");
    const ariaLabel = donutImg.getAttribute("aria-label") ?? "";
    expect(ariaLabel).not.toContain("1,400");
    expect(ariaLabel).not.toContain("1,000");
    expect(ariaLabel).not.toContain("450");
    expect(ariaLabel).toContain("€••••");
  });
});
