import { describe, expect, it } from "vitest";

import {
  SMALLER_CATEGORIES_COLOR,
  SPENDING_CATEGORY_COLORS,
  TREND_EXCEPTIONAL_COLOR,
  TREND_ORDINARY_COLOR,
} from "@/lib/colors";

import {
  buildCategoryColorMap,
  buildSpendingModel,
  type CashRunwayData,
  divideExact,
  formatExactAmount,
  formatSpendingMonth,
  formatSpendingMonthShort,
  parseExactAmount,
  type SpendingMonthData,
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
    ...overrides,
  };
}

describe("exact decimal helpers", () => {
  it("parses and formats exact 6-decimal fixed-point amounts without float drift", () => {
    const a = parseExactAmount("0.100000");
    const b = parseExactAmount("0.200000");
    expect(formatExactAmount(a + b)).toBe("0.300000");

    expect(parseExactAmount("-150.75")).toBe(-150_750_000n);
    expect(formatExactAmount(-150_750_000n)).toBe("-150.750000");
    expect(formatExactAmount(-500n)).toBe("-0.000500");
    expect(parseExactAmount("0")).toBe(0n);
    expect(formatExactAmount(0n)).toBe("0.000000");
  });

  it("divides with MidpointAwayFromZero rounding matching the backend", () => {
    // 10 / 3 = 3.333333...
    expect(formatExactAmount(divideExact(10_000_000n, 3n))).toBe("3.333333");
    // 20 / 3 = 6.666666... -> rounds up at 6th decimal
    expect(formatExactAmount(divideExact(20_000_000n, 3n))).toBe("6.666667");
    // Exact half: 1 / 2 = 0.5 -> rounds away from zero
    expect(divideExact(1n, 2n)).toBe(1n);
    expect(divideExact(-1n, 2n)).toBe(-1n);
    // Negative repeating
    expect(formatExactAmount(divideExact(-20_000_000n, 3n))).toBe("-6.666667");
  });
});

describe("buildCategoryColorMap", () => {
  it("assigns the same colour to case variants and gives distinct colours to the largest categories", () => {
    const months = [
      makeMonth("2026-03", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Food", "400.000000"),
        makeCategory("Transport", "200.000000"),
      ]),
      makeMonth("2026-02", [
        makeCategory("HOUSING", "1000.000000"),
        makeCategory("food", "350.000000"),
      ]),
    ];

    const colors = buildCategoryColorMap(months);
    expect(colors.get("housing")).toBe(SPENDING_CATEGORY_COLORS[0]);
    expect(colors.get("food")).toBe(SPENDING_CATEGORY_COLORS[1]);
    expect(colors.get("transport")).toBe(SPENDING_CATEGORY_COLORS[2]);
    // Never assigns the neutral grey reserved for Smaller categories
    for (const color of colors.values()) {
      expect(color).not.toBe(SMALLER_CATEGORIES_COLOR);
    }
  });

  it("uses distinct trend colors that no category or Smaller categories uses", () => {
    expect(TREND_ORDINARY_COLOR).not.toBe(TREND_EXCEPTIONAL_COLOR);
    expect(SPENDING_CATEGORY_COLORS).not.toContain(TREND_ORDINARY_COLOR);
    expect(SPENDING_CATEGORY_COLORS).not.toContain(TREND_EXCEPTIONAL_COLOR);
    expect(TREND_ORDINARY_COLOR).not.toBe(SMALLER_CATEGORIES_COLOR);
    expect(TREND_EXCEPTIONAL_COLOR).not.toBe(SMALLER_CATEGORIES_COLOR);
  });
});

describe("spending month formatting", () => {
  it("formats YYYY-MM as Mon YYYY everywhere and omits repeated year for column ticks", () => {
    expect(formatSpendingMonth("2026-01")).toBe("Jan 2026");
    expect(formatSpendingMonth("2026-11")).toBe("Nov 2026");
    expect(formatSpendingMonth("2025-12")).toBe("Dec 2025");

    expect(formatSpendingMonthShort("2025-11")).toBe("Nov 2025");
    expect(formatSpendingMonthShort("2025-12", "2025-11")).toBe("Dec");
    expect(formatSpendingMonthShort("2026-01", "2025-12")).toBe("Jan 2026");
    expect(formatSpendingMonthShort("2026-02", "2026-01")).toBe("Feb");
  });
});

describe("buildSpendingModel - trend (Part A)", () => {
  it("keeps at most 6 newest months ordered oldest-left to newest-right and splits ordinary vs exceptional exactly", () => {
    const provided = [
      makeMonth("2026-07", [makeCategory("Housing", "1000.000000")]),
      makeMonth("2026-06", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Taxes", "500.250000", true),
      ]),
      makeMonth("2026-05", [makeCategory("Housing", "900.100000")]),
      makeMonth("2026-04", [makeCategory("Housing", "850.000000")]),
      makeMonth("2026-03", [makeCategory("Housing", "800.000000")]),
      makeMonth("2026-02", [makeCategory("Housing", "750.000000")]),
      makeMonth("2026-01", [makeCategory("Housing", "700.000000")]),
    ];

    const model = buildSpendingModel(provided, undefined, "2026-08");
    expect(model.trend.months.map((m) => m.month)).toEqual([
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
    ]);

    const june = model.trend.months.find((m) => m.month === "2026-06")!;
    expect(june.ordinary).toBe("1000.000000");
    expect(june.exceptional).toBe("500.250000");
    expect(june.total).toBe("1500.250000");
    expect(june.ordinaryDraw).toBe(1000);
    expect(june.exceptionalDraw).toBe(500.25);
  });

  it("marks incomplete months and the current calendar month as partial", () => {
    const provided = [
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

    const model = buildSpendingModel(provided, undefined, "2026-06");
    const byMonth = new Map(model.trend.months.map((m) => [m.month, m]));
    expect(byMonth.get("2026-06")?.isPartial).toBe(true);
    expect(byMonth.get("2026-05")?.isPartial).toBe(true);
    expect(byMonth.get("2026-04")?.isPartial).toBe(false);
    expect(model.trend.hasAnyPartial).toBe(true);
  });

  it("includes the cash runway average line only when available and in the same currency", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Living", "4000.000000")]),
      makeMonth("2026-02", [makeCategory("Living", "3000.000000")]),
      makeMonth("2026-01", [makeCategory("Living", "2000.000000")]),
    ];

    const withRunway = buildSpendingModel(months, makeRunway(), "2026-04");
    expect(withRunway.trend.averageLine).toEqual({
      amount: "3000.000000",
      amountMicros: 3_000_000_000n,
      drawValue: 3000,
      currency: "EUR",
    });

    const withoutRunway = buildSpendingModel(months, undefined, "2026-04");
    expect(withoutRunway.trend.averageLine).toBeNull();

    const differentCurrencyRunway = buildSpendingModel(
      months,
      makeRunway({ displayCurrency: "USD" }),
      "2026-04",
    );
    expect(differentCurrencyRunway.trend.averageLine).toBeNull();
  });

  it("clamps zero/negative months safely for drawing while preserving exact negative totals", () => {
    const months = [
      makeMonth("2026-03", [
        makeCategory("Ordinary", "500.000000", false),
        makeCategory("Refund", "-100.000000", true),
      ]),
      makeMonth("2026-02", [makeCategory("Travel", "-80.000000", false)]),
      makeMonth("2026-01", [makeCategory("Misc", "0.000000", false)]),
    ];

    const model = buildSpendingModel(months, undefined, "2026-04");
    const [jan, feb, mar] = model.trend.months;

    expect(jan.total).toBe("0.000000");
    expect(jan.ordinaryDraw).toBe(0);
    expect(jan.exceptionalDraw).toBe(0);

    expect(feb.total).toBe("-80.000000");
    expect(feb.ordinaryDraw).toBe(0);
    expect(feb.exceptionalDraw).toBe(0);

    expect(mar.total).toBe("400.000000");
    expect(mar.ordinary).toBe("500.000000");
    expect(mar.exceptional).toBe("-100.000000");
    expect(mar.ordinaryDraw).toBe(400);
    expect(mar.exceptionalDraw).toBe(0);
  });
});

describe("buildSpendingModel - breakdown (Part B)", () => {
  it("opens on the average of complete months used by cash runway and sums categories exactly", () => {
    const months = [
      makeMonth("2026-03", [
        makeCategory("Living", "2500.000000"),
        makeCategory("Taxes", "1500.000000", true),
      ]),
      makeMonth("2026-02", [makeCategory("Living", "3000.000000")]),
      makeMonth("2026-01", [makeCategory("Living", "2000.000000")]),
    ];

    const model = buildSpendingModel(months, makeRunway(), "2026-04");
    expect(model.defaultPeriod).toBe("average");
    expect(model.averagedMonthKeys).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(model.periodOptions.map((p) => [p.id, p.label])).toEqual([
      ["average", "Average (3 mo)"],
      ["2026-01", "Jan 2026"],
      ["2026-02", "Feb 2026"],
      ["2026-03", "Mar 2026"],
    ]);

    const avg = model.getPeriodBreakdown("average");
    expect(avg.subtitle).toBe("Jan 2026, Feb 2026, Mar 2026");
    expect(avg.total).toBe("3000.000000");
    expect(avg.topItems.map((i) => [i.category, i.amount, i.isExceptional])).toEqual([
      ["Living", "2500.000000", false],
      ["Taxes", "500.000000", true],
    ]);
    // Sum of list items matches total
    const listSum = avg.topItems.reduce((s, i) => s + i.amountMicros, 0n);
    expect(listSum).toBe(avg.totalMicros);
    // Average period shows no comparison deltas
    expect(avg.topItems.every((i) => i.deltaMicros === null)).toBe(true);
  });

  it("still computes the average period when cash runway fails to load", () => {
    const months = [
      makeMonth("2026-04", [makeCategory("Living", "999.000000")], {
        isComplete: true,
      }), // current month -> excluded from average
      makeMonth("2026-03", [makeCategory("Living", "3000.000000")]),
      makeMonth("2026-02", [makeCategory("Living", "2000.000000")]),
    ];

    const model = buildSpendingModel(months, undefined, "2026-04");
    expect(model.defaultPeriod).toBe("average");
    expect(model.averagedMonthKeys).toEqual(["2026-02", "2026-03"]);
    expect(model.getPeriodBreakdown("average").total).toBe("2500.000000");
  });

  it("omits the average option and opens on the newest month when not all runway months are loaded", () => {
    const months = [
      makeMonth("2026-04", [makeCategory("Living", "1600.000000")], {
        isComplete: false,
      }),
      makeMonth("2026-03", [makeCategory("Living", "1450.000000")]),
      makeMonth("2026-02", [makeCategory("Living", "1300.000000")]),
    ];

    const model = buildSpendingModel(
      months,
      makeRunway({
        monthsUsed: ["2026-01", "2026-02", "2026-03"],
        allSpending: {
          averageMonthlySpending: "2400.000000",
          runwayMonths: 20,
          runwayYears: 1,
          runwayRemainingMonths: 8,
          exactMonths: "20.000000",
        },
      }),
      "2026-05",
    );

    expect(model.periodOptions.some((p) => p.isAverage)).toBe(false);
    expect(model.averagedMonthKeys).toEqual([]);
    expect(model.defaultPeriod).toBe("2026-04");
    expect(model.getPeriodBreakdown("2026-04").title).toBe("Apr 2026");
  });

  it("omits the average option when runway average is in a different currency than loaded months", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Living", "1000.000000")], {
        currency: "CHF",
      }),
      makeMonth("2026-02", [makeCategory("Living", "1000.000000")], {
        currency: "CHF",
      }),
    ];

    const model = buildSpendingModel(
      months,
      makeRunway({
        displayCurrency: "EUR",
        monthsUsed: ["2026-02", "2026-03"],
      }),
      "2026-04",
    );

    expect(model.periodOptions.some((p) => p.isAverage)).toBe(false);
    expect(model.defaultPeriod).toBe("2026-03");
  });

  it("shows a single leftover category (7th) by its own name and groups 2+ leftovers into Smaller categories", () => {
    const sevenCats = [
      makeCategory("Cat1", "700.000000"),
      makeCategory("Cat2", "600.000000"),
      makeCategory("Cat3", "500.000000"),
      makeCategory("Cat4", "400.000000"),
      makeCategory("Cat5", "300.000000"),
      makeCategory("Cat6", "200.000000"),
      makeCategory("Cat7", "100.000000"),
    ];
    const model7 = buildSpendingModel(
      [makeMonth("2026-03", sevenCats)],
      undefined,
      "2026-04",
    );
    const b7 = model7.getPeriodBreakdown("2026-03");
    expect(b7.topItems).toHaveLength(7);
    expect(b7.smallerGroup).toBeNull();
    expect(b7.donutSlices).toHaveLength(7);
    expect(b7.donutSlices[6].label).toBe("Cat7");

    const eightCats = [...sevenCats, makeCategory("Cat8", "50.000000")];
    const model8 = buildSpendingModel(
      [makeMonth("2026-03", eightCats)],
      undefined,
      "2026-04",
    );
    const b8 = model8.getPeriodBreakdown("2026-03");
    expect(b8.topItems).toHaveLength(6);
    expect(b8.smallerGroup).not.toBeNull();
    expect(b8.smallerGroup!.label).toBe("Smaller categories");
    expect(b8.smallerGroup!.color).toBe(SMALLER_CATEGORIES_COLOR);
    expect(b8.smallerGroup!.amount).toBe("150.000000");
    expect(b8.smallerGroup!.items.map((i) => i.category)).toEqual([
      "Cat7",
      "Cat8",
    ]);
    expect(b8.donutSlices).toHaveLength(7);
    expect(b8.donutSlices[6].label).toBe("Smaller categories");
    expect(b8.donutSlices[6].color).toBe(SMALLER_CATEGORIES_COLOR);

    const exactSum =
      b8.topItems.reduce((s, i) => s + i.amountMicros, 0n) +
      b8.smallerGroup!.amountMicros;
    expect(exactSum).toBe(b8.totalMicros);
  });

  it("handles negative categories without donut slices and avoids misleading shares", () => {
    const months = [
      makeMonth("2026-03", [
        makeCategory("Groceries", "300.000000"),
        makeCategory("Dining", "100.000000"),
        makeCategory("Travel", "-150.000000"),
      ]),
      makeMonth("2026-02", [makeCategory("Travel", "-80.000000")]),
    ];

    const model = buildSpendingModel(months, undefined, "2026-04");

    const mar = model.getPeriodBreakdown("2026-03");
    expect(mar.total).toBe("250.000000");
    expect(mar.hasNegativeCategories).toBe(true);
    expect(mar.sharesBasis).toBe("positive_only");
    expect(mar.donutSlices.map((s) => s.label)).toEqual([
      "Groceries",
      "Dining",
    ]);
    // Positive shares are of positive spending (400), never 120%
    expect(mar.topItems[0].sharePct).toBeCloseTo(75, 5);
    expect(mar.topItems[1].sharePct).toBeCloseTo(25, 5);
    expect(mar.nonPositiveItems).toHaveLength(1);
    expect(mar.nonPositiveItems[0].amount).toBe("-150.000000");
    expect(mar.nonPositiveItems[0].sharePct).toBeNull();

    // All-negative month has no donut slices and omits shares
    const feb = model.getPeriodBreakdown("2026-02");
    expect(feb.total).toBe("-80.000000");
    expect(feb.sharesBasis).toBe("none");
    expect(feb.donutSlices).toEqual([]);
    expect(feb.nonPositiveItems[0].sharePct).toBeNull();
  });

  it("computes category deltas vs other complete months shown, hiding diffs under 10 and omitting on partial months", () => {
    const months = [
      makeMonth(
        "2026-05",
        [makeCategory("Groceries", "900.000000")],
        { isComplete: false }, // partial -> excluded from baseline AND shows no deltas
      ),
      makeMonth("2026-04", [
        makeCategory("Housing", "1005.000000"), // avg(1000, 1000) = 1000 -> +5 (< 10 -> hidden)
        makeCategory("Groceries", "450.000000"), // avg(300, 320) = 310 -> +140 (shown)
        makeCategory("Dining", "100.000000"), // avg(110, 110) = 110 -> -10 (exactly 10 -> shown)
        makeCategory("Health", "50.000000"), // absent in other months -> avg 0 -> +50 (shown)
      ]),
      makeMonth("2026-03", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Groceries", "320.000000"),
        makeCategory("Dining", "110.000000"),
      ]),
      makeMonth("2026-02", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Groceries", "300.000000"),
        makeCategory("Dining", "110.000000"),
      ]),
    ];

    const model = buildSpendingModel(months, undefined, "2026-06");

    const apr = model.getPeriodBreakdown("2026-04");
    expect(apr.comparisonMonthCount).toBe(2);
    const byName = new Map(apr.topItems.map((i) => [i.category, i]));
    expect(byName.get("Housing")?.delta).toBeNull();
    expect(byName.get("Groceries")?.delta).toBe("140.000000");
    expect(byName.get("Dining")?.delta).toBe("-10.000000");
    expect(byName.get("Health")?.delta).toBe("50.000000");

    // Partial month shows no comparisons
    const may = model.getPeriodBreakdown("2026-05");
    expect(may.isPartial).toBe(true);
    expect(may.comparisonMonthCount).toBe(0);
    expect(may.topItems[0].delta).toBeNull();
  });

  it("lists categories absent from a complete month with zero amount and delta after other items when their baseline average is relevant", () => {
    const months = [
      makeMonth("2026-04", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Refund", "-50.000000"),
      ]),
      makeMonth("2026-03", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Travel", "600.000000", true),
        makeCategory("Clothing", "120.000000"),
        makeCategory("Coffee", "8.000000"), // avg 4 -> below threshold 10
      ]),
      makeMonth("2026-02", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Travel", "400.000000", true),
        makeCategory("Clothing", "80.000000"),
      ]),
    ];

    const model = buildSpendingModel(months, undefined, "2026-05");
    const apr = model.getPeriodBreakdown("2026-04");

    // Positive categories and donut slices are unaffected
    expect(apr.topItems.map((i) => i.category)).toEqual(["Housing"]);
    expect(apr.donutSlices.map((s) => s.label)).toEqual(["Housing"]);

    // Negative present category comes before zero-spend absent categories,
    // which are ordered by largest absolute saving; sub-threshold Coffee is omitted.
    expect(
      apr.nonPositiveItems.map((i) => [
        i.category,
        i.amount,
        i.delta,
        i.isExceptional,
        i.sharePct,
      ]),
    ).toEqual([
      ["Refund", "-50.000000", "-50.000000", false, null],
      ["Travel", "0.000000", "-500.000000", true, null],
      ["Clothing", "0.000000", "-100.000000", false, null],
    ]);

    // Total and exact sum remain unchanged
    const totalSum =
      apr.topItems.reduce((s, i) => s + i.amountMicros, 0n) +
      apr.nonPositiveItems.reduce((s, i) => s + i.amountMicros, 0n);
    expect(totalSum).toBe(apr.totalMicros);
  });

  it("does not add absent zero-spend categories to partial months or average breakdowns", () => {
    const months = [
      makeMonth("2026-04", [makeCategory("Housing", "1000.000000")], {
        isComplete: false,
      }),
      makeMonth("2026-03", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Travel", "600.000000"),
      ]),
      makeMonth("2026-02", [
        makeCategory("Housing", "1000.000000"),
        makeCategory("Travel", "400.000000"),
      ]),
    ];

    const model = buildSpendingModel(months, undefined, "2026-05");
    const apr = model.getPeriodBreakdown("2026-04");
    expect(apr.nonPositiveItems).toEqual([]);
  });

  it("never sums, averages, or compares months in different currencies", () => {
    const months = [
      makeMonth("2026-05", [makeCategory("Housing", "800.000000")], {
        currency: "CHF",
      }),
      makeMonth("2026-04", [makeCategory("Housing", "1000.000000")], {
        currency: "EUR",
      }),
    ];

    const model = buildSpendingModel(months, makeRunway(), "2026-06");
    expect(model.trend.hasMultipleCurrencies).toBe(true);
    expect(model.trend.averageLine).toBeNull();
    // Each currency's max month scales to 100 within its own currency
    expect(model.trend.months[0].totalDraw).toBe(100);
    expect(model.trend.months[1].totalDraw).toBe(100);
    // No cross-currency Average option
    expect(model.periodOptions.some((p) => p.isAverage)).toBe(false);
    expect(model.defaultPeriod).toBe("2026-05");
    // No cross-currency comparison delta
    expect(model.getPeriodBreakdown("2026-05").comparisonMonthCount).toBe(0);
    expect(model.getPeriodBreakdown("2026-05").topItems[0].delta).toBeNull();
    expect(model.getPeriodBreakdown("2026-04").comparisonMonthCount).toBe(0);
    expect(model.getPeriodBreakdown("2026-04").topItems[0].delta).toBeNull();
  });

  it("makes sense with a single stored month (opens directly on that month, no redundant average)", () => {
    const months = [
      makeMonth("2026-03", [makeCategory("Housing", "1800.000000")]),
    ];

    const model = buildSpendingModel(
      months,
      makeRunway({
        monthsUsed: ["2026-03"],
        allSpending: {
          averageMonthlySpending: "1800.000000",
          runwayMonths: 20,
          runwayYears: 1,
          runwayRemainingMonths: 8,
          exactMonths: "20.000000",
        },
      }),
      "2026-04",
    );

    expect(model.periodOptions.map((p) => p.id)).toEqual(["2026-03"]);
    expect(model.defaultPeriod).toBe("2026-03");
    const breakdown = model.getPeriodBreakdown("2026-03");
    expect(breakdown.total).toBe("1800.000000");
    expect(breakdown.comparisonMonthCount).toBe(0);
    expect(breakdown.topItems[0].delta).toBeNull();
  });

  it("merges case-variant categories in the average period and computes deltas for grouped smaller categories too", () => {
    const months = [
      makeMonth("2026-03", [
        makeCategory("Food", "400.000000"),
        makeCategory("Cat2", "350.000000"),
        makeCategory("Cat3", "300.000000"),
        makeCategory("Cat4", "250.000000"),
        makeCategory("Cat5", "200.000000"),
        makeCategory("Cat6", "150.000000"),
        makeCategory("Cat7", "100.000000"),
        makeCategory("Cat8", "60.000000"),
      ]),
      makeMonth("2026-02", [
        makeCategory("food", "300.000000"),
        makeCategory("Cat2", "350.000000"),
        makeCategory("Cat3", "300.000000"),
        makeCategory("Cat4", "250.000000"),
        makeCategory("Cat5", "200.000000"),
        makeCategory("Cat6", "150.000000"),
        makeCategory("Cat7", "80.000000"),
        makeCategory("Cat8", "55.000000"),
      ]),
    ];

    const model = buildSpendingModel(months, undefined, "2026-04");
    const avg = model.getPeriodBreakdown("average");
    const avgFood = avg.topItems.find((i) => i.key === "food")!;
    expect(avgFood.category).toBe("Food");
    expect(avgFood.amount).toBe("350.000000");

    const mar = model.getPeriodBreakdown("2026-03");
    expect(mar.topItems.find((i) => i.key === "food")?.delta).toBe("100.000000");
    // Grouped smaller categories also get exact deltas (>= 10 shown, < 10 hidden)
    const cat7 = mar.smallerGroup!.items.find((i) => i.category === "Cat7")!;
    const cat8 = mar.smallerGroup!.items.find((i) => i.category === "Cat8")!;
    expect(cat7.delta).toBe("20.000000");
    expect(cat8.delta).toBeNull();
  });
});
