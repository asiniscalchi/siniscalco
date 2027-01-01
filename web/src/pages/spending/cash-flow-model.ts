import { type MonthlyIncomeQuery } from "@/gql/types";

import {
  absBigInt,
  type CashRunwayData,
  DECIMAL_SCALE,
  divideExact,
  formatExactAmount,
  formatSpendingMonth,
  getCurrentCalendarMonth,
  isMonthPartial,
  normalizeCategoryKey,
  parseExactAmount,
  type SpendingMonthData,
} from "./spending-model";

export const CASH_FLOW_MAX_MONTHS = 6;
const SCALE_FACTOR_NUM = 10 ** DECIMAL_SCALE;

export type IncomeMonthData = MonthlyIncomeQuery["monthlyIncome"][number];
export type CashFlowSelectionId = "average" | string;
export type CashFlowDifferenceKind = "from_savings" | "put_aside" | "even";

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

export interface CashFlowMonthPoint {
  month: string;
  hasIncome: boolean;
  hasSpending: boolean;
  isPartial: boolean;
  incomeCurrency: string | null;
  spendingCurrency: string | null;
  hasCurrencyMismatch: boolean;
  incomeTotalMicros: bigint | null;
  incomeTotal: string | null;
  regularIncomeMicros: bigint | null;
  regularIncome: string | null;
  occasionalIncomeMicros: bigint | null;
  occasionalIncome: string | null;
  spendingTotalMicros: bigint | null;
  spendingTotal: string | null;
  netAll: CashFlowDifference | null;
  netRegularOnly: CashFlowDifference | null;
  sources: CashFlowSourceItem[];
  regularDraw: number;
  occasionalDraw: number;
  incomeDraw: number;
  spendingDraw: number;
}

export interface CashFlowAverageSummary {
  monthsUsed: string[];
  currency: string;
  incomeTotalMicros: bigint;
  incomeTotal: string;
  regularIncomeMicros: bigint;
  regularIncome: string;
  occasionalIncomeMicros: bigint;
  occasionalIncome: string;
  spendingTotalMicros: bigint;
  spendingTotal: string;
  netAll: CashFlowDifference;
  netRegularOnly: CashFlowDifference;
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

function microsToNumber(micros: bigint): number {
  return Number(micros) / SCALE_FACTOR_NUM;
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

function computeStackedIncomeDraw(
  regularMicros: bigint,
  occasionalMicros: bigint,
  totalMicros: bigint,
): { regular: number; occasional: number; total: number } {
  if (totalMicros <= 0n) {
    return { regular: 0, occasional: 0, total: 0 };
  }
  if (regularMicros >= 0n && occasionalMicros >= 0n) {
    const regular = microsToNumber(regularMicros);
    const occasional = microsToNumber(occasionalMicros);
    return { regular, occasional, total: regular + occasional };
  }
  const positiveTotal = microsToNumber(totalMicros);
  return regularMicros >= 0n
    ? { regular: positiveTotal, occasional: 0, total: positiveTotal }
    : { regular: 0, occasional: positiveTotal, total: positiveTotal };
}

function sortSources(items: CashFlowSourceItem[]): CashFlowSourceItem[] {
  return [...items].sort((a, b) => {
    if (a.amountMicros !== b.amountMicros) {
      return b.amountMicros > a.amountMicros ? 1 : -1;
    }
    return a.source.localeCompare(b.source);
  });
}

function buildAverageSummary(
  completePairedMonths: CashFlowMonthPoint[],
): CashFlowAverageSummary | null {
  if (completePairedMonths.length < 2) {
    return null;
  }

  const currency = completePairedMonths[0].incomeCurrency;
  if (
    currency === null ||
    !completePairedMonths.every(
      (m) => m.incomeCurrency === currency && m.spendingCurrency === currency,
    )
  ) {
    return null;
  }

  const count = BigInt(completePairedMonths.length);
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
  for (let i = completePairedMonths.length - 1; i >= 0; i -= 1) {
    const month = completePairedMonths[i];
    sumIncomeMicros += month.incomeTotalMicros!;
    sumRegularMicros += month.regularIncomeMicros!;
    sumOccasionalMicros += month.occasionalIncomeMicros!;
    sumSpendingMicros += month.spendingTotalMicros!;

    for (const src of month.sources) {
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

  const incomeTotalMicros = divideExact(sumIncomeMicros, count);
  const regularIncomeMicros = divideExact(sumRegularMicros, count);
  const occasionalIncomeMicros = divideExact(sumOccasionalMicros, count);
  const spendingTotalMicros = divideExact(sumSpendingMicros, count);
  const netAll = buildDifferenceFromSigned(
    divideExact(sumIncomeMicros - sumSpendingMicros, count),
    currency,
  );
  const netRegularOnly = buildDifferenceFromSigned(
    divideExact(sumRegularMicros - sumSpendingMicros, count),
    currency,
  );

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
    monthsUsed: completePairedMonths.map((m) => m.month),
    currency,
    incomeTotalMicros,
    incomeTotal: formatExactAmount(incomeTotalMicros),
    regularIncomeMicros,
    regularIncome: formatExactAmount(regularIncomeMicros),
    occasionalIncomeMicros,
    occasionalIncome: formatExactAmount(occasionalIncomeMicros),
    spendingTotalMicros,
    spendingTotal: formatExactAmount(spendingTotalMicros),
    netAll,
    netRegularOnly,
    sources: averagedSources,
  };
}

export type SpendingLoadStatus = "ready" | "loading" | "unavailable";

function buildAverageForRunwayMonths(
  runway: CashRunwayData | undefined,
  incomeByMonth: Map<string, IncomeMonthData>,
  spendingByMonth: Map<string, SpendingMonthData>,
  pointByMonth: Map<string, CashFlowMonthPoint>,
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
  const pairedPoints: CashFlowMonthPoint[] = [];
  for (const monthKey of runwayMonths) {
    const point = pointByMonth.get(monthKey);
    if (
      !point ||
      point.incomeCurrency !== currency ||
      point.spendingCurrency !== currency
    ) {
      return {
        average: null,
        reason:
          "Average unavailable: currencies do not match across the runway months.",
      };
    }
    pairedPoints.push(point);
  }

  return {
    average: buildAverageSummary(pairedPoints),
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
    const income = incomeByMonth.get(monthKey);
    const spending = spendingByMonth.get(monthKey);

    const hasIncome = income !== undefined;
    const hasSpending = spending !== undefined;
    const isPartial =
      monthKey >= currentCalendarMonth ||
      (income !== undefined && !income.isComplete) ||
      (spending !== undefined && !spending.isComplete);

    const incomeCurrency = income?.currency ?? null;
    const spendingCurrency = spending?.currency ?? null;
    if (incomeCurrency) currenciesSeen.add(incomeCurrency);
    if (spendingCurrency) currenciesSeen.add(spendingCurrency);

    const hasCurrencyMismatch =
      hasIncome && hasSpending && incomeCurrency !== spendingCurrency;

    let incomeTotalMicros: bigint | null = null;
    let regularIncomeMicros: bigint | null = null;
    let occasionalIncomeMicros: bigint | null = null;
    let sources: CashFlowSourceItem[] = [];
    let regularDraw = 0;
    let occasionalDraw = 0;
    let incomeDraw = 0;

    if (income) {
      let regSum = 0n;
      let occSum = 0n;
      const mappedSources: CashFlowSourceItem[] = income.sources.map((src) => {
        const amt = parseExactAmount(src.amount);
        if (src.isOccasional) {
          occSum += amt;
        } else {
          regSum += amt;
        }
        return {
          key: `${normalizeCategoryKey(src.source)}::${src.isOccasional ? "occasional" : "regular"}`,
          source: src.source,
          amountMicros: amt,
          amount: formatExactAmount(amt),
          isOccasional: Boolean(src.isOccasional),
        };
      });

      incomeTotalMicros = parseExactAmount(income.total);
      regularIncomeMicros = regSum;
      occasionalIncomeMicros = occSum;
      sources = sortSources(mappedSources);

      const draw = computeStackedIncomeDraw(
        regularIncomeMicros,
        occasionalIncomeMicros,
        incomeTotalMicros,
      );
      regularDraw = draw.regular;
      occasionalDraw = draw.occasional;
      incomeDraw = draw.total;
    }

    let spendingTotalMicros: bigint | null = null;
    let spendingDraw = 0;
    if (spending) {
      spendingTotalMicros = parseExactAmount(spending.total);
      spendingDraw =
        spendingTotalMicros > 0n ? microsToNumber(spendingTotalMicros) : 0;
    }

    let netAll: CashFlowDifference | null = null;
    let netRegularOnly: CashFlowDifference | null = null;
    if (
      hasIncome &&
      hasSpending &&
      !hasCurrencyMismatch &&
      incomeCurrency !== null &&
      incomeTotalMicros !== null &&
      regularIncomeMicros !== null &&
      spendingTotalMicros !== null
    ) {
      netAll = buildDifferenceFromSigned(
        incomeTotalMicros - spendingTotalMicros,
        incomeCurrency,
      );
      netRegularOnly = buildDifferenceFromSigned(
        regularIncomeMicros - spendingTotalMicros,
        incomeCurrency,
      );
    }

    return {
      month: monthKey,
      hasIncome,
      hasSpending,
      isPartial,
      incomeCurrency,
      spendingCurrency,
      hasCurrencyMismatch,
      incomeTotalMicros,
      incomeTotal:
        incomeTotalMicros !== null ? formatExactAmount(incomeTotalMicros) : null,
      regularIncomeMicros,
      regularIncome:
        regularIncomeMicros !== null
          ? formatExactAmount(regularIncomeMicros)
          : null,
      occasionalIncomeMicros,
      occasionalIncome:
        occasionalIncomeMicros !== null
          ? formatExactAmount(occasionalIncomeMicros)
          : null,
      spendingTotalMicros,
      spendingTotal:
        spendingTotalMicros !== null
          ? formatExactAmount(spendingTotalMicros)
          : null,
      netAll,
      netRegularOnly,
      sources,
      regularDraw,
      occasionalDraw,
      incomeDraw,
      spendingDraw,
    };
  });

  const hasMultipleCurrencies = currenciesSeen.size > 1;
  if (hasMultipleCurrencies) {
    const maxDrawByCurrency = new Map<string, number>();
    for (const point of points) {
      if (point.incomeCurrency) {
        const prev = maxDrawByCurrency.get(point.incomeCurrency) ?? 0;
        if (point.incomeDraw > prev) {
          maxDrawByCurrency.set(point.incomeCurrency, point.incomeDraw);
        }
      }
      if (point.spendingCurrency) {
        const prev = maxDrawByCurrency.get(point.spendingCurrency) ?? 0;
        if (point.spendingDraw > prev) {
          maxDrawByCurrency.set(point.spendingCurrency, point.spendingDraw);
        }
      }
    }

    for (const point of points) {
      if (point.incomeCurrency) {
        const maxVal = maxDrawByCurrency.get(point.incomeCurrency) ?? 0;
        const scale = maxVal > 0 ? 100 / maxVal : 0;
        point.regularDraw *= scale;
        point.occasionalDraw *= scale;
        point.incomeDraw *= scale;
      }
      if (point.spendingCurrency) {
        const maxVal = maxDrawByCurrency.get(point.spendingCurrency) ?? 0;
        const scale = maxVal > 0 ? 100 / maxVal : 0;
        point.spendingDraw *= scale;
      }
    }
  }

  const pointByMonth = new Map(points.map((p) => [p.month, p]));
  const { average, reason: averageUnavailableReason } =
    buildAverageForRunwayMonths(
      runway,
      incomeByMonth,
      spendingByMonth,
      pointByMonth,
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
