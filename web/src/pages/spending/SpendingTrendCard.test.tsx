import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TREND_EXCEPTIONAL_COLOR,
  TREND_ORDINARY_COLOR,
} from "@/lib/colors";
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
import { SpendingTrendCard } from "./SpendingTrendCard";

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
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("renders up to 6 columns oldest-left with formatted months, visible totals outside the hidden table, and average in legend only", () => {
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

    // Legend clearly explains Ordinary, Exceptional, and Average
    const legend = screen.getByTestId("spending-trend-legend");
    expect(legend.textContent).toContain("Ordinary");
    expect(legend.textContent).toContain("Exceptional");
    expect(legend.textContent).toContain("€1,500.00");

    // No average text label inside the chart (point 1)
    expect(screen.queryByTestId("spending-trend-average-label")).toBeNull();
    const chartBars = screen.getByTestId("spending-trend-chart-bars");
    expect(chartBars.querySelector("line.recharts-reference-line-line")).toBeTruthy();

    // 2025-11 is excluded (7th oldest); 2025-12..2026-05 are rendered oldest-left
    expect(screen.queryByTestId("spending-trend-column-2025-11")).toBeNull();
    const colOldest = screen.getByTestId("spending-trend-column-2025-12");
    const colNewest = screen.getByTestId("spending-trend-column-2026-05");
    expect(
      colOldest.compareDocumentPosition(colNewest) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Visible totals inside the chart (outside the sr-only table) are in whole units
    expect(
      within(chartBars).getByTestId("spending-trend-total-2025-12").textContent,
    ).toBe("€900");
    expect(
      within(chartBars).getByTestId("spending-trend-total-2026-05").textContent,
    ).toBe("€1,500");

    // Month ticks formatted as Mon YYYY where year starts/changes, Mon otherwise; never YYYY-MM
    expect(chartBars.textContent).toContain("Dec 2025");
    expect(chartBars.textContent).toContain("Jan 2026");
    expect(chartBars.textContent).toContain("May");
    expect(chartBars.textContent).not.toContain("2025-12");
    expect(chartBars.textContent).not.toContain("2026-05");

    // Accessible text equivalent table uses formatted months and exact amounts
    const table = screen.getByTestId("spending-trend-table");
    expect(table.textContent).toContain("May 2026");
    expect(table.textContent).not.toContain("2026-05");
    expect(table.textContent).toContain("€1,000.00");
    expect(table.textContent).toContain("€500.00");
  });

  it("omits the average line when cash runway average is unavailable", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Housing", "1400.000000")]),
      makeMonth("2026-02", [makeCategory("Housing", "1300.000000")]),
    ];

    renderTrendCard(months, { runway: undefined });

    const chartBars = screen.getByTestId("spending-trend-chart-bars");
    expect(chartBars.querySelector("line.recharts-reference-line-line")).toBeNull();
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

    // Legend "Partial" sample uses grey and terracotta diagonal stripes with a dashed border
    const legend = screen.getByTestId("spending-trend-legend");
    const swatch = within(legend).getByTestId("spending-trend-partial-swatch");
    expect(swatch.tagName.toLowerCase()).toBe("svg");
    expect(swatch.getAttribute("class") ?? "").not.toContain("amber");
    const patterns = Array.from(swatch.querySelectorAll("pattern"));
    expect(patterns).toHaveLength(2);
    expect(
      patterns.every(
        (pattern) => pattern.getAttribute("patternTransform") === "rotate(45)",
      ),
    ).toBe(true);
    const stripeColors = Array.from(swatch.querySelectorAll("pattern line")).map(
      (line) => line.getAttribute("stroke"),
    );
    expect(stripeColors).toEqual([
      TREND_ORDINARY_COLOR,
      TREND_EXCEPTIONAL_COLOR,
    ]);
    const borderRect = swatch.querySelector('rect[stroke-dasharray]');
    expect(borderRect).toBeTruthy();
    expect(borderRect!.getAttribute("stroke")).toBe(TREND_ORDINARY_COLOR);
  });

  it("keeps the Partial tick label inside the SVG height and keeps compact bottom space when no month is partial", () => {
    const partialMonths = [
      makeMonth("2026-06", [makeCategory("Groceries", "400.000000")], {
        isComplete: true,
      }),
      makeMonth("2026-05", [makeCategory("Groceries", "600.000000")], {
        isComplete: true,
      }),
    ];

    const { unmount } = renderTrendCard(partialMonths, {
      currentMonth: "2026-06",
    });

    const partialChart = screen.getByTestId("spending-trend-chart-bars");
    const partialSvg = partialChart.querySelector("svg.recharts-surface");
    const svgHeight = Number(partialSvg?.getAttribute("height") ?? 0);
    expect(svgHeight).toBe(212);

    const partialAxisLine = partialChart.querySelector(
      "line.recharts-cartesian-axis-line",
    );
    const partialAxisY = Number(partialAxisLine?.getAttribute("y1") ?? 0);

    const partialLabel = screen.getByTestId("spending-trend-partial-2026-06");
    const tickGroup = partialLabel.closest("g");
    const transform = tickGroup?.getAttribute("transform") ?? "";
    const match = /translate\([^,]+,\s*([0-9.]+)\)/.exec(transform);
    expect(match).toBeTruthy();
    const tickY = Number(match![1]);
    const partialDy = Number(partialLabel.getAttribute("dy") ?? 0);

    // tickSize=0 & tickMargin=0 align the tick origin with the axis line,
    // leaving comfortable room below the "Partial" baseline inside the SVG.
    expect(tickY).toBe(partialAxisY);
    expect(tickY + partialDy).toBeLessThanOrEqual(svgHeight - 8);

    unmount();

    const completeMonths = [
      makeMonth("2026-05", [makeCategory("Groceries", "600.000000")], {
        isComplete: true,
      }),
      makeMonth("2026-04", [makeCategory("Groceries", "700.000000")], {
        isComplete: true,
      }),
    ];

    renderTrendCard(completeMonths, { currentMonth: "2026-06" });

    const completeChart = screen.getByTestId("spending-trend-chart-bars");
    const completeAxisLine = completeChart.querySelector(
      "line.recharts-cartesian-axis-line",
    );
    const completeAxisY = Number(completeAxisLine?.getAttribute("y1") ?? 0);

    // Without partial months, the X-axis stays lower (no reserved space for a Partial row)
    expect(completeAxisY).toBeGreaterThan(partialAxisY);
    expect(svgHeight - completeAxisY).toBe(20);
    expect(screen.queryByTestId("spending-trend-partial-swatch")).toBeNull();
  });

  it("selects a month by clicking or keyboard without focusing the plot SVG, has no tooltip, and shows exact total before ordinary and exceptional under the chart", () => {
    const onSelectPeriod = vi.fn();
    const months = [
      makeMonth("2026-03", [
        makeCategory("Housing", "1000.250000"),
        makeCategory("Taxes", "400.500000", true),
      ]),
      makeMonth("2026-02", [makeCategory("Housing", "1300.000000")]),
    ];

    renderTrendCard(months, {
      selectedPeriod: "2026-03",
      onSelectPeriod,
    });

    // Plot SVG is not focusable, and every non-button element inside the plot
    // (including Recharts' tabindex="-1" zIndex layers like recharts-zIndex-layer_300)
    // is covered by the scoped outline-none rule so clicks/taps never frame the plot.
    const chartBars = screen.getByTestId("spending-trend-chart-bars");
    expect(chartBars.getAttribute("class")).toContain(
      "[&_*:not([role='button'])]:outline-none",
    );
    const svg = chartBars.querySelector("svg.recharts-surface");
    expect(svg).toBeTruthy();
    expect(svg!.getAttribute("tabindex")).toBeNull();
    expect(svg!.getAttribute("role")).toBeNull();

    const barZIndexLayer = chartBars.querySelector("g.recharts-zIndex-layer_300");
    expect(barZIndexLayer).toBeTruthy();
    expect(barZIndexLayer!.getAttribute("tabindex")).toBe("-1");
    expect(barZIndexLayer!.getAttribute("role")).toBeNull();
    expect(barZIndexLayer!.matches(":not([role='button'])")).toBe(true);

    // Every Recharts zIndex layer matches :not([role='button'])
    const zIndexLayers = chartBars.querySelectorAll(
      'g[class*="recharts-zIndex-layer_"]',
    );
    expect(zIndexLayers.length).toBeGreaterThan(0);
    for (const layer of zIndexLayers) {
      expect(layer.matches(":not([role='button'])")).toBe(true);
    }

    // No tooltip is rendered
    expect(screen.queryByTestId("spending-trend-tooltip")).toBeNull();

    // Column above bar uses whole units while the line under the chart shows exact Total before Ordinary and Exceptional
    expect(
      within(chartBars).getByTestId("spending-trend-total-2026-03").textContent,
    ).toBe("€1,401");
    const summary = screen.getByTestId("spending-trend-selected-summary");
    const summaryText = summary.textContent ?? "";
    expect(summaryText).toContain("Mar 2026");
    expect(summaryText).toContain("Total: €1,400.75");
    expect(summaryText).toContain("Ordinary: €1,000.25");
    expect(summaryText).toContain("Exceptional: €400.50");
    expect(summaryText.indexOf("Total:")).toBeLessThan(
      summaryText.indexOf("Ordinary:"),
    );
    expect(summaryText.indexOf("Ordinary:")).toBeLessThan(
      summaryText.indexOf("Exceptional:"),
    );

    // Accessible name and hidden table keep exact amounts
    const colMar = screen.getByTestId("spending-trend-column-2026-03");
    expect(colMar.getAttribute("aria-label")).toContain(
      "total €1,400.75, ordinary €1,000.25, exceptional €400.50",
    );
    expect(screen.getByTestId("spending-trend-table").textContent).toContain(
      "€1,400.75",
    );

    // Only the individual columns have role="button" and keep visible keyboard focus
    const plotButtons = chartBars.querySelectorAll('[role="button"]');
    expect(plotButtons).toHaveLength(2);

    const colFeb = screen.getByTestId("spending-trend-column-2026-02");
    expect(colMar.getAttribute("tabindex")).toBe("0");
    const colClass = colMar.getAttribute("class") ?? "";
    expect(colClass).toContain("outline-none");
    expect(colClass).toContain("focus-visible:outline-2");
    expect(colClass).toContain("focus-visible:outline-solid");
    expect(colClass).toContain("focus-visible:outline-ring");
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

    renderTrendCard(months, { selectedPeriod: "2026-03" });

    const chartBars = screen.getByTestId("spending-trend-chart-bars");
    expect(screen.getByTestId("spending-trend-column-2026-03")).toBeTruthy();
    expect(screen.getByTestId("spending-trend-column-2026-02")).toBeTruthy();
    expect(
      within(chartBars).getByTestId("spending-trend-total-2026-03").textContent,
    ).toBe("-€80");
    expect(
      within(chartBars).getByTestId("spending-trend-total-2026-02").textContent,
    ).toBe("€0");
    expect(
      screen.getByTestId("spending-trend-selected-summary").textContent,
    ).toContain("Total: -€80.00");
  });

  it("writes rounded whole-unit totals above columns at every width and prevents overlap for five-digit totals at 320px", () => {
    const months = [
      makeMonth("2026-05", [makeCategory("Housing", "12345.670000")]),
      makeMonth("2026-04", [makeCategory("Housing", "24890.400000")]),
      makeMonth("2026-03", [makeCategory("Housing", "15432.500000")]),
      makeMonth("2026-02", [makeCategory("Housing", "18765.100000")]),
      makeMonth("2026-01", [makeCategory("Housing", "22110.900000")]),
      makeMonth("2025-12", [makeCategory("Housing", "19500.000000")]),
    ];

    // At 320px viewport: 320 - 32 (AppShell px-4) - 24 (CardContent px-3) = 264px container
    // With BarChart left/right margin 6 -> 252px plot -> 42px per column slot.
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        width: 264,
        height: 212,
        top: 0,
        left: 0,
        right: 264,
        bottom: 212,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

    try {
      const { unmount } = renderTrendCard(months, { selectedPeriod: "2026-05" });

      const chartBars = screen.getByTestId("spending-trend-chart-bars");
      const svg = chartBars.querySelector("svg.recharts-surface");
      expect(Number(svg?.getAttribute("width"))).toBe(264);

      const expectedWhole = [
        ["2025-12", "€19,500"],
        ["2026-01", "€22,111"],
        ["2026-02", "€18,765"],
        ["2026-03", "€15,433"],
        ["2026-04", "€24,890"],
        ["2026-05", "€12,346"],
      ] as const;

      const labelEls = expectedWhole.map(([month, expected]) => {
        const el = within(chartBars).getByTestId(`spending-trend-total-${month}`);
        expect(el.textContent).toBe(expected);
        return el;
      });

      // All 6 labels share one uniform shrunk font size that fits inside 42px slots without overlap
      const fontSizes = labelEls.map((el) => Number(el.getAttribute("font-size")));
      expect(new Set(fontSizes).size).toBe(1);
      const narrowFontSize = fontSizes[0];
      expect(narrowFontSize).toBeLessThan(10);
      expect(narrowFontSize).toBeGreaterThanOrEqual(7.5);

      // Verify adjacent column centers are 42px apart and rendered 5-digit width (~4.1em) leaves room
      const centers = labelEls.map((el) => Number(el.getAttribute("x")));
      for (let i = 1; i < centers.length; i += 1) {
        const slotDistance = centers[i] - centers[i - 1];
        expect(slotDistance).toBeCloseTo(42, 0);
        // Conservative upper bound for "€12,346" in Geist tabular-nums (~4.1em)
        const estimatedWidthPx = 4.1 * narrowFontSize;
        expect(estimatedWidthPx).toBeLessThan(slotDistance - 4);
      }

      // Hidden table and accessible column names still keep exact two-decimal amounts
      const table = screen.getByTestId("spending-trend-table");
      expect(table.textContent).toContain("€12,345.67");
      expect(table.textContent).toContain("€24,890.40");
      expect(
        screen
          .getByTestId("spending-trend-column-2026-05")
          .getAttribute("aria-label"),
      ).toContain("total €12,345.67");

      unmount();
    } finally {
      rectSpy.mockRestore();
      vi.unstubAllGlobals();
    }

    // At wider desktop width (600px default initialDimension), totals stay whole units at 10px
    renderTrendCard(months, { selectedPeriod: "2026-05" });
    const wideChart = screen.getByTestId("spending-trend-chart-bars");
    const wideTotal = within(wideChart).getByTestId("spending-trend-total-2026-05");
    expect(wideTotal.textContent).toBe("€12,346");
    expect(Number(wideTotal.getAttribute("font-size"))).toBe(10);
  });

  it("paints column totals above the average line and grid lines with a theme-aware background halo", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Housing", "1450.000000")]),
      makeMonth("2026-02", [makeCategory("Housing", "1550.000000")]),
      makeMonth("2026-01", [makeCategory("Housing", "1500.000000")]),
    ];

    renderTrendCard(months, {
      runway: makeRunway(),
      selectedPeriod: "2026-03",
    });

    const chartBars = screen.getByTestId("spending-trend-chart-bars");
    const grid = chartBars.querySelector("g.recharts-cartesian-grid");
    const avgLine = chartBars.querySelector("line.recharts-reference-line-line");
    const totalEl = within(chartBars).getByTestId("spending-trend-total-2026-03");
    const columnSlot = within(chartBars).getByTestId(
      "spending-trend-column-2026-03",
    );

    expect(grid).toBeTruthy();
    expect(avgLine).toBeTruthy();

    // Column totals must be painted after both the grid lines and the average reference line
    expect(
      grid!.compareDocumentPosition(totalEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      avgLine!.compareDocumentPosition(totalEl) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Interactive column slot stays behind the bars and average line
    expect(
      columnSlot.compareDocumentPosition(avgLine!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Theme-aware background knock-out halo keeps digits readable over crossed lines in light and dark themes
    expect(totalEl.getAttribute("paint-order")).toBe("stroke fill");
    expect(totalEl.getAttribute("stroke")).toBe("var(--background)");
    expect(totalEl.getAttribute("stroke-linejoin")).toBe("round");
    expect(Number(totalEl.getAttribute("stroke-width"))).toBeGreaterThanOrEqual(
      3,
    );
  });

  it("scales mixed currencies per currency, omits the average line, and renders non-EUR currency codes visibly", () => {
    const months = [
      makeMonth(
        "2026-05",
        [
          makeCategory("Housing", "600.000000"),
          makeCategory("Repair", "200.000000", true),
        ],
        { currency: "CHF" },
      ),
      makeMonth("2026-04", [makeCategory("Housing", "1000.000000")], {
        currency: "EUR",
      }),
    ];

    renderTrendCard(months, {
      runway: makeRunway(),
      selectedPeriod: "2026-05",
    });

    expect(screen.getByText(/scaled per currency/i)).toBeTruthy();
    const chartBars = screen.getByTestId("spending-trend-chart-bars");
    expect(chartBars.querySelector("line.recharts-reference-line-line")).toBeNull();

    // Visible CHF total outside the sr-only table shows whole-unit CHF, not EUR
    const chfTotal = within(chartBars).getByTestId(
      "spending-trend-total-2026-05",
    ).textContent;
    expect(chfTotal).toContain("800");
    expect(chfTotal).not.toContain("800.00");
    expect(chfTotal).toContain("CHF");
    expect(chfTotal).not.toContain("€");

    expect(
      within(chartBars).getByTestId("spending-trend-total-2026-04").textContent,
    ).toBe("€1,000");

    // Selected CHF month summary also uses CHF with exact Total before Ordinary and Exceptional
    const summary = screen.getByTestId("spending-trend-selected-summary");
    const summaryText = summary.textContent ?? "";
    expect(summaryText).toContain("Total: 800.00 CHF");
    expect(summaryText).toContain("600.00 CHF");
    expect(summaryText).toContain("200.00 CHF");
    expect(summaryText.indexOf("Total:")).toBeLessThan(
      summaryText.indexOf("Ordinary:"),
    );
    expect(summaryText).not.toContain("€");
    expect(screen.queryByText(/1,800/)).toBeNull();
  });

  it("hides every amount in text, attributes, summary, and raw markup when hide values is enabled", () => {
    window.localStorage.setItem("ui.hide_values", "true");

    const months = [
      makeMonth("2026-05", [
        makeCategory("Housing", "10000.420000"),
        makeCategory("Taxes", "2345.250000", true),
      ]),
      makeMonth("2026-04", [makeCategory("Housing", "18400.000000")]),
      makeMonth("2026-03", [makeCategory("Housing", "15200.000000")]),
      makeMonth("2026-02", [makeCategory("Housing", "13100.000000")]),
      makeMonth("2026-01", [makeCategory("Housing", "14900.000000")]),
      makeMonth("2025-12", [makeCategory("Housing", "16700.000000")]),
    ];

    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        width: 264,
        height: 212,
        top: 0,
        left: 0,
        right: 264,
        bottom: 212,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

    try {
      const { container } = renderTrendCard(months, {
        selectedPeriod: "2026-05",
        runway: makeRunway({
          monthsUsed: ["2026-03", "2026-04", "2026-05"],
          allSpending: {
            averageMonthlySpending: "15315.223333",
            runwayMonths: 11,
            runwayYears: 0,
            runwayRemainingMonths: 11,
            exactMonths: "11.580170",
          },
        }),
      });

      const html = container.innerHTML;
      // Neither formatted, rounded whole-unit, nor raw amounts may appear anywhere in DOM markup
      for (const forbidden of [
        "15315.223333",
        "15,315.22",
        "15,315",
        "15315",
        "12,345.67",
        "12,346",
        "12346",
        "12345",
        "10,000.42",
        "10,000",
        "10000",
        "2,345.25",
        "2,345",
        "2345",
        "18,400",
        "18400",
        "15,200",
        "15200",
        "13,100",
        "13100",
        "14,900",
        "14900",
        "16,700",
        "16700",
      ]) {
        expect(html).not.toContain(forbidden);
      }

      const text = container.textContent ?? "";
      expect(text).toContain("€••••");

      // Selected-month summary masks Total, Ordinary, and Exceptional
      const summaryText =
        screen.getByTestId("spending-trend-selected-summary").textContent ?? "";
      expect(summaryText).toContain("Total: €••••");
      expect(summaryText).toContain("Ordinary: €••••");
      expect(summaryText).toContain("Exceptional: €••••");

      // Column totals show masked text and do not leak digit count via font-size shrinking
      const chartBars = screen.getByTestId("spending-trend-chart-bars");
      const mayTotal = within(chartBars).getByTestId(
        "spending-trend-total-2026-05",
      );
      expect(mayTotal.textContent).toBe("€••••");
      expect(Number(mayTotal.getAttribute("font-size"))).toBe(10);

      // Accessible attributes must also contain zero raw amounts
      const colMay = screen.getByTestId("spending-trend-column-2026-05");
      const ariaLabel = colMay.getAttribute("aria-label") ?? "";
      expect(ariaLabel).not.toContain("12,345");
      expect(ariaLabel).not.toContain("12,346");
      expect(ariaLabel).not.toContain("10,000");
      expect(ariaLabel).not.toContain("2,345");
      expect(ariaLabel).toContain("May 2026");
      expect(ariaLabel).toContain("€••••");

      expect(chartBars.getAttribute("data-hidden")).toBe("true");
    } finally {
      rectSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("wraps the screen-reader table in an sr-only block container so the table itself does not widen the page", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Housing", "1400.000000")]),
    ];

    const { container } = renderTrendCard(months);

    const table = screen.getByTestId("spending-trend-table");
    expect(table.tagName.toLowerCase()).toBe("table");
    expect(table.classList.contains("sr-only")).toBe(false);
    expect(container.querySelector("table.sr-only")).toBeNull();

    const wrapper = table.parentElement;
    expect(wrapper?.tagName.toLowerCase()).toBe("div");
    expect(wrapper?.classList.contains("sr-only")).toBe(true);
    expect(within(table).getByText("Mar 2026")).toBeTruthy();
  });
});
