import { type CashRunwayQuery, type MonthlySpendingQuery } from "@/gql/types";
import {
  SMALLER_CATEGORIES_COLOR,
  SPENDING_CATEGORY_COLORS,
} from "@/lib/colors";

import { MONTHLY_SPENDING_MAX_MONTHS } from "./spending-queries";

export const DECIMAL_SCALE = 6;
const SCALE_FACTOR = 1_000_000n;

export const MAX_TOP_DONUT_CATEGORIES = 6;
export const MAX_AVERAGE_MONTHS = 3;
export const COMPARISON_THRESHOLD_MICROS = 10n * SCALE_FACTOR;

export type SpendingMonthData = MonthlySpendingQuery["monthlySpending"][number];
export type CashRunwayData = CashRunwayQuery["cashRunway"];
export type SpendingPeriodId = "average" | string;

export function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function parseExactAmount(value: string): bigint {
  const trimmed = value.trim();
  if (!trimmed) {
    return 0n;
  }

  const isNegative = trimmed.startsWith("-");
  const unsigned =
    isNegative || trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
  const [integerPartRaw, fractionalPartRaw = ""] = unsigned.split(".");
  const integerPart = integerPartRaw || "0";

  if (!/^\d+$/.test(integerPart) || (fractionalPartRaw && !/^\d+$/.test(fractionalPartRaw))) {
    return 0n;
  }

  const integerMicros = BigInt(integerPart) * SCALE_FACTOR;
  let fractionalMicros: bigint;

  if (fractionalPartRaw.length <= DECIMAL_SCALE) {
    const padded = fractionalPartRaw.padEnd(DECIMAL_SCALE, "0");
    fractionalMicros = BigInt(padded);
  } else {
    const kept = BigInt(fractionalPartRaw.slice(0, DECIMAL_SCALE));
    const nextDigit = Number(fractionalPartRaw[DECIMAL_SCALE]);
    fractionalMicros = nextDigit >= 5 ? kept + 1n : kept;
  }

  const magnitude = integerMicros + fractionalMicros;
  return isNegative ? -magnitude : magnitude;
}

export function formatExactAmount(micros: bigint): string {
  const isNegative = micros < 0n;
  const abs = isNegative ? -micros : micros;
  const integerPart = abs / SCALE_FACTOR;
  const fractionalPart = (abs % SCALE_FACTOR).toString().padStart(DECIMAL_SCALE, "0");
  const sign = isNegative && abs !== 0n ? "-" : "";
  return `${sign}${integerPart.toString()}.${fractionalPart}`;
}

/**
 * Exact integer division rounded MidpointAwayFromZero to match backend formatting.
 */
export function divideExact(numerator: bigint, divisor: bigint): bigint {
  if (divisor === 0n) {
    return 0n;
  }
  const negative = (numerator < 0n) !== (divisor < 0n);
  const absNum = absBigInt(numerator);
  const absDiv = absBigInt(divisor);
  const quotient = absNum / absDiv;
  const remainder = absNum % absDiv;
  const rounded = remainder * 2n >= absDiv ? quotient + 1n : quotient;
  return negative && rounded !== 0n ? -rounded : rounded;
}

function microsToNumber(micros: bigint): number {
  return Number(micros) / Number(SCALE_FACTOR);
}

export function getCurrentCalendarMonth(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

const SHORT_MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatSpendingMonth(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) {
    return month;
  }
  const shortName = SHORT_MONTH_NAMES[Number(match[2]) - 1];
  return shortName ? `${shortName} ${match[1]}` : month;
}

export function formatSpendingMonthShort(
  month: string,
  previousMonth?: string,
): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) {
    return month;
  }
  const shortName = SHORT_MONTH_NAMES[Number(match[2]) - 1];
  if (!shortName) {
    return month;
  }
  return !previousMonth || match[1] !== previousMonth.slice(0, 4)
    ? `${shortName} ${match[1]}`
    : shortName;
}

export function isMonthPartial(
  month: Pick<SpendingMonthData, "month" | "isComplete">,
  currentCalendarMonth: string,
): boolean {
  return !month.isComplete || month.month >= currentCalendarMonth;
}

export function normalizeCategoryKey(category: string): string {
  return category.trim().toLowerCase();
}

export function buildCategoryColorMap(
  months: SpendingMonthData[],
): Map<string, string> {
  const currencies = new Set(months.map((m) => m.currency));
  const hasMultipleCurrencies = currencies.size > 1;

  const totalsByKey = new Map<string, bigint>();
  const countByKey = new Map<string, number>();

  for (const month of months) {
    for (const item of month.categories) {
      const key = normalizeCategoryKey(item.category);
      countByKey.set(key, (countByKey.get(key) ?? 0) + 1);
      if (!hasMultipleCurrencies) {
        const prev = totalsByKey.get(key) ?? 0n;
        totalsByKey.set(key, prev + absBigInt(parseExactAmount(item.amount)));
      }
    }
  }

  const keys = [...countByKey.keys()].sort((a, b) => {
    if (!hasMultipleCurrencies) {
      const totalA = totalsByKey.get(a) ?? 0n;
      const totalB = totalsByKey.get(b) ?? 0n;
      if (totalA !== totalB) {
        return totalB > totalA ? 1 : -1;
      }
    } else {
      const countA = countByKey.get(a) ?? 0;
      const countB = countByKey.get(b) ?? 0;
      if (countA !== countB) {
        return countB - countA;
      }
    }
    return a.localeCompare(b);
  });

  const colorByKey = new Map<string, string>();
  keys.forEach((key, index) => {
    colorByKey.set(
      key,
      SPENDING_CATEGORY_COLORS[index % SPENDING_CATEGORY_COLORS.length],
    );
  });
  return colorByKey;
}

export interface TrendMonthPoint {
  month: string;
  currency: string;
  isPartial: boolean;
  totalMicros: bigint;
  total: string;
  ordinaryMicros: bigint;
  ordinary: string;
  exceptionalMicros: bigint;
  exceptional: string;
  ordinaryDraw: number;
  exceptionalDraw: number;
  totalDraw: number;
}

export interface TrendAverageLine {
  amount: string;
  amountMicros: bigint;
  drawValue: number;
  currency: string;
}

export interface SpendingTrendModel {
  months: TrendMonthPoint[];
  hasMultipleCurrencies: boolean;
  singleCurrency: string | null;
  hasAnyPartial: boolean;
  hasAnyExceptional: boolean;
  averageLine: TrendAverageLine | null;
  yMax: number;
}

export interface SpendingPeriodOption {
  id: SpendingPeriodId;
  label: string;
  isAverage: boolean;
  isPartial: boolean;
  currency: string;
}

export interface BreakdownCategoryItem {
  key: string;
  category: string;
  color: string;
  amountMicros: bigint;
  amount: string;
  isExceptional: boolean;
  sharePct: number | null;
  deltaMicros: bigint | null;
  delta: string | null;
}

export interface SmallerCategoriesGroup {
  label: "Smaller categories";
  color: string;
  amountMicros: bigint;
  amount: string;
  sharePct: number | null;
  items: BreakdownCategoryItem[];
}

export interface DonutSlice {
  key: string;
  label: string;
  value: number;
  color: string;
  amount: string;
  sharePct: number;
}

export interface PeriodBreakdown {
  periodId: SpendingPeriodId;
  title: string;
  subtitle: string | null;
  isAverage: boolean;
  isPartial: boolean;
  currency: string;
  totalMicros: bigint;
  total: string;
  positiveSumMicros: bigint;
  hasNegativeCategories: boolean;
  sharesBasis: "total" | "positive_only" | "none";
  comparisonMonthCount: number;
  topItems: BreakdownCategoryItem[];
  smallerGroup: SmallerCategoriesGroup | null;
  nonPositiveItems: BreakdownCategoryItem[];
  donutSlices: DonutSlice[];
}

export interface SpendingModel {
  months: SpendingMonthData[];
  colorByKey: Map<string, string>;
  trend: SpendingTrendModel;
  periodOptions: SpendingPeriodOption[];
  defaultPeriod: SpendingPeriodId;
  averagedMonthKeys: string[];
  getPeriodBreakdown: (periodId: SpendingPeriodId) => PeriodBreakdown;
}

function computeStackedDrawHeights(
  ordinaryMicros: bigint,
  exceptionalMicros: bigint,
  totalMicros: bigint,
): { ordinary: number; exceptional: number; total: number } {
  if (totalMicros <= 0n) {
    return { ordinary: 0, exceptional: 0, total: 0 };
  }

  if (ordinaryMicros >= 0n && exceptionalMicros >= 0n) {
    const ordinary = microsToNumber(ordinaryMicros);
    const exceptional = microsToNumber(exceptionalMicros);
    return { ordinary, exceptional, total: ordinary + exceptional };
  }

  const positiveTotal = microsToNumber(totalMicros);
  if (ordinaryMicros >= 0n) {
    return { ordinary: positiveTotal, exceptional: 0, total: positiveTotal };
  }
  return { ordinary: 0, exceptional: positiveTotal, total: positiveTotal };
}

function buildTrendModel(
  monthsChronological: SpendingMonthData[],
  runway: CashRunwayData | undefined,
  currentCalendarMonth: string,
): SpendingTrendModel {
  const currencies = new Set(monthsChronological.map((m) => m.currency));
  const hasMultipleCurrencies = currencies.size > 1;
  const singleCurrency =
    !hasMultipleCurrencies && monthsChronological.length > 0
      ? monthsChronological[0].currency
      : null;

  const rawPoints = monthsChronological.map((item) => {
    let ordinaryMicros = 0n;
    let exceptionalMicros = 0n;
    for (const cat of item.categories) {
      const amt = parseExactAmount(cat.amount);
      if (cat.isExceptional) {
        exceptionalMicros += amt;
      } else {
        ordinaryMicros += amt;
      }
    }
    const totalMicros = parseExactAmount(item.total);
    const isPartial = isMonthPartial(item, currentCalendarMonth);
    const rawDraw = computeStackedDrawHeights(
      ordinaryMicros,
      exceptionalMicros,
      totalMicros,
    );

    return {
      month: item.month,
      currency: item.currency,
      isPartial,
      totalMicros,
      total: formatExactAmount(totalMicros),
      ordinaryMicros,
      ordinary: formatExactAmount(ordinaryMicros),
      exceptionalMicros,
      exceptional: formatExactAmount(exceptionalMicros),
      rawDraw,
    };
  });

  const maxDrawByCurrency = new Map<string, number>();
  if (hasMultipleCurrencies) {
    for (const point of rawPoints) {
      const prev = maxDrawByCurrency.get(point.currency) ?? 0;
      if (point.rawDraw.total > prev) {
        maxDrawByCurrency.set(point.currency, point.rawDraw.total);
      }
    }
  }

  const points: TrendMonthPoint[] = rawPoints.map((point) => {
    if (!hasMultipleCurrencies) {
      return {
        month: point.month,
        currency: point.currency,
        isPartial: point.isPartial,
        totalMicros: point.totalMicros,
        total: point.total,
        ordinaryMicros: point.ordinaryMicros,
        ordinary: point.ordinary,
        exceptionalMicros: point.exceptionalMicros,
        exceptional: point.exceptional,
        ordinaryDraw: point.rawDraw.ordinary,
        exceptionalDraw: point.rawDraw.exceptional,
        totalDraw: point.rawDraw.total,
      };
    }

    const currencyMax = maxDrawByCurrency.get(point.currency) ?? 0;
    const scale = currencyMax > 0 ? 100 / currencyMax : 0;
    return {
      month: point.month,
      currency: point.currency,
      isPartial: point.isPartial,
      totalMicros: point.totalMicros,
      total: point.total,
      ordinaryMicros: point.ordinaryMicros,
      ordinary: point.ordinary,
      exceptionalMicros: point.exceptionalMicros,
      exceptional: point.exceptional,
      ordinaryDraw: point.rawDraw.ordinary * scale,
      exceptionalDraw: point.rawDraw.exceptional * scale,
      totalDraw: point.rawDraw.total * scale,
    };
  });

  let averageLine: TrendAverageLine | null = null;
  if (
    !hasMultipleCurrencies &&
    singleCurrency !== null &&
    runway?.status === "OK" &&
    runway.allSpending &&
    runway.displayCurrency === singleCurrency
  ) {
    const avgMicros = parseExactAmount(runway.allSpending.averageMonthlySpending);
    if (avgMicros > 0n) {
      averageLine = {
        amount: formatExactAmount(avgMicros),
        amountMicros: avgMicros,
        drawValue: microsToNumber(avgMicros),
        currency: singleCurrency,
      };
    }
  }

  const maxBar = points.reduce((max, p) => Math.max(max, p.totalDraw), 0);
  const maxVal = Math.max(maxBar, averageLine?.drawValue ?? 0);
  const yMax = hasMultipleCurrencies
    ? 115
    : maxVal > 0
      ? maxVal * 1.18
      : 100;

  return {
    months: points,
    hasMultipleCurrencies,
    singleCurrency,
    hasAnyPartial: points.some((p) => p.isPartial),
    hasAnyExceptional: points.some((p) => p.exceptionalMicros !== 0n),
    averageLine,
    yMax,
  };
}

interface RawCategoryEntry {
  key: string;
  category: string;
  amountMicros: bigint;
  isExceptional: boolean;
}

function buildBreakdownFromCategories({
  periodId,
  title,
  subtitle,
  isAverage,
  isPartial,
  currency,
  totalMicros,
  rawCategories,
  colorByKey,
  comparisonBaseline,
  comparisonMonthCount,
}: {
  periodId: SpendingPeriodId;
  title: string;
  subtitle: string | null;
  isAverage: boolean;
  isPartial: boolean;
  currency: string;
  totalMicros: bigint;
  rawCategories: RawCategoryEntry[];
  colorByKey: Map<string, string>;
  comparisonBaseline: Map<string, bigint> | null;
  comparisonMonthCount: number;
}): PeriodBreakdown {
  const sorted = [...rawCategories].sort((a, b) => {
    if (a.amountMicros !== b.amountMicros) {
      return b.amountMicros > a.amountMicros ? 1 : -1;
    }
    return a.category.localeCompare(b.category);
  });

  const positiveRaw = sorted.filter((item) => item.amountMicros > 0n);
  const nonPositiveRaw = sorted.filter((item) => item.amountMicros <= 0n);

  const positiveSumMicros = positiveRaw.reduce(
    (sum, item) => sum + item.amountMicros,
    0n,
  );
  const hasNegativeCategories = nonPositiveRaw.some(
    (item) => item.amountMicros < 0n,
  );

  const sharesBasis: "total" | "positive_only" | "none" =
    positiveSumMicros <= 0n
      ? "none"
      : hasNegativeCategories
        ? "positive_only"
        : "total";

  const shareDenominator =
    sharesBasis === "total"
      ? microsToNumber(totalMicros)
      : sharesBasis === "positive_only"
        ? microsToNumber(positiveSumMicros)
        : 0;

  function toItem(entry: RawCategoryEntry, includeShare: boolean): BreakdownCategoryItem {
    const color =
      colorByKey.get(entry.key) ?? SPENDING_CATEGORY_COLORS[0];

    let sharePct: number | null = null;
    if (includeShare && shareDenominator > 0 && entry.amountMicros > 0n) {
      sharePct = (microsToNumber(entry.amountMicros) / shareDenominator) * 100;
    }

    let deltaMicros: bigint | null = null;
    let delta: string | null = null;
    if (comparisonBaseline !== null && comparisonMonthCount > 0) {
      const otherAvg = comparisonBaseline.get(entry.key) ?? 0n;
      const diff = entry.amountMicros - otherAvg;
      if (absBigInt(diff) >= COMPARISON_THRESHOLD_MICROS) {
        deltaMicros = diff;
        delta = formatExactAmount(diff);
      }
    }

    return {
      key: entry.key,
      category: entry.category,
      color,
      amountMicros: entry.amountMicros,
      amount: formatExactAmount(entry.amountMicros),
      isExceptional: entry.isExceptional,
      sharePct,
      deltaMicros,
      delta,
    };
  }

  // Requirement 5: Show top 6 categories and group smaller ones into "Smaller categories".
  // A single leftover category (7 total) stays by its own name instead of being grouped.
  const shouldGroupSmaller = positiveRaw.length >= MAX_TOP_DONUT_CATEGORIES + 2;
  const topRaw = shouldGroupSmaller
    ? positiveRaw.slice(0, MAX_TOP_DONUT_CATEGORIES)
    : positiveRaw;
  const groupedRaw = shouldGroupSmaller
    ? positiveRaw.slice(MAX_TOP_DONUT_CATEGORIES)
    : [];

  const topItems = topRaw.map((entry) => toItem(entry, true));
  const nonPositiveItems = nonPositiveRaw.map((entry) => toItem(entry, false));

  let smallerGroup: SmallerCategoriesGroup | null = null;
  if (groupedRaw.length > 0) {
    const groupedItems = groupedRaw.map((entry) => toItem(entry, true));
    const groupMicros = groupedItems.reduce(
      (sum, item) => sum + item.amountMicros,
      0n,
    );
    const groupSharePct =
      shareDenominator > 0
        ? (microsToNumber(groupMicros) / shareDenominator) * 100
        : null;

    smallerGroup = {
      label: "Smaller categories",
      color: SMALLER_CATEGORIES_COLOR,
      amountMicros: groupMicros,
      amount: formatExactAmount(groupMicros),
      sharePct: groupSharePct,
      items: groupedItems,
    };
  }

  const donutSlices: DonutSlice[] = topItems.map((item) => ({
    key: item.key,
    label: item.category,
    value: microsToNumber(item.amountMicros),
    color: item.color,
    amount: item.amount,
    sharePct: item.sharePct ?? 0,
  }));

  if (smallerGroup && smallerGroup.amountMicros > 0n) {
    donutSlices.push({
      key: "__smaller_categories__",
      label: smallerGroup.label,
      value: microsToNumber(smallerGroup.amountMicros),
      color: smallerGroup.color,
      amount: smallerGroup.amount,
      sharePct: smallerGroup.sharePct ?? 0,
    });
  }

  return {
    periodId,
    title,
    subtitle,
    isAverage,
    isPartial,
    currency,
    totalMicros,
    total: formatExactAmount(totalMicros),
    positiveSumMicros,
    hasNegativeCategories,
    sharesBasis,
    comparisonMonthCount,
    topItems,
    smallerGroup,
    nonPositiveItems,
    donutSlices,
  };
}

function selectAveragedMonths(
  monthsChronological: SpendingMonthData[],
  runway: CashRunwayData | undefined,
  currentCalendarMonth: string,
): SpendingMonthData[] {
  const byMonth = new Map(monthsChronological.map((m) => [m.month, m]));

  if (runway) {
    if (runway.monthsUsed.length === 0) {
      return [];
    }
    const matched = runway.monthsUsed
      .map((monthKey) => byMonth.get(monthKey))
      .filter((m): m is SpendingMonthData => m !== undefined);
    matched.sort((a, b) => a.month.localeCompare(b.month));
    return matched;
  }

  // Fallback when cash runway failed or hasn't loaded: mirror backend rule
  // (up to 3 most recent complete past months).
  const completePast = monthsChronological.filter(
    (m) => !isMonthPartial(m, currentCalendarMonth),
  );
  return completePast.slice(-MAX_AVERAGE_MONTHS);
}

export function buildSpendingModel(
  providedMonths: SpendingMonthData[],
  runway: CashRunwayData | undefined,
  currentCalendarMonth: string = getCurrentCalendarMonth(),
): SpendingModel {
  // Keep at most 6 newest months, then order chronologically (oldest left, newest right).
  const newestFirst = [...providedMonths]
    .sort((a, b) => b.month.localeCompare(a.month))
    .slice(0, MONTHLY_SPENDING_MAX_MONTHS);
  const monthsChronological = [...newestFirst].reverse();

  const colorByKey = buildCategoryColorMap(monthsChronological);
  const trend = buildTrendModel(
    monthsChronological,
    runway,
    currentCalendarMonth,
  );

  const rawAveragedMonths = selectAveragedMonths(
    monthsChronological,
    runway,
    currentCalendarMonth,
  );
  const averagedCurrencies = new Set(rawAveragedMonths.map((m) => m.currency));
  const canAverage =
    !trend.hasMultipleCurrencies &&
    rawAveragedMonths.length >= 2 &&
    averagedCurrencies.size === 1;

  const averagedMonths = canAverage ? rawAveragedMonths : [];
  const averagedMonthKeys = averagedMonths.map((m) => m.month);

  const periodOptions: SpendingPeriodOption[] = [];
  if (canAverage) {
    periodOptions.push({
      id: "average",
      label: `Average (${averagedMonths.length} mo)`,
      isAverage: true,
      isPartial: false,
      currency: averagedMonths[0].currency,
    });
  }

  for (const month of monthsChronological) {
    periodOptions.push({
      id: month.month,
      label: month.month,
      isAverage: false,
      isPartial: isMonthPartial(month, currentCalendarMonth),
      currency: month.currency,
    });
  }

  let defaultPeriod: SpendingPeriodId;
  if (canAverage) {
    defaultPeriod = "average";
  } else if (
    !trend.hasMultipleCurrencies &&
    rawAveragedMonths.length === 1
  ) {
    defaultPeriod = rawAveragedMonths[0].month;
  } else {
    defaultPeriod =
      monthsChronological[monthsChronological.length - 1]?.month ?? "";
  }

  const byMonth = new Map(monthsChronological.map((m) => [m.month, m]));
  const completeMonths = monthsChronological.filter(
    (m) => !isMonthPartial(m, currentCalendarMonth),
  );

  function buildAverageBreakdown(): PeriodBreakdown {
    const count = BigInt(averagedMonths.length);
    const currency = averagedMonths[0].currency;

    let sumTotalMicros = 0n;
    const sumByKey = new Map<string, bigint>();
    const labelByKey = new Map<string, string>();
    const exceptionalByKey = new Map<string, boolean>();

    // Walk newest-to-oldest for preferred category label spelling.
    for (let i = averagedMonths.length - 1; i >= 0; i -= 1) {
      const month = averagedMonths[i];
      sumTotalMicros += parseExactAmount(month.total);
      for (const cat of month.categories) {
        const key = normalizeCategoryKey(cat.category);
        if (!labelByKey.has(key)) {
          labelByKey.set(key, cat.category);
        }
        sumByKey.set(key, (sumByKey.get(key) ?? 0n) + parseExactAmount(cat.amount));
        if (cat.isExceptional) {
          exceptionalByKey.set(key, true);
        }
      }
    }

    const totalMicros = divideExact(sumTotalMicros, count);
    const rawCategories: RawCategoryEntry[] = [...sumByKey.entries()].map(
      ([key, sumMicros]) => ({
        key,
        category: labelByKey.get(key) ?? key,
        amountMicros: divideExact(sumMicros, count),
        isExceptional: exceptionalByKey.get(key) ?? false,
      }),
    );

    return buildBreakdownFromCategories({
      periodId: "average",
      title: `Average (${averagedMonths.length} complete months)`,
      subtitle: averagedMonthKeys.join(", "),
      isAverage: true,
      isPartial: false,
      currency,
      totalMicros,
      rawCategories,
      colorByKey,
      comparisonBaseline: null,
      comparisonMonthCount: 0,
    });
  }

  function buildSingleMonthBreakdown(month: SpendingMonthData): PeriodBreakdown {
    const isPartial = isMonthPartial(month, currentCalendarMonth);
    const totalMicros = parseExactAmount(month.total);

    let comparisonBaseline: Map<string, bigint> | null = null;
    let comparisonMonthCount = 0;

    if (!isPartial) {
      const otherCompleteSameCurrency = completeMonths.filter(
        (m) => m.month !== month.month && m.currency === month.currency,
      );
      comparisonMonthCount = otherCompleteSameCurrency.length;
      if (comparisonMonthCount > 0) {
        const sumByKey = new Map<string, bigint>();
        for (const other of otherCompleteSameCurrency) {
          for (const cat of other.categories) {
            const key = normalizeCategoryKey(cat.category);
            sumByKey.set(
              key,
              (sumByKey.get(key) ?? 0n) + parseExactAmount(cat.amount),
            );
          }
        }
        const divisor = BigInt(comparisonMonthCount);
        comparisonBaseline = new Map<string, bigint>();
        for (const [key, sum] of sumByKey.entries()) {
          comparisonBaseline.set(key, divideExact(sum, divisor));
        }
      }
    }

    const rawCategories: RawCategoryEntry[] = month.categories.map((cat) => ({
      key: normalizeCategoryKey(cat.category),
      category: cat.category,
      amountMicros: parseExactAmount(cat.amount),
      isExceptional: Boolean(cat.isExceptional),
    }));

    const subtitle = isPartial
      ? "Partial month · not compared with average"
      : comparisonMonthCount > 0
        ? comparisonMonthCount === 1
          ? "Compared with 1 other complete month"
          : `Compared with average of ${comparisonMonthCount} other complete months`
        : null;

    return buildBreakdownFromCategories({
      periodId: month.month,
      title: month.month,
      subtitle,
      isAverage: false,
      isPartial,
      currency: month.currency,
      totalMicros,
      rawCategories,
      colorByKey,
      comparisonBaseline,
      comparisonMonthCount,
    });
  }

  function getPeriodBreakdown(periodId: SpendingPeriodId): PeriodBreakdown {
    if (periodId === "average" && canAverage) {
      return buildAverageBreakdown();
    }
    const matched = byMonth.get(periodId);
    if (matched) {
      return buildSingleMonthBreakdown(matched);
    }
    if (canAverage) {
      return buildAverageBreakdown();
    }
    const fallback =
      monthsChronological[monthsChronological.length - 1] ??
      monthsChronological[0];
    return buildSingleMonthBreakdown(fallback);
  }

  return {
    months: monthsChronological,
    colorByKey,
    trend,
    periodOptions,
    defaultPeriod,
    averagedMonthKeys,
    getPeriodBreakdown,
  };
}
