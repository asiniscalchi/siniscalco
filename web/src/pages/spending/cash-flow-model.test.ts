import { describe, expect, it } from "vitest";

import {
  CASH_FLOW_OCCASIONAL_INCOME_COLOR,
  CASH_FLOW_REGULAR_INCOME_COLOR,
  CASH_FLOW_SPENDING_COLOR,
  SMALLER_CATEGORIES_COLOR,
  SPENDING_CATEGORY_COLORS,
  TREND_EXCEPTIONAL_COLOR,
  TREND_ORDINARY_COLOR,
} from "@/lib/colors";

import {
  buildCashFlowModel,
  type IncomeMonthData,
} from "./cash-flow-model";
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

describe("cash-flow colors", () => {
  it("uses three distinct colors not already used by spending charts", () => {
    const cashFlowColors = [
      CASH_FLOW_REGULAR_INCOME_COLOR,
      CASH_FLOW_OCCASIONAL_INCOME_COLOR,
      CASH_FLOW_SPENDING_COLOR,
    ];
    expect(new Set(cashFlowColors).size).toBe(3);

    const existingSpendingColors = new Set([
      ...SPENDING_CATEGORY_COLORS,
      SMALLER_CATEGORIES_COLOR,
      TREND_ORDINARY_COLOR,
      TREND_EXCEPTIONAL_COLOR,
    ]);
    for (const color of cashFlowColors) {
      expect(existingSpendingColors.has(color)).toBe(false);
    }
  });
});

describe("buildCashFlowModel", () => {
  it("takes the union of income and spending months up to the last 6, ordered oldest left", () => {
    const income = [
      makeIncome("2026-05", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome("2026-04", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome("2026-03", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome("2026-02", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome("2026-01", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome("2025-12", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome("2025-11", [{ source: "Benefit", amount: "1000.000000" }]),
    ];
    const spending = [
      makeSpending("2026-06", "1500.000000"),
      makeSpending("2026-05", "1600.000000"),
      makeSpending("2026-04", "1700.000000"),
      makeSpending("2026-03", "1800.000000"),
      makeSpending("2026-02", "1900.000000"),
      makeSpending("2026-01", "2000.000000"),
    ];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-03", "2026-04", "2026-05"]),
      "2026-07",
    );

    expect(model.months.map((m) => m.month)).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
    ]);
  });

  it("computes exact BigInt totals, regular/occasional split, and From savings / Put aside / Even differences", () => {
    const income = [
      makeIncome("2026-01", [
        { source: "Dividends", amount: "100.123456" },
        { source: "Unemployment benefit", amount: "1100.000001" },
        { source: "Family", amount: "200.000003", isOccasional: true },
      ]),
      makeIncome("2026-02", [
        { source: "Unemployment benefit", amount: "1200.000000" },
        { source: "Family", amount: "1500.000000", isOccasional: true },
      ]),
      makeIncome("2026-03", [
        { source: "Unemployment benefit", amount: "1500.000000" },
      ]),
    ];
    const spending = [
      makeSpending("2026-01", "2000.123460"),
      makeSpending("2026-02", "2000.000000"),
      makeSpending("2026-03", "1500.000000"),
    ];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-01", "2026-02", "2026-03"]),
      "2026-06",
    );

    // 2026-01: income = 1400.123460, spending = 2000.123460 -> From savings 600.000000
    const jan = model.months[0];
    expect(jan.incomeTotal).toBe("1400.123460");
    expect(jan.regularIncome).toBe("1200.123457");
    expect(jan.occasionalIncome).toBe("200.000003");
    expect(jan.netAll).toEqual({
      kind: "from_savings",
      signedMicros: -600_000_000n,
      magnitudeMicros: 600_000_000n,
      magnitude: "600.000000",
      currency: "EUR",
    });
    expect(jan.netRegularOnly).toEqual({
      kind: "from_savings",
      signedMicros: -800_000_003n,
      magnitudeMicros: 800_000_003n,
      magnitude: "800.000003",
      currency: "EUR",
    });
    // Sources sorted largest first
    expect(jan.sources.map((s) => s.source)).toEqual([
      "Unemployment benefit",
      "Family",
      "Dividends",
    ]);
    expect(jan.sources[1].isOccasional).toBe(true);

    // 2026-02: income = 2700 (1200 reg + 1500 occ), spending = 2000
    // All income -> Put aside 700, Regular only -> From savings 800
    const feb = model.months[1];
    expect(feb.netAll?.kind).toBe("put_aside");
    expect(feb.netAll?.magnitude).toBe("700.000000");
    expect(feb.netRegularOnly?.kind).toBe("from_savings");
    expect(feb.netRegularOnly?.magnitude).toBe("800.000000");

    // 2026-03: income = 1500, spending = 1500 -> Even 0
    const mar = model.months[2];
    expect(mar.netAll?.kind).toBe("even");
    expect(mar.netAll?.magnitude).toBe("0.000000");
  });

  it("opens on the average of complete paired months and separates all-income vs regular-only so a gift does not look reliable", () => {
    const income = [
      makeIncome("2026-01", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
      makeIncome("2026-02", [
        { source: "Unemployment benefit", amount: "1200.000000" },
      ]),
      makeIncome("2026-03", [
        { source: "Unemployment benefit", amount: "1200.000000" },
        { source: "Family gift", amount: "3000.000000", isOccasional: true },
      ]),
      // Partial month must NOT be in the average
      makeIncome(
        "2026-04",
        [{ source: "Unemployment benefit", amount: "600.000000" }],
        { isComplete: false },
      ),
    ];
    const spending = [
      makeSpending("2026-01", "2000.000000"),
      makeSpending("2026-02", "2000.000000"),
      makeSpending("2026-03", "2000.000000"),
      makeSpending("2026-04", "900.000000", { isComplete: true }),
    ];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-01", "2026-02", "2026-03"]),
      "2026-05",
    );

    expect(model.defaultSelection).toBe("average");
    expect(model.average).not.toBeNull();
    expect(model.average!.monthsUsed).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(model.average!.incomeTotal).toBe("2200.000000");
    expect(model.average!.regularIncome).toBe("1200.000000");
    expect(model.average!.occasionalIncome).toBe("1000.000000");
    expect(model.average!.spendingTotal).toBe("2000.000000");

    // Counting all income: Put aside €200/mo
    expect(model.average!.netAll.kind).toBe("put_aside");
    expect(model.average!.netAll.magnitude).toBe("200.000000");

    // Counting regular income only: From savings €800/mo!
    expect(model.average!.netRegularOnly.kind).toBe("from_savings");
    expect(model.average!.netRegularOnly.magnitude).toBe("800.000000");

    // Averaged sources sorted largest first with occasional marked
    expect(model.average!.sources).toEqual([
      {
        key: "unemployment benefit::regular",
        source: "Unemployment benefit",
        amountMicros: 1_200_000_000n,
        amount: "1200.000000",
        isOccasional: false,
      },
      {
        key: "family gift::occasional",
        source: "Family gift",
        amountMicros: 1_000_000_000n,
        amount: "1000.000000",
        isOccasional: true,
      },
    ]);

    // 2026-04 is marked partial because income is partial even though spending is complete
    const apr = model.months.find((m) => m.month === "2026-04")!;
    expect(apr.isPartial).toBe(true);
    expect(model.hasAnyPartial).toBe(true);
  });

  it("distinguishes a complete zero-income month from a month with missing income, and excludes one-sided months from average", () => {
    const income = [
      makeIncome("2026-01", []), // complete zero income!
      makeIncome("2026-02", [{ source: "Dividends", amount: "400.000000" }]),
      // 2026-03 has NO income loaded
      // 2026-04 has ONLY income loaded (no spending)
      makeIncome("2026-04", [{ source: "Dividends", amount: "300.000000" }]),
    ];
    const spending = [
      makeSpending("2026-01", "1600.000000"),
      makeSpending("2026-02", "1400.000000"),
      makeSpending("2026-03", "1800.000000"),
      // 2026-04 has NO spending loaded
    ];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-01", "2026-02"]),
      "2026-06",
    );

    // 2026-01: zero income IS loaded -> From savings 1600
    const jan = model.months.find((m) => m.month === "2026-01")!;
    expect(jan.hasIncome).toBe(true);
    expect(jan.hasSpending).toBe(true);
    expect(jan.incomeTotal).toBe("0.000000");
    expect(jan.netAll?.kind).toBe("from_savings");
    expect(jan.netAll?.magnitude).toBe("1600.000000");

    // 2026-03: missing income -> NEVER treated as 0, NO difference
    const mar = model.months.find((m) => m.month === "2026-03")!;
    expect(mar.hasIncome).toBe(false);
    expect(mar.hasSpending).toBe(true);
    expect(mar.incomeTotal).toBeNull();
    expect(mar.netAll).toBeNull();
    expect(mar.netRegularOnly).toBeNull();

    // 2026-04: missing spending -> NO difference, income still shown
    const apr = model.months.find((m) => m.month === "2026-04")!;
    expect(apr.hasIncome).toBe(true);
    expect(apr.hasSpending).toBe(false);
    expect(apr.spendingTotal).toBeNull();
    expect(apr.incomeTotal).toBe("300.000000");
    expect(apr.netAll).toBeNull();
    expect(apr.sources).toHaveLength(1);

    // Average uses ONLY 2026-01 and 2026-02 (both complete & paired, including zero-income 2026-01)
    expect(model.average!.monthsUsed).toEqual(["2026-01", "2026-02"]);
    expect(model.average!.incomeTotal).toBe("200.000000");
    expect(model.average!.spendingTotal).toBe("1500.000000");
    expect(model.average!.netAll.kind).toBe("from_savings");
    expect(model.average!.netAll.magnitude).toBe("1300.000000");
  });

  it("marks current calendar month as partial even if both records have isComplete=true", () => {
    const income = [
      makeIncome("2026-04", [{ source: "Benefit", amount: "1000.000000" }]),
    ];
    const spending = [makeSpending("2026-04", "1200.000000")];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway([], { status: "NO_USABLE_MONTHS", allSpending: null }),
      "2026-04",
    );
    expect(model.months[0].isPartial).toBe(true);
    expect(model.average).toBeNull();
    expect(model.defaultSelection).toBe("2026-04");
  });

  it("never subtracts, averages, or compares different currencies across or within months", () => {
    // Case 1: different currencies within a single month
    const mismatchModel = buildCashFlowModel(
      [
        makeIncome("2026-01", [{ source: "Dividends", amount: "1000.000000" }], {
          currency: "USD",
        }),
      ],
      [makeSpending("2026-01", "800.000000", { currency: "EUR" })],
      makeRunway(["2026-01"]),
      "2026-05",
    );
    expect(mismatchModel.hasMultipleCurrencies).toBe(true);
    expect(mismatchModel.months[0].hasCurrencyMismatch).toBe(true);
    expect(mismatchModel.months[0].netAll).toBeNull();
    expect(mismatchModel.months[0].netRegularOnly).toBeNull();
    expect(mismatchModel.average).toBeNull();
    // Both bars scaled independently to 100 in their own currency
    expect(mismatchModel.months[0].incomeDraw).toBeCloseTo(100, 5);
    expect(mismatchModel.months[0].spendingDraw).toBeCloseTo(100, 5);

    // Case 2: complete paired months in different currencies -> never averaged
    const crossMonthModel = buildCashFlowModel(
      [
        makeIncome("2026-01", [{ source: "Benefit", amount: "1000.000000" }], {
          currency: "EUR",
        }),
        makeIncome("2026-02", [{ source: "Benefit", amount: "2000.000000" }], {
          currency: "CHF",
        }),
      ],
      [
        makeSpending("2026-01", "1500.000000", { currency: "EUR" }),
        makeSpending("2026-02", "2500.000000", { currency: "CHF" }),
      ],
      makeRunway(["2026-01", "2026-02"]),
      "2026-05",
    );
    expect(crossMonthModel.hasMultipleCurrencies).toBe(true);
    expect(crossMonthModel.average).toBeNull();
    // Individual same-currency months still compute their own difference in their own currency
    expect(crossMonthModel.months[0].netAll?.currency).toBe("EUR");
    expect(crossMonthModel.months[0].netAll?.magnitude).toBe("500.000000");
    expect(crossMonthModel.months[1].netAll?.currency).toBe("CHF");
    expect(crossMonthModel.months[1].netAll?.magnitude).toBe("500.000000");
  });

  it("uses the exact same months as cash runway so average spending matches everywhere", () => {
    // 4 complete months exist, but cash runway uses only the 3 newest (Jan-Mar 2026)
    const income = [
      makeIncome("2025-12", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome("2026-01", [{ source: "Benefit", amount: "1200.000000" }]),
      makeIncome("2026-02", [{ source: "Benefit", amount: "1200.000000" }]),
      makeIncome("2026-03", [{ source: "Benefit", amount: "1200.000000" }]),
    ];
    const spending = [
      makeSpending("2025-12", "3405.000000"), // would drag 4-month avg to 3960
      makeSpending("2026-01", "4145.000000"),
      makeSpending("2026-02", "4145.000000"),
      makeSpending("2026-03", "4145.000000"),
    ];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-01", "2026-02", "2026-03"], {
        allSpending: {
          averageMonthlySpending: "4145.000000",
          runwayMonths: 11,
          runwayYears: 0,
          runwayRemainingMonths: 11,
          exactMonths: "11.580000",
        },
      }),
      "2026-05",
    );

    expect(model.defaultSelection).toBe("average");
    expect(model.averageUnavailableReason).toBeNull();
    expect(model.average?.monthsUsed).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(model.average?.spendingTotal).toBe("4145.000000");
    expect(model.average?.incomeTotal).toBe("1200.000000");
  });

  it("omits average, explains what is missing, and opens on the newest month when income is missing for a runway month", () => {
    const income = [
      // 2026-01 missing income even though runway uses 2026-01..2026-03
      makeIncome("2026-02", [{ source: "Benefit", amount: "1200.000000" }]),
      makeIncome("2026-03", [{ source: "Benefit", amount: "1200.000000" }]),
      makeIncome(
        "2026-04",
        [{ source: "Benefit", amount: "600.000000" }],
        { isComplete: false },
      ),
    ];
    const spending = [
      makeSpending("2026-01", "2000.000000"),
      makeSpending("2026-02", "2000.000000"),
      makeSpending("2026-03", "2000.000000"),
      makeSpending("2026-04", "800.000000", { isComplete: false }),
    ];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-01", "2026-02", "2026-03"]),
      "2026-05",
    );

    expect(model.average).toBeNull();
    expect(model.averageUnavailableReason).toContain("Jan 2026");
    expect(model.averageUnavailableReason).toMatch(/income/i);
    expect(model.defaultSelection).toBe("2026-04");
  });

  it("omits average, explains what is missing, and opens on the newest month when runway is unavailable or has fewer than 2 months", () => {
    const income = [
      makeIncome("2026-02", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome(
        "2026-03",
        [{ source: "Benefit", amount: "500.000000" }],
        { isComplete: false },
      ),
    ];
    const spending = [
      makeSpending("2026-02", "1500.000000"),
      makeSpending("2026-03", "700.000000", { isComplete: false }),
    ];

    const singleRunwayModel = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-02"]),
      "2026-05",
    );
    expect(singleRunwayModel.average).toBeNull();
    expect(singleRunwayModel.averageUnavailableReason).toBeTruthy();
    expect(singleRunwayModel.defaultSelection).toBe("2026-03");

    const missingRunwayModel = buildCashFlowModel(
      income,
      spending,
      undefined,
      "2026-05",
    );
    expect(missingRunwayModel.average).toBeNull();
    expect(missingRunwayModel.averageUnavailableReason).toMatch(/cash runway/i);
    expect(missingRunwayModel.defaultSelection).toBe("2026-03");

    const unavailableRunwayModel = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-01", "2026-02"], {
        status: "CASH_CONVERSION_UNAVAILABLE",
        allSpending: null,
      }),
      "2026-05",
    );
    expect(unavailableRunwayModel.average).toBeNull();
    expect(unavailableRunwayModel.averageUnavailableReason).toMatch(
      /cash runway/i,
    );
    expect(unavailableRunwayModel.defaultSelection).toBe("2026-03");
  });

  it("omits average when income for a runway month is marked partial", () => {
    const income = [
      makeIncome("2026-01", [{ source: "Benefit", amount: "1000.000000" }]),
      makeIncome(
        "2026-02",
        [{ source: "Benefit", amount: "1000.000000" }],
        { isComplete: false },
      ),
    ];
    const spending = [
      makeSpending("2026-01", "1500.000000"),
      makeSpending("2026-02", "1500.000000"),
    ];

    const model = buildCashFlowModel(
      income,
      spending,
      makeRunway(["2026-01", "2026-02"]),
      "2026-05",
    );

    expect(model.average).toBeNull();
    expect(model.averageUnavailableReason).toContain("Feb 2026");
    expect(model.averageUnavailableReason).toMatch(/partial/i);
    expect(model.defaultSelection).toBe("2026-02");
  });
});
