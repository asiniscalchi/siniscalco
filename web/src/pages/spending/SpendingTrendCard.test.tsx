import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UiStateProvider } from "@/lib/ui-state-provider";
import { ResizeObserverMock } from "@/test/browser-mocks";

import {
  buildSpendingModel,
  type CashRunwayData,
  formatExactAmount,
  parseExactAmount,
  type SpendingMonthData,
  type SpendingPeriodId,
} from "./spending-model";
import { SpendingTrendCard, TrendTooltip } from "./SpendingTrendCard";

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

function renderTrendCard(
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
    options.currentMonth ?? "2026-06",
  );
  const onSelectPeriod = options.onSelectPeriod ?? vi.fn();
  const result = render(
    <UiStateProvider>
      <SpendingTrendCard
        hasAverageOption={model.periodOptions.some((p) => p.isAverage)}
        onSelectPeriod={onSelectPeriod}
        selectedPeriod={options.selectedPeriod ?? model.defaultPeriod}
        trend={model.trend}
      />
    </UiStateProvider>,
  );
  return { ...result, model, onSelectPeriod };
}

describe("SpendingTrendCard", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("renders up to 6 columns oldest-left with readable totals, ordinary/exceptional legend, and average line", () => {
    const months = [
      makeMonth("2026-05", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Taxes", "500.000000", true),
      ]),
      makeMonth("2026-04", [makeCategory("Housing", "1200.000000")]),
      makeMonth("2026-03", [makeCategory("Housing", "1400.000000")]),
      makeMonth("2026-02", [makeCategory("Housing", "1300.000000")]),
      makeMonth("2026-01", [makeCategory("Housing", "1100.000000")]),
      makeMonth("2025-12", [makeCategory("Housing", "900.000000")]),
      makeMonth("2025-11", [makeCategory("Housing", "800.000000")]),
    ];

    renderTrendCard(months, { runway: makeRunway() });

    expect(screen.getByTestId("spending-trend-card")).toBeTruthy();
    expect(screen.getByText("Last 6 months")).toBeTruthy();

    // Legend clearly explains Ordinary and Exceptional
    const legend = screen.getByTestId("spending-trend-legend");
    expect(legend.textContent).toContain("Ordinary");
    expect(legend.textContent).toContain("Exceptional");
    expect(legend.textContent).toContain("€1,500.00");

    // 2025-11 is excluded (7th oldest); 2025-12..2026-05 are rendered oldest-left
    expect(screen.queryByTestId("spending-trend-column-2025-11")).toBeNull();
    const colOldest = screen.getByTestId("spending-trend-column-2025-12");
    const colNewest = screen.getByTestId("spending-trend-column-2026-05");
    expect(
      colOldest.compareDocumentPosition(colNewest) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Exact totals readable without hovering
    expect(screen.getAllByText("€900.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("€1,500.00").length).toBeGreaterThanOrEqual(1);

    // Average line is rendered with its amount
    expect(screen.getByTestId("spending-trend-average-label")).toBeTruthy();
    expect(
      screen.getByTestId("spending-trend-average-label").textContent,
    ).toContain("€1,500.00");

    // Accessible text equivalent table contains the same data
    const table = screen.getByTestId("spending-trend-table");
    expect(table.textContent).toContain("2026-05");
    expect(table.textContent).toContain("€1,000.00");
    expect(table.textContent).toContain("€500.00");
  });

  it("omits the average line when cash runway average is unavailable", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Housing", "1400.000000")]),
      makeMonth("2026-02", [makeCategory("Housing", "1300.000000")]),
    ];

    renderTrendCard(months, { runway: undefined });

    expect(screen.queryByTestId("spending-trend-average-label")).toBeNull();
    expect(screen.getByTestId("spending-trend-legend").textContent).not.toContain(
      "Average",
    );
  });

  it("marks partial and current calendar months visually and labels them as partial", () => {
    const months = [
      makeMonth("2026-06", [makeCategory("Groceries", "400.000000")], {
        isComplete: true,
      }),
      makeMonth("2026-05", [makeCategory("Groceries", "600.000000")], {
        isComplete: false,
      }),
      makeMonth("2026-04", [makeCategory("Groceries", "700.000000")], {
        isComplete: true,
      }),
    ];

    renderTrendCard(months, { currentMonth: "2026-06" });

    expect(
      screen
        .getByTestId("spending-trend-column-2026-06")
        .getAttribute("data-partial"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("spending-trend-column-2026-05")
        .getAttribute("data-partial"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("spending-trend-column-2026-04")
        .getAttribute("data-partial"),
    ).toBe("false");

    expect(screen.getByTestId("spending-trend-partial-2026-06")).toBeTruthy();
    expect(screen.getByTestId("spending-trend-partial-2026-05")).toBeTruthy();
    expect(screen.queryByTestId("spending-trend-partial-2026-04")).toBeNull();
  });

  it("selects a month by clicking or activating its column with keyboard and marks the selected column", () => {
    const onSelectPeriod = vi.fn();
    const months = [
      makeMonth("2026-03", [makeCategory("Housing", "1400.000000")]),
      makeMonth("2026-02", [makeCategory("Housing", "1300.000000")]),
    ];

    renderTrendCard(months, {
      selectedPeriod: "2026-03",
      onSelectPeriod,
    });

    const colMar = screen.getByTestId("spending-trend-column-2026-03");
    const colFeb = screen.getByTestId("spending-trend-column-2026-02");

    expect(colMar.getAttribute("data-selected")).toBe("true");
    expect(colMar.getAttribute("aria-pressed")).toBe("true");
    expect(colFeb.getAttribute("data-selected")).toBe("false");
    expect(colFeb.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(colFeb);
    expect(onSelectPeriod).toHaveBeenCalledWith("2026-02");

    fireEvent.keyDown(colMar, { key: "Enter" });
    expect(onSelectPeriod).toHaveBeenCalledWith("2026-03");

    fireEvent.keyDown(colFeb, { key: " " });
    expect(onSelectPeriod).toHaveBeenCalledWith("2026-02");
  });

  it("handles zero and negative months without breaking rendering", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Travel", "-80.000000")]),
      makeMonth("2026-02", [makeCategory("Misc", "0.000000")]),
    ];

    renderTrendCard(months);

    expect(screen.getByTestId("spending-trend-column-2026-03")).toBeTruthy();
    expect(screen.getByTestId("spending-trend-column-2026-02")).toBeTruthy();
    expect(screen.getAllByText("-€80.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("€0.00").length).toBeGreaterThanOrEqual(1);
  });

  it("scales mixed currencies per currency and omits the average line", () => {
    const months = [
      makeMonth("2026-05", [makeCategory("Housing", "800.000000")], {
        currency: "CHF",
      }),
      makeMonth("2026-04", [makeCategory("Housing", "1000.000000")], {
        currency: "EUR",
      }),
    ];

    renderTrendCard(months, { runway: makeRunway() });

    expect(screen.getByText(/scaled per currency/i)).toBeTruthy();
    expect(screen.queryByTestId("spending-trend-average-label")).toBeNull();
    expect(screen.getAllByText(/800\.00/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("€1,000.00").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/1,800/)).toBeNull();
  });

  it("hides every amount in chart labels, average line, legend, and accessible text when hide values is enabled", () => {
    window.localStorage.setItem("ui.hide_values", "true");

    const months = [
      makeMonth("2026-03", [
        makeCategory("Housing", "1450.000000"),
        makeCategory("Taxes", "450.000000", true),
      ]),
      makeMonth("2026-02", [makeCategory("Housing", "1300.000000")]),
    ];

    const { container } = renderTrendCard(months, { runway: makeRunway() });

    const text = container.textContent ?? "";
    expect(text).not.toContain("1,900");
    expect(text).not.toContain("1,450");
    expect(text).not.toContain("1,300");
    expect(text).not.toContain("1,500");
    expect(text).not.toContain("450");
    expect(text).toContain("€••••");

    // Accessible attributes must also contain zero raw amounts
    const colMar = screen.getByTestId("spending-trend-column-2026-03");
    const ariaLabel = colMar.getAttribute("aria-label") ?? "";
    expect(ariaLabel).not.toContain("1,900");
    expect(ariaLabel).not.toContain("1,450");
    expect(ariaLabel).not.toContain("450");
    expect(ariaLabel).toContain("€••••");

    expect(
      screen.getByTestId("spending-trend-chart-bars").getAttribute("data-hidden"),
    ).toBe("true");
  });

  it("masks amounts in the trend tooltip when hide values is enabled", () => {
    const model = buildSpendingModel(
      [
        makeMonth("2026-03", [
          makeCategory("Housing", "1450.000000"),
          makeCategory("Taxes", "450.000000", true),
        ]),
      ],
      undefined,
      "2026-04",
    );
    const point = model.trend.months[0];

    const { rerender } = render(
      <TrendTooltip
        active
        hideValues={false}
        payload={[{ payload: { ...point, totalLabel: "€1,900.00", remainingDraw: 100 } }]}
      />,
    );
    const tooltip = screen.getByTestId("spending-trend-tooltip");
    expect(tooltip.textContent).toContain("€1,900.00");
    expect(tooltip.textContent).toContain("€1,450.00");
    expect(tooltip.textContent).toContain("€450.00");

    rerender(
      <TrendTooltip
        active
        hideValues
        payload={[{ payload: { ...point, totalLabel: "€••••", remainingDraw: 100 } }]}
      />,
    );
    expect(tooltip.textContent).not.toContain("1,900");
    expect(tooltip.textContent).not.toContain("1,450");
    expect(tooltip.textContent).not.toContain("450");
    expect(tooltip.textContent).toContain("€••••");
  });
});
