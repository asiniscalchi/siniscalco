import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CASH_FLOW_OCCASIONAL_INCOME_COLOR,
  CASH_FLOW_REGULAR_INCOME_COLOR,
  CASH_FLOW_SPENDING_COLOR,
} from "@/lib/colors";
import { UiStateProvider } from "@/lib/ui-state-provider";
import { ResizeObserverMock } from "@/test/browser-mocks";

import {
  buildCashFlowModel,
  type IncomeMonthData,
  type SpendingLoadStatus,
} from "./cash-flow-model";
import { IncomeEmptyCard, IncomeVsSpendingCard } from "./IncomeVsSpendingCard";
import {
  type CashRunwayData,
  formatExactAmount,
  parseExactAmount,
  type SpendingMonthData,
} from "./spending-model";

function makeRunway(
  monthsUsed: string[],
  overrides: Partial<CashRunwayData> = {},
): CashRunwayData {
  return {
    status: "OK",
    displayCurrency: "EUR",
    cashAmount: "48000.000000",
    monthsUsed,
    isStale: false,
    allSpending: {
      averageMonthlySpending: "2000.000000",
      runwayMonths: 24,
      runwayYears: 2,
      runwayRemainingMonths: 0,
      exactMonths: "24.000000",
    },
    withoutExceptional: null,
    ...overrides,
  };
}

function makeIncome(
  month: string,
  sources: Array<{ source: string; amount: string; isOccasional?: boolean }>,
  options: { currency?: string; isComplete?: boolean; total?: string } = {},
): IncomeMonthData {
  const sum = sources.reduce((acc, s) => acc + parseExactAmount(s.amount), 0n);
  return {
    month,
    currency: options.currency ?? "EUR",
    isComplete: options.isComplete ?? true,
    total: options.total ?? formatExactAmount(sum),
    sources: sources.map((s) => ({
      source: s.source,
      amount: s.amount,
      isOccasional: s.isOccasional ?? false,
    })),
  };
}

function makeSpending(
  month: string,
  amount: string,
  options: { currency?: string; isComplete?: boolean } = {},
): SpendingMonthData {
  return {
    month,
    currency: options.currency ?? "EUR",
    isComplete: options.isComplete ?? true,
    total: amount,
    categories: [{ category: "Living", amount, isExceptional: false }],
  };
}

function renderCard(
  income: IncomeMonthData[],
  spending: SpendingMonthData[],
  options: {
    currentMonth?: string;
    runway?: CashRunwayData | null;
    spendingStatus?: SpendingLoadStatus;
  } = {},
) {
  const currentMonth = options.currentMonth ?? "2026-06";
  const defaultRunwayMonths = spending
    .filter((m) => m.isComplete && m.month < currentMonth)
    .map((m) => m.month)
    .sort((a, b) => a.localeCompare(b))
    .slice(-3);
  const runway =
    options.runway === null
      ? undefined
      : (options.runway ??
        (defaultRunwayMonths.length > 0
          ? makeRunway(defaultRunwayMonths)
          : makeRunway([], { status: "NO_USABLE_MONTHS", allSpending: null })));
  const model = buildCashFlowModel(
    income,
    spending,
    runway,
    currentMonth,
    { spendingStatus: options.spendingStatus },
  );
  return render(
    <UiStateProvider>
      <IncomeVsSpendingCard
        model={model}
        spendingStatus={options.spendingStatus}
      />
    </UiStateProvider>,
  );
}

describe("IncomeVsSpendingCard", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders up to 6 months oldest-left with side-by-side income (regular+occasional) and spending columns, distinct colors, and opens on the complete-months average", () => {
    const income = [
      makeIncome("2026-03", [
        { source: "Unemployment benefit", amount: "1200.000000" },
        { source: "Family gift", amount: "3000.000000", isOccasional: true },
      ]),
      makeIncome("2026-02", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
      makeIncome("2026-01", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
    ];
    const spending = [
      makeSpending("2026-03", "2000.000000"),
      makeSpending("2026-02", "2000.000000"),
      makeSpending("2026-01", "2000.000000"),
    ];

    renderCard(income, spending);

    expect(screen.getByTestId("cash-flow-card")).toBeTruthy();
    expect(screen.getByText("Last 3 months")).toBeTruthy();

    // Legend shows all 3 series with their distinct colors and Average button selected
    const legend = screen.getByTestId("cash-flow-legend");
    expect(legend.textContent).toContain("Regular income");
    expect(legend.textContent).toContain("Occasional income");
    expect(legend.textContent).toContain("Spending");
    expect(
      legend.querySelector(`[data-color="${CASH_FLOW_REGULAR_INCOME_COLOR}"]`),
    ).toBeTruthy();
    expect(
      legend.querySelector(
        `[data-color="${CASH_FLOW_OCCASIONAL_INCOME_COLOR}"]`,
      ),
    ).toBeTruthy();
    expect(
      legend.querySelector(`[data-color="${CASH_FLOW_SPENDING_COLOR}"]`),
    ).toBeTruthy();
    expect(
      screen.getByTestId("cash-flow-bar-regular-2026-03").getAttribute("fill"),
    ).toBe(CASH_FLOW_REGULAR_INCOME_COLOR);
    expect(
      screen
        .getByTestId("cash-flow-bar-occasional-2026-03")
        .getAttribute("fill"),
    ).toBe(CASH_FLOW_OCCASIONAL_INCOME_COLOR);
    expect(
      screen.getByTestId("cash-flow-bar-spending-2026-03").getAttribute("fill"),
    ).toBe(CASH_FLOW_SPENDING_COLOR);

    const avgBtn = screen.getByTestId("cash-flow-average-button");
    expect(avgBtn.getAttribute("aria-pressed")).toBe("true");

    // Oldest month is on the left
    const colJan = screen.getByTestId("cash-flow-column-2026-01");
    const colMar = screen.getByTestId("cash-flow-column-2026-03");
    expect(
      colJan.compareDocumentPosition(colMar) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Formatted months (never YYYY-MM)
    const chartBars = screen.getByTestId("cash-flow-chart-bars");
    expect(chartBars.textContent).toContain("Jan 2026");
    expect(chartBars.textContent).toContain("Mar");
    expect(chartBars.textContent).not.toContain("2026-01");

    // No Recharts hover tooltip wrapper
    expect(chartBars.querySelector(".recharts-tooltip-wrapper")).toBeNull();

    // Opens on average: says which months, shows both all-income and regular-only differences
    const detail = screen.getByTestId("cash-flow-detail");
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toContain(
      "Average (3 complete months)",
    );
    expect(screen.getByTestId("cash-flow-average-months").textContent).toBe(
      "Jan 2026, Feb 2026, Mar 2026",
    );
    expect(detail.textContent).toContain("€2,200.00");
    expect(detail.textContent).toContain("€2,000.00");

    const diff = screen.getByTestId("cash-flow-difference");
    expect(diff.textContent).toContain("Put aside");
    expect(diff.textContent).toContain("€200.00");
    expect(diff.textContent).toContain("Regular income only");
    expect(diff.textContent).toContain("From savings");
    expect(diff.textContent).toContain("€800.00");

    // Income sources listed largest first with occasional marked
    const sources = screen.getByTestId("cash-flow-sources");
    const rows = within(sources).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Unemployment benefit");
    expect(rows[0].textContent).toContain("€1,200.00");
    expect(rows[0].textContent).not.toContain("Occasional");
    expect(rows[1].textContent).toContain("Family gift");
    expect(rows[1].textContent).toContain("€1,000.00");
    expect(rows[1].textContent).toContain("Occasional");
  });

  it("supports selecting months via mouse click and keyboard (Enter and Space) with visible focus styling and shows From savings / Put aside", () => {
    const income = [
      makeIncome("2026-01", [
        { source: "Dividends", amount: "150.000000" },
        { source: "Unemployment benefit", amount: "1000.000000" },
      ]),
      makeIncome("2026-02", [
        { source: "Unemployment benefit", amount: "1000.000000" },
        { source: "Family", amount: "1500.000000", isOccasional: true },
      ]),
    ];
    const spending = [
      makeSpending("2026-01", "1800.000000"),
      makeSpending("2026-02", "1900.000000"),
    ];

    renderCard(income, spending);

    const colJan = screen.getByTestId("cash-flow-column-2026-01");
    const colFeb = screen.getByTestId("cash-flow-column-2026-02");

    // Keyboard focus is visible via focus-visible outline, not click outline
    expect(colJan.getAttribute("tabindex")).toBe("0");
    expect(colJan.getAttribute("role")).toBe("button");
    expect(colJan.getAttribute("class")).toContain("focus-visible:outline-2");

    // Click Jan 2026 -> From savings €650.00, sources largest first
    fireEvent.click(colJan);
    expect(colJan.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toBe(
      "Jan 2026",
    );
    expect(screen.getByTestId("cash-flow-detail").textContent).toContain(
      "€1,150.00",
    );
    expect(screen.getByTestId("cash-flow-detail").textContent).toContain(
      "€1,800.00",
    );
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "From savings",
    );
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "€650.00",
    );
    const janRows = within(screen.getByTestId("cash-flow-sources")).getAllByRole(
      "listitem",
    );
    expect(janRows[0].textContent).toContain("Unemployment benefit");
    expect(janRows[1].textContent).toContain("Dividends");

    // Keyboard Enter on Feb 2026 -> Put aside €600.00 (and regular only From savings €900.00)
    fireEvent.keyDown(colFeb, { key: "Enter" });
    expect(colFeb.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toBe(
      "Feb 2026",
    );
    const febDiff = screen.getByTestId("cash-flow-difference").textContent ?? "";
    expect(febDiff).toContain("Put aside");
    expect(febDiff).toContain("€600.00");
    expect(febDiff).toContain("Regular income only");
    expect(febDiff).toContain("From savings");
    expect(febDiff).toContain("€900.00");

    // Keyboard Space back on Jan 2026
    fireEvent.keyDown(colJan, { key: " " });
    expect(colJan.getAttribute("aria-pressed")).toBe("true");

    // Click Average button to return to average
    fireEvent.click(screen.getByTestId("cash-flow-average-button"));
    expect(
      screen.getByTestId("cash-flow-average-button").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toContain(
      "Average (2 complete months)",
    );
  });

  it("marks partial months in both columns, excludes them from average, and explains missing income/spending without treating missing as zero", () => {
    const income = [
      makeIncome("2026-01", []), // complete €0 income
      makeIncome("2026-02", [{ source: "Benefit", amount: "1000.000000" }]),
      // 2026-03 missing income
      makeIncome("2026-04", [{ source: "Benefit", amount: "900.000000" }]), // missing spending
      makeIncome(
        "2026-05",
        [{ source: "Benefit", amount: "600.000000" }],
        { isComplete: false },
      ),
    ];
    const spending = [
      makeSpending("2026-01", "1500.000000"),
      makeSpending("2026-02", "1500.000000"),
      makeSpending("2026-03", "1700.000000"),
      // 2026-04 missing spending
      makeSpending("2026-05", "800.000000", { isComplete: true }),
    ];

    renderCard(income, spending, {
      currentMonth: "2026-06",
      runway: makeRunway(["2026-01", "2026-02"]),
    });

    // Average includes ONLY Jan and Feb (complete & paired, including zero-income Jan)
    expect(screen.getByTestId("cash-flow-average-months").textContent).toBe(
      "Jan 2026, Feb 2026",
    );

    // Partial month (2026-05) is marked partial in BOTH income and spending columns
    const colMay = screen.getByTestId("cash-flow-column-2026-05");
    expect(colMay.getAttribute("data-partial")).toBe("true");
    expect(screen.getByTestId("cash-flow-partial-2026-05")).toBeTruthy();
    expect(
      screen.getByTestId("cash-flow-bar-regular-2026-05").getAttribute("data-partial"),
    ).toBe("true");
    expect(
      screen.getByTestId("cash-flow-bar-spending-2026-05").getAttribute("data-partial"),
    ).toBe("true");

    // Complete zero-income month (2026-01): shows €0.00 income and From savings €1,500.00
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-01"));
    expect(screen.getByTestId("cash-flow-detail").textContent).toContain("€0.00");
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "From savings",
    );
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "€1,500.00",
    );
    expect(screen.getByTestId("cash-flow-sources").textContent).toContain(
      "No income recorded for this month.",
    );

    // Missing income month (2026-03): says income is missing, never treats as €0, no difference
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-03"));
    expect(screen.getByTestId("cash-flow-missing-income").textContent).toContain(
      "Income not loaded",
    );
    const marDiff = screen.getByTestId("cash-flow-difference").textContent ?? "";
    expect(marDiff).not.toContain("From savings");
    expect(marDiff).not.toContain("Put aside");
    expect(marDiff).not.toContain("€1,700.00");
    expect(screen.getByTestId("cash-flow-detail").textContent).not.toContain("€0.00");

    // Missing spending month (2026-04): says spending is missing, no difference, still lists sources
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-04"));
    expect(screen.getByTestId("cash-flow-missing-spending").textContent).toContain(
      "Spending not loaded",
    );
    const aprDiff = screen.getByTestId("cash-flow-difference").textContent ?? "";
    expect(aprDiff).not.toContain("From savings");
    expect(aprDiff).not.toContain("Put aside");
    expect(screen.getByTestId("cash-flow-sources").textContent).toContain("Benefit");
    expect(screen.getByTestId("cash-flow-sources").textContent).toContain("€900.00");
  });

  it("shows whole-unit totals at wide width and omits overlapping chart totals at 320px with 6 months of 5-digit totals while keeping exact figures readable below", () => {
    const income = [
      makeIncome("2025-12", [{ source: "Benefit", amount: "12345.670000" }]),
      makeIncome("2026-01", [{ source: "Benefit", amount: "14567.890000" }]),
      makeIncome("2026-02", [{ source: "Benefit", amount: "18901.200000" }]),
      makeIncome("2026-03", [{ source: "Benefit", amount: "15432.500000" }]),
      makeIncome("2026-04", [{ source: "Benefit", amount: "21234.100000" }]),
      makeIncome("2026-05", [
        {
          source: "VeryLongUnbrokenIncomeSourceNameForNarrowViewportWrappingTestWithoutSpaces",
          amount: "16789.400000",
        },
      ]),
    ];
    const spending = [
      makeSpending("2025-12", "19500.000000"),
      makeSpending("2026-01", "22110.900000"),
      makeSpending("2026-02", "18765.100000"),
      makeSpending("2026-03", "15432.500000"),
      makeSpending("2026-04", "24890.400000"),
      makeSpending("2026-05", "17890.250000"),
    ];

    // At 320px viewport -> 264px chart container width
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
      const { unmount } = renderCard(income, spending);

      const chartBars = screen.getByTestId("cash-flow-chart-bars");
      // Both 5-digit totals cannot fit in a 42px month slot -> left out of chart SVG
      expect(
        within(chartBars).queryByTestId("cash-flow-income-total-2026-05"),
      ).toBeNull();
      expect(
        within(chartBars).queryByTestId("cash-flow-spending-total-2026-05"),
      ).toBeNull();

      // Exact totals remain readable below the chart when selecting a month
      fireEvent.click(screen.getByTestId("cash-flow-column-2026-05"));
      expect(screen.getByTestId("cash-flow-detail").textContent).toContain(
        "€16,789.40",
      );
      expect(screen.getByTestId("cash-flow-detail").textContent).toContain(
        "€17,890.25",
      );

      // Long unbroken source name uses wrap-anywhere inside min-w-0 container so no sideways scroll
      const longNameEl = screen.getByText(
        "VeryLongUnbrokenIncomeSourceNameForNarrowViewportWrappingTestWithoutSpaces",
      );
      expect(longNameEl.className).toContain("wrap-anywhere");
      expect(longNameEl.className).toContain("min-w-0");

      unmount();
    } finally {
      rectSpy.mockRestore();
      vi.unstubAllGlobals();
    }

    // At wider desktop width (600px default), whole-unit totals appear above columns without overlapping
    renderCard(income, spending);
    const wideChart = screen.getByTestId("cash-flow-chart-bars");
    const incTotal = within(wideChart).getByTestId(
      "cash-flow-income-total-2026-05",
    );
    const spendTotal = within(wideChart).getByTestId(
      "cash-flow-spending-total-2026-05",
    );
    expect(incTotal.textContent).toBe("€16,789");
    expect(spendTotal.textContent).toBe("€17,890");
    const pairDist =
      Number(spendTotal.getAttribute("x")) - Number(incTotal.getAttribute("x"));
    const fontSize = Number(incTotal.getAttribute("font-size"));
    expect(4.22 * fontSize).toBeLessThan(pairDist - 2);
  });

  it("hides every amount in text, aria-labels, table, and raw markup when hide values is enabled", () => {
    window.localStorage.setItem("ui.hide_values", "true");

    const income = [
      makeIncome("2026-01", [
        { source: "Unemployment benefit", amount: "1234.560000" },
        { source: "Family gift", amount: "2345.670000", isOccasional: true },
      ]),
      makeIncome("2026-02", [
        { source: "Unemployment benefit", amount: "1234.560000" },
      ]),
    ];
    const spending = [
      makeSpending("2026-01", "2111.110000"),
      makeSpending("2026-02", "2222.220000"),
    ];

    const { container } = renderCard(income, spending);

    const checkNoLeaks = (html: string) => {
      for (const forbidden of [
        "1234.56",
        "1,234.56",
        "1,235",
        "1235",
        "2345.67",
        "2,345.67",
        "2,346",
        "2346",
        "3580.23",
        "3,580.23",
        "3,580",
        "3580",
        "2111.11",
        "2,111.11",
        "2,111",
        "2111",
        "2222.22",
        "2,222.22",
        "2,222",
        "2222",
        "1469.12",
        "1,469.12",
        "987.66",
        "240.73",
        "932.10",
        "1,172.84",
        "2,407.40",
        "2,166.67",
      ]) {
        expect(html).not.toContain(forbidden);
      }
    };

    // Average view
    checkNoLeaks(container.innerHTML);
    expect(container.textContent).toContain("€••••");
    expect(
      screen.getByTestId("cash-flow-chart-bars").getAttribute("data-hidden"),
    ).toBe("true");

    const colJan = screen.getByTestId("cash-flow-column-2026-01");
    expect(colJan.getAttribute("aria-label")).toContain("Jan 2026");
    expect(colJan.getAttribute("aria-label")).toContain("€••••");

    // Selected month view
    fireEvent.click(colJan);
    checkNoLeaks(container.innerHTML);
  });

  it("handles mixed currencies per currency without comparing or computing cross-currency differences", () => {
    const income = [
      makeIncome("2026-01", [{ source: "Dividends", amount: "1000.000000" }], {
        currency: "USD",
      }),
      makeIncome("2026-02", [{ source: "Consulting", amount: "900.000000" }], {
        currency: "CHF",
      }),
    ];
    const spending = [
      makeSpending("2026-01", "800.000000", { currency: "EUR" }),
      makeSpending("2026-02", "1100.000000", { currency: "CHF" }),
    ];

    renderCard(income, spending);

    expect(screen.getByText(/scaled per currency/i)).toBeTruthy();
    expect(screen.queryByTestId("cash-flow-average-button")).toBeNull();

    // 2026-02 (same currency CHF): shows CHF difference
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-02"));
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "From savings",
    );
    expect(screen.getByTestId("cash-flow-difference").textContent).toContain(
      "200.00 CHF",
    );

    // 2026-01 (USD income vs EUR spending): shows both currencies, NO difference
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-01"));
    const detailText = screen.getByTestId("cash-flow-detail").textContent ?? "";
    expect(detailText).toContain("$1,000.00");
    expect(detailText).toContain("€800.00");
    const diffText =
      screen.getByTestId("cash-flow-difference").textContent ?? "";
    expect(diffText).toContain("different currencies");
    expect(diffText).not.toContain("From savings");
    expect(diffText).not.toContain("Put aside");
  });

  it("explains missing income in one line with IncomeEmptyCard", () => {
    render(<IncomeEmptyCard />);
    const card = screen.getByTestId("cash-flow-empty-income");
    expect(card.textContent).toContain("Income vs spending");
    expect(card.textContent).toContain("No monthly income recorded yet.");
  });

  it("wraps the screen-reader table in an sr-only block container so the table itself does not widen the page", () => {
    const income = [
      makeIncome("2026-01", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
    ];
    const spending = [makeSpending("2026-01", "1800.000000")];

    const { container } = renderCard(income, spending);

    const table = screen.getByTestId("cash-flow-table");
    expect(table.tagName.toLowerCase()).toBe("table");
    expect(table.classList.contains("sr-only")).toBe(false);
    expect(container.querySelector("table.sr-only")).toBeNull();

    const wrapper = table.parentElement;
    expect(wrapper?.tagName.toLowerCase()).toBe("div");
    expect(wrapper?.classList.contains("sr-only")).toBe(true);
    expect(within(table).getByText("Jan 2026")).toBeTruthy();
  });

  it("omits average, says in one line what is missing, and opens on the newest month when runway income is missing or runway is unavailable", () => {
    const income = [
      makeIncome("2026-02", [{ source: "Benefit", amount: "1200.000000" }]),
      makeIncome("2026-03", [{ source: "Benefit", amount: "1200.000000" }]),
    ];
    const spending = [
      makeSpending("2026-01", "2000.000000"),
      makeSpending("2026-02", "2000.000000"),
      makeSpending("2026-03", "2000.000000"),
    ];

    const { unmount } = renderCard(income, spending, {
      runway: makeRunway(["2026-01", "2026-02", "2026-03"]),
    });

    expect(screen.queryByTestId("cash-flow-average-button")).toBeNull();
    const reason = screen.getByTestId("cash-flow-average-unavailable");
    expect(reason.textContent).toContain("Jan 2026");
    expect(reason.textContent).toMatch(/income/i);
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toBe(
      "Mar 2026",
    );
    expect(
      screen.getByTestId("cash-flow-column-2026-03").getAttribute("aria-pressed"),
    ).toBe("true");

    unmount();

    renderCard(income, spending, { runway: null });
    expect(screen.queryByTestId("cash-flow-average-button")).toBeNull();
    expect(
      screen.getByTestId("cash-flow-average-unavailable").textContent,
    ).toMatch(/cash runway/i);
    expect(screen.getByTestId("cash-flow-detail-title").textContent).toBe(
      "Mar 2026",
    );
  });

  it("places income and spending of the same month close together with clearly more space between months at both narrow and wide widths", () => {
    function getPathHorizontalBounds(el: Element): { left: number; right: number } {
      const d = el.getAttribute("d") ?? "";
      const xs = Array.from(d.matchAll(/[MLQ\s](-?\d+(?:\.\d+)?),-?\d+(?:\.\d+)?/g)).map(
        (m) => Number(m[1]),
      );
      return { left: Math.min(...xs), right: Math.max(...xs) };
    }

    const months = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05"];
    const income = months.map((m) =>
      makeIncome(m, [{ source: "Benefit", amount: "1500.000000" }]),
    );
    const spending = months.map((m) => makeSpending(m, "2000.000000"));

    // Narrow 320px viewport (264px chart container)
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
      const { unmount } = renderCard(income, spending);
      const incJan = getPathHorizontalBounds(
        screen.getByTestId("cash-flow-bar-regular-2026-01"),
      );
      const spendJan = getPathHorizontalBounds(
        screen.getByTestId("cash-flow-bar-spending-2026-01"),
      );
      const incFeb = getPathHorizontalBounds(
        screen.getByTestId("cash-flow-bar-regular-2026-02"),
      );
      const narrowInnerGap = spendJan.left - incJan.right;
      const narrowOuterGap = incFeb.left - spendJan.right;
      expect(narrowInnerGap).toBeGreaterThan(0);
      expect(narrowInnerGap).toBeLessThanOrEqual(2.5);
      expect(narrowOuterGap).toBeGreaterThanOrEqual(narrowInnerGap * 3);
      unmount();
    } finally {
      rectSpy.mockRestore();
      vi.unstubAllGlobals();
    }

    // Desktop width (600px default)
    renderCard(income, spending);
    const incJan = getPathHorizontalBounds(
      screen.getByTestId("cash-flow-bar-regular-2026-01"),
    );
    const spendJan = getPathHorizontalBounds(
      screen.getByTestId("cash-flow-bar-spending-2026-01"),
    );
    const incFeb = getPathHorizontalBounds(
      screen.getByTestId("cash-flow-bar-regular-2026-02"),
    );
    const wideInnerGap = spendJan.left - incJan.right;
    const wideOuterGap = incFeb.left - spendJan.right;
    expect(wideInnerGap).toBeGreaterThan(0);
    expect(wideInnerGap).toBeLessThanOrEqual(2.5);
    expect(wideOuterGap).toBeGreaterThanOrEqual(wideInnerGap * 5);
  });

  it("shows regular-income-only difference first and prominent with all-income following, and shows only one figure when there is no occasional income", () => {
    // Case 1: Occasional income present in average and in Feb 2026, absent in Jan 2026
    const incomeWithOccasional = [
      makeIncome("2026-01", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
      makeIncome("2026-02", [
        { source: "Unemployment benefit", amount: "1200.000000" },
        { source: "Family gift", amount: "2000.000000", isOccasional: true },
      ]),
    ];
    const spending = [
      makeSpending("2026-01", "2000.000000"),
      makeSpending("2026-02", "2000.000000"),
    ];

    const { unmount } = renderCard(incomeWithOccasional, spending);

    // Average view (has occasional income): regular-income-only first and prominent, all-income follows
    const avgDiff = screen.getByTestId("cash-flow-difference");
    const avgPrimary = within(avgDiff).getByTestId("cash-flow-difference-primary");
    const avgSecondary = within(avgDiff).getByTestId(
      "cash-flow-difference-secondary",
    );
    expect(
      avgPrimary.compareDocumentPosition(avgSecondary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(avgPrimary.textContent).toContain("Regular income only");
    expect(avgPrimary.textContent).toContain("From savings");
    expect(avgPrimary.textContent).toContain("€800.00");
    expect(avgSecondary.textContent).toContain("All income");
    expect(avgSecondary.textContent).toContain("Put aside");
    expect(avgSecondary.textContent).toContain("€200.00");
    expect(avgPrimary.innerHTML).toContain("text-base");
    expect(avgSecondary.innerHTML).not.toContain("text-base");

    // Selected month WITH occasional income (Feb 2026): regular-income-only first and prominent, all-income follows
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-02"));
    const febDiff = screen.getByTestId("cash-flow-difference");
    const febPrimary = within(febDiff).getByTestId("cash-flow-difference-primary");
    const febSecondary = within(febDiff).getByTestId(
      "cash-flow-difference-secondary",
    );
    expect(
      febPrimary.compareDocumentPosition(febSecondary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(febPrimary.textContent).toContain("Regular income only");
    expect(febPrimary.textContent).toContain("From savings");
    expect(febPrimary.textContent).toContain("€800.00");
    expect(febSecondary.textContent).toContain("All income");
    expect(febSecondary.textContent).toContain("Put aside");
    expect(febSecondary.textContent).toContain("€1,200.00");
    expect(febPrimary.innerHTML).toContain("text-base");
    expect(febSecondary.innerHTML).not.toContain("text-base");

    // Selected month WITHOUT occasional income (Jan 2026): show only one figure
    fireEvent.click(screen.getByTestId("cash-flow-column-2026-01"));
    const janDiff = screen.getByTestId("cash-flow-difference");
    const janPrimary = within(janDiff).getByTestId("cash-flow-difference-primary");
    expect(janPrimary.textContent).toContain("From savings");
    expect(janPrimary.textContent).toContain("€800.00");
    expect(
      within(janDiff).queryByTestId("cash-flow-difference-secondary"),
    ).toBeNull();
    expect(janDiff.textContent).not.toContain("All income");
    expect(janDiff.textContent).not.toContain("Regular income only");

    unmount();

    // Case 2: Average WITHOUT any occasional income: show only one figure
    const regularOnlyIncome = [
      makeIncome("2026-01", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
      makeIncome("2026-02", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
    ];
    renderCard(regularOnlyIncome, spending);

    const regAvgDiff = screen.getByTestId("cash-flow-difference");
    const regAvgPrimary = within(regAvgDiff).getByTestId(
      "cash-flow-difference-primary",
    );
    expect(regAvgPrimary.textContent).toContain("From savings");
    expect(regAvgPrimary.textContent).toContain("€800.00");
    expect(
      within(regAvgDiff).queryByTestId("cash-flow-difference-secondary"),
    ).toBeNull();
    expect(regAvgDiff.textContent).not.toContain("All income");
    expect(regAvgDiff.textContent).not.toContain("Regular income only");
  });
});
