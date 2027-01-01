import { type MonthlyIncomeQuery } from "@/gql/types";

import {
  absBigInt,
  type CashRunwayData,
  computeStackedDrawHeights,
  divideExact,
  formatExactAmount,
  formatSpendingMonth,
  getCurrentCalendarMonth,
  isMonthPartial,
  microsToNumber,
  normalizeCategoryKey,
  parseExactAmount,
  type SpendingMonthData,
} from "./spending-model";

export const CASH_FLOW_MAX_MONTHS = 6;

export type IncomeMonthData = MonthlyIncomeQuery["monthlyIncome"][number];
export type CashFlowSelectionId = "average" | string;
export type CashFlowDifferenceKind = "from_savings" | "put_aside" | "even";
export type SpendingLoadStatus = "ready" | "loading" | "unavailable";

export interface CashFlowDifference {
  kind: CashFlowDifferenceKind;
  signedMicros: bigint;
  magnitudeMicros: bigint;
  magnitude: string;
  currency: string;
}

export interface CashFlowSourceItem {
  key: string;
  source: string;
  amountMicros: bigint;
  amount: string;
  isOccasional: boolean;
}

export interface CashFlowMonthIncome {
  currency: string;
  totalMicros: bigint;
  total: string;
  regularMicros: bigint;
  regular: string;
  occasionalMicros: bigint;
  occasional: string;
  sources: CashFlowSourceItem[];
}

export interface CashFlowMonthSpending {
  currency: string;
  totalMicros: bigint;
  total: string;
}

export interface CashFlowMonthNet {
  all: CashFlowDifference;
  regularOnly: CashFlowDifference;
}

export interface CashFlowMonthPoint {
  month: string;
  isPartial: boolean;
  income: CashFlowMonthIncome | null;
  spending: CashFlowMonthSpending | null;
  hasCurrencyMismatch: boolean;
  net: CashFlowMonthNet | null;
  regularDraw: number;
  occasionalDraw: number;
  incomeDraw: number;
  spendingDraw: number;
}

export interface CashFlowAverageSummary {
  monthsUsed: string[];
  currency: string;
  incomeTotal: string;
  regularIncome: string;
  occasionalIncome: string;
  spendingTotal: string;
  net: CashFlowMonthNet;
  sources: CashFlowSourceItem[];
}

export interface CashFlowModel {
  months: CashFlowMonthPoint[];
  hasMultipleCurrencies: boolean;
  hasAnyPartial: boolean;
  average: CashFlowAverageSummary | null;
  averageUnavailableReason: string | null;
  defaultSelection: CashFlowSelectionId;
  yMax: number;
}

function buildDifferenceFromSigned(
  signedMicros: bigint,
  currency: string,
): CashFlowDifference {
  const kind: CashFlowDifferenceKind =
    signedMicros < 0n
      ? "from_savings"
      : signedMicros > 0n
        ? "put_aside"
        : "even";
  const magnitudeMicros = absBigInt(signedMicros);
  return {
    kind,
    signedMicros,
    magnitudeMicros,
    magnitude: formatExactAmount(magnitudeMicros),
    currency,
  };
}

function sortSources(items: CashFlowSourceItem[]): CashFlowSourceItem[] {
  return [...items].sort((a, b) => {
    if (a.amountMicros !== b.amountMicros) {
      return b.amountMicros > a.amountMicros ? 1 : -1;
    }
    return a.source.localeCompare(b.source);
  });
}

function buildMonthIncome(income: IncomeMonthData): CashFlowMonthIncome {
  let regularMicros = 0n;
  let occasionalMicros = 0n;
  const mappedSources: CashFlowSourceItem[] = income.sources.map((src) => {
    const amt = parseExactAmount(src.amount);
    if (src.isOccasional) {
      occasionalMicros += amt;
    } else {
      regularMicros += amt;
    }
    return {
      key: `${normalizeCategoryKey(src.source)}::${src.isOccasional ? "occasional" : "regular"}`,
      source: src.source,
      amountMicros: amt,
      amount: formatExactAmount(amt),
      isOccasional: src.isOccasional,
    };
  });

  const totalMicros = parseExactAmount(income.total);
  return {
    currency: income.currency,
    totalMicros,
    total: formatExactAmount(totalMicros),
    regularMicros,
    regular: formatExactAmount(regularMicros),
    occasionalMicros,
    occasional: formatExactAmount(occasionalMicros),
    sources: sortSources(mappedSources),
  };
}

function buildMonthSpending(
  spending: SpendingMonthData,
): CashFlowMonthSpending {
  const totalMicros = parseExactAmount(spending.total);
  return {
    currency: spending.currency,
    totalMicros,
    total: formatExactAmount(totalMicros),
  };
}

function buildAverageSummary(
  pairedMonths: Array<{
    month: string;
    income: CashFlowMonthIncome;
    spending: CashFlowMonthSpending;
  }>,
  currency: string,
): CashFlowAverageSummary {
  const count = BigInt(pairedMonths.length);
  let sumIncomeMicros = 0n;
  let sumRegularMicros = 0n;
  let sumOccasionalMicros = 0n;
  let sumSpendingMicros = 0n;

  const sourceSumByKey = new Map<string, bigint>();
  const sourceMetaByKey = new Map<
    string,
    { source: string; isOccasional: boolean }
  >();

  // Walk newest-to-oldest for preferred source name spelling.
  for (let i = pairedMonths.length - 1; i >= 0; i -= 1) {
    const { income, spending } = pairedMonths[i];
    sumIncomeMicros += income.totalMicros;
    sumRegularMicros += income.regularMicros;
    sumOccasionalMicros += income.occasionalMicros;
    sumSpendingMicros += spending.totalMicros;

    for (const src of income.sources) {
      if (!sourceMetaByKey.has(src.key)) {
        sourceMetaByKey.set(src.key, {
          source: src.source,
          isOccasional: src.isOccasional,
        });
      }
      sourceSumByKey.set(
        src.key,
        (sourceSumByKey.get(src.key) ?? 0n) + src.amountMicros,
      );
    }
  }

  const averagedSources = sortSources(
    [...sourceSumByKey.entries()].map(([key, sumMicros]) => {
      const meta = sourceMetaByKey.get(key)!;
      const amountMicros = divideExact(sumMicros, count);
      return {
        key,
        source: meta.source,
        amountMicros,
        amount: formatExactAmount(amountMicros),
        isOccasional: meta.isOccasional,
      };
    }),
  );

  return {
    monthsUsed: pairedMonths.map((m) => m.month),
    currency,
    incomeTotal: formatExactAmount(divideExact(sumIncomeMicros, count)),
    regularIncome: formatExactAmount(divideExact(sumRegularMicros, count)),
    occasionalIncome: formatExactAmount(divideExact(sumOccasionalMicros, count)),
    spendingTotal: formatExactAmount(divideExact(sumSpendingMicros, count)),
    net: {
      all: buildDifferenceFromSigned(
        divideExact(sumIncomeMicros - sumSpendingMicros, count),
        currency,
      ),
      regularOnly: buildDifferenceFromSigned(
        divideExact(sumRegularMicros - sumSpendingMicros, count),
        currency,
      ),
    },
    sources: averagedSources,
  };
}

function buildAverageForRunwayMonths(
  runway: CashRunwayData | undefined,
  incomeByMonth: Map<string, IncomeMonthData>,
  spendingByMonth: Map<string, SpendingMonthData>,
  currentCalendarMonth: string,
  spendingStatus: SpendingLoadStatus,
): { average: CashFlowAverageSummary | null; reason: string | null } {
  if (spendingStatus === "loading") {
    return {
      average: null,
      reason: "Average unavailable: loading monthly spending…",
    };
  }

  if (spendingStatus === "unavailable") {
    return {
      average: null,
      reason: "Average unavailable: monthly spending could not be loaded.",
    };
  }

  if (!runway || runway.status !== "OK" || !runway.allSpending) {
    return {
      average: null,
      reason: "Average unavailable: cash runway is not available.",
    };
  }

  if (runway.monthsUsed.length < 2) {
    return {
      average: null,
      reason: "Average needs at least 2 complete months.",
    };
  }

  const runwayMonths = [...runway.monthsUsed].sort((a, b) =>
    a.localeCompare(b),
  );
  const missingIncome = runwayMonths.filter((m) => !incomeByMonth.has(m));
  const missingSpending = runwayMonths.filter((m) => !spendingByMonth.has(m));

  if (missingIncome.length > 0 && missingSpending.length > 0) {
    const sameMissing =
      missingIncome.length === missingSpending.length &&
      missingIncome.every((m, idx) => m === missingSpending[idx]);
    return {
      average: null,
      reason: sameMissing
        ? `Average unavailable: income and spending not loaded for ${missingIncome.map(formatSpendingMonth).join(", ")}.`
        : `Average unavailable: income not loaded for ${missingIncome.map(formatSpendingMonth).join(", ")}; spending not loaded for ${missingSpending.map(formatSpendingMonth).join(", ")}.`,
    };
  }

  if (missingIncome.length > 0) {
    return {
      average: null,
      reason: `Average unavailable: income not loaded for ${missingIncome.map(formatSpendingMonth).join(", ")}.`,
    };
  }

  if (missingSpending.length > 0) {
    return {
      average: null,
      reason: `Average unavailable: spending not loaded for ${missingSpending.map(formatSpendingMonth).join(", ")}.`,
    };
  }

  const partialMonths = runwayMonths.filter(
    (m) =>
      isMonthPartial(incomeByMonth.get(m)!, currentCalendarMonth) ||
      isMonthPartial(spendingByMonth.get(m)!, currentCalendarMonth),
  );
  if (partialMonths.length > 0) {
    return {
      average: null,
      reason: `Average unavailable: ${partialMonths.map(formatSpendingMonth).join(", ")} ${partialMonths.length === 1 ? "is" : "are"} partial.`,
    };
  }

  const currency = runway.displayCurrency;
  const pairedMonths = runwayMonths.map((month) => ({
    month,
    income: buildMonthIncome(incomeByMonth.get(month)!),
    spending: buildMonthSpending(spendingByMonth.get(month)!),
  }));

  if (
    pairedMonths.some(
      (m) => m.income.currency !== currency || m.spending.currency !== currency,
    )
  ) {
    return {
      average: null,
      reason:
        "Average unavailable: currencies do not match across the runway months.",
    };
  }

  return {
    average: buildAverageSummary(pairedMonths, currency),
    reason: null,
  };
}

export function buildCashFlowModel(
  incomeMonths: IncomeMonthData[],
  spendingMonths: SpendingMonthData[],
  runway: CashRunwayData | undefined,
  currentCalendarMonth: string = getCurrentCalendarMonth(),
  options: { spendingStatus?: SpendingLoadStatus } = {},
): CashFlowModel {
  const incomeByMonth = new Map(incomeMonths.map((m) => [m.month, m]));
  const spendingByMonth = new Map(spendingMonths.map((m) => [m.month, m]));

  const allMonthKeys = Array.from(
    new Set([...incomeByMonth.keys(), ...spendingByMonth.keys()]),
  )
    .sort((a, b) => b.localeCompare(a))
    .slice(0, CASH_FLOW_MAX_MONTHS)
    .reverse();

  const currenciesSeen = new Set<string>();
  const points: CashFlowMonthPoint[] = allMonthKeys.map((monthKey) => {
    const rawIncome = incomeByMonth.get(monthKey);
    const rawSpending = spendingByMonth.get(monthKey);

    const isPartial =
      (rawIncome !== undefined &&
        isMonthPartial(rawIncome, currentCalendarMonth)) ||
      (rawSpending !== undefined &&
        isMonthPartial(rawSpending, currentCalendarMonth));

    const income = rawIncome ? buildMonthIncome(rawIncome) : null;
    const spending = rawSpending ? buildMonthSpending(rawSpending) : null;
    if (income) currenciesSeen.add(income.currency);
    if (spending) currenciesSeen.add(spending.currency);

    const incomeDrawResult = income
      ? computeStackedDrawHeights(
          income.regularMicros,
          income.occasionalMicros,
          income.totalMicros,
        )
      : { base: 0, extra: 0, total: 0 };

    const spendingDraw =
      spending && spending.totalMicros > 0n
        ? microsToNumber(spending.totalMicros)
        : 0;

    const hasCurrencyMismatch =
      income !== null &&
      spending !== null &&
      income.currency !== spending.currency;

    const net: CashFlowMonthNet | null =
      income !== null && spending !== null && !hasCurrencyMismatch
        ? {
            all: buildDifferenceFromSigned(
              income.totalMicros - spending.totalMicros,
              income.currency,
            ),
            regularOnly: buildDifferenceFromSigned(
              income.regularMicros - spending.totalMicros,
              income.currency,
            ),
          }
        : null;

    return {
      month: monthKey,
      isPartial,
      income,
      spending,
      hasCurrencyMismatch,
      net,
      regularDraw: incomeDrawResult.base,
      occasionalDraw: incomeDrawResult.extra,
      incomeDraw: incomeDrawResult.total,
      spendingDraw,
    };
  });

  const hasMultipleCurrencies = currenciesSeen.size > 1;
  if (hasMultipleCurrencies) {
    const maxDrawByCurrency = new Map<string, number>();
    for (const point of points) {
      if (point.income) {
        const prev = maxDrawByCurrency.get(point.income.currency) ?? 0;
        maxDrawByCurrency.set(
          point.income.currency,
          Math.max(prev, point.incomeDraw),
        );
      }
      if (point.spending) {
        const prev = maxDrawByCurrency.get(point.spending.currency) ?? 0;
        maxDrawByCurrency.set(
          point.spending.currency,
          Math.max(prev, point.spendingDraw),
        );
      }
    }

    for (const point of points) {
      if (point.income) {
        const maxVal = maxDrawByCurrency.get(point.income.currency) ?? 0;
        const scale = maxVal > 0 ? 100 / maxVal : 0;
        point.regularDraw *= scale;
        point.occasionalDraw *= scale;
        point.incomeDraw *= scale;
      }
      if (point.spending) {
        const maxVal = maxDrawByCurrency.get(point.spending.currency) ?? 0;
        const scale = maxVal > 0 ? 100 / maxVal : 0;
        point.spendingDraw *= scale;
      }
    }
  }

  const { average, reason: averageUnavailableReason } =
    buildAverageForRunwayMonths(
      runway,
      incomeByMonth,
      spendingByMonth,
      currentCalendarMonth,
      options.spendingStatus ?? "ready",
    );

  const defaultSelection: CashFlowSelectionId = average
    ? "average"
    : (points[points.length - 1]?.month ?? "");

  const maxBar = points.reduce(
    (max, p) => Math.max(max, p.incomeDraw, p.spendingDraw),
    0,
  );
  const yMax = hasMultipleCurrencies
    ? 118
    : maxBar > 0
      ? maxBar * 1.18
      : 100;

  return {
    months: points,
    hasMultipleCurrencies,
    hasAnyPartial: points.some((p) => p.isPartial),
    average,
    averageUnavailableReason,
    defaultSelection,
    yMax,
  };
}
