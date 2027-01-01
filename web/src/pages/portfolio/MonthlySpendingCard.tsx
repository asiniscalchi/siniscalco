import { gql } from "@apollo/client/core";
import { useQuery } from "@apollo/client/react";
import { useMemo } from "react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  type MonthlySpendingQuery,
  type MonthlySpendingQueryVariables,
} from "@/gql/types";
import { SPENDING_CATEGORY_COLORS } from "@/lib/colors";
import { MoneyText } from "@/lib/money";
import { useUiState } from "@/lib/ui-state";

const MAX_MONTHS = 6;

const MONTHLY_SPENDING_QUERY = gql`
  query MonthlySpending($limit: Int) {
    monthlySpending(limit: $limit) {
      month
      currency
      isComplete
      total
      categories {
        category
        amount
      }
    }
  }
`;

function getCurrentCalendarMonth(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function buildCategoryColors(
  months: MonthlySpendingQuery["monthlySpending"],
): Map<string, string> {
  const unique = new Set<string>();
  for (const month of months) {
    for (const item of month.categories) {
      unique.add(item.category);
    }
  }

  const sorted = [...unique].sort(
    (a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b),
  );

  const map = new Map<string, string>();
  sorted.forEach((category, index) => {
    map.set(
      category,
      SPENDING_CATEGORY_COLORS[index % SPENDING_CATEGORY_COLORS.length],
    );
  });
  return map;
}

export function MonthlySpendingCard() {
  const { hideValues } = useUiState();
  const { data, loading, error } = useQuery<
    MonthlySpendingQuery,
    MonthlySpendingQueryVariables
  >(MONTHLY_SPENDING_QUERY, {
    variables: { limit: MAX_MONTHS },
    fetchPolicy: "cache-and-network",
  });

  const months = useMemo(
    () => (data?.monthlySpending ?? []).slice(0, MAX_MONTHS),
    [data],
  );

  const categoryColors = useMemo(() => buildCategoryColors(months), [months]);

  const maxPositiveByCurrency = useMemo(() => {
    const map = new Map<string, number>();
    for (const month of months) {
      const positiveSum = month.categories.reduce((sum, item) => {
        const numeric = Number(item.amount);
        return numeric > 0 ? sum + numeric : sum;
      }, 0);
      const current = map.get(month.currency) ?? 0;
      if (positiveSum > current) {
        map.set(month.currency, positiveSum);
      }
    }
    return map;
  }, [months]);

  if ((loading && !data) || (error && !data) || months.length === 0) {
    return null;
  }

  const currentCalendarMonth = getCurrentCalendarMonth();
  const hasMultipleCurrencies = maxPositiveByCurrency.size > 1;
  const legendEntries = [...categoryColors.entries()];

  return (
    <Card className="bg-background" data-testid="monthly-spending-card">
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>Monthly spending</CardTitle>
          <span className="text-xs text-muted-foreground">
            {months.length === 1
              ? "Last month"
              : `Last ${months.length} months`}
            {hasMultipleCurrencies ? " · bars scaled per currency" : ""}
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-6 pb-6 pt-6">
        <div
          aria-label="Spending categories"
          className="flex flex-wrap gap-x-4 gap-y-2"
          data-testid="spending-category-legend"
        >
          {legendEntries.map(([category, color]) => (
            <div
              key={category}
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: color }}
              />
              <span>{category}</span>
            </div>
          ))}
        </div>

        <div className="space-y-6">
          {months.map((item) => {
            const isPartial =
              !item.isComplete || item.month === currentCalendarMonth;
            const positiveCategories = item.categories.filter(
              (c) => Number(c.amount) > 0,
            );
            const positiveSum = positiveCategories.reduce(
              (sum, c) => sum + Number(c.amount),
              0,
            );
            const currencyMax = maxPositiveByCurrency.get(item.currency) ?? 0;
            const barWidthPct =
              currencyMax > 0 && positiveSum > 0
                ? Math.min(100, (positiveSum / currencyMax) * 100)
                : 0;

            return (
              <section
                key={item.month}
                aria-label={`Monthly spending for ${item.month}`}
                className="space-y-2.5 border-b border-border/60 pb-5 last:border-b-0 last:pb-0"
                data-testid={`spending-month-${item.month}`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold tabular-nums">
                      {item.month}
                    </span>
                    {isPartial ? (
                      <span
                        className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        data-testid={`spending-partial-${item.month}`}
                      >
                        Partial
                      </span>
                    ) : null}
                  </div>
                  <MoneyText
                    className="text-sm font-semibold"
                    currency={item.currency}
                    hidden={hideValues}
                    value={item.total}
                  />
                </div>

                <div
                  className={`h-3 w-full overflow-hidden rounded-full bg-muted ${
                    hideValues ? "select-none blur-sm" : ""
                  }`}
                  data-testid={`spending-bar-track-${item.month}`}
                >
                  {barWidthPct > 0 ? (
                    <div
                      className="flex h-full overflow-hidden rounded-full"
                      data-testid={`spending-bar-${item.month}`}
                      style={{ width: `${barWidthPct}%` }}
                    >
                      {positiveCategories.map((cat) => {
                        const segmentWidthPct =
                          (Number(cat.amount) / positiveSum) * 100;
                        const color =
                          categoryColors.get(cat.category) ??
                          SPENDING_CATEGORY_COLORS[0];
                        return (
                          <div
                            key={cat.category}
                            className="h-full"
                            data-category={cat.category}
                            data-color={color}
                            data-testid={`spending-segment-${item.month}-${cat.category}`}
                            style={{
                              width: `${segmentWidthPct}%`,
                              backgroundColor: color,
                            }}
                          />
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 pt-0.5 sm:grid-cols-2 lg:grid-cols-3">
                  {item.categories.map((cat) => {
                    const color =
                      categoryColors.get(cat.category) ??
                      SPENDING_CATEGORY_COLORS[0];
                    const numeric = Number(cat.amount);
                    const isNegative = !Number.isNaN(numeric) && numeric < 0;

                    return (
                      <div
                        key={cat.category}
                        className="flex min-w-0 items-center justify-between gap-2 text-xs"
                        data-testid={`spending-row-${item.month}-${cat.category}`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                            data-color={color}
                            data-testid={`spending-dot-${item.month}-${cat.category}`}
                            style={{ backgroundColor: color }}
                          />
                          <span className="truncate text-muted-foreground">
                            {cat.category}
                          </span>
                        </div>
                        <MoneyText
                          className={
                            isNegative
                              ? "shrink-0 font-medium text-emerald-600 dark:text-emerald-400"
                              : "shrink-0 font-medium text-foreground"
                          }
                          currency={item.currency}
                          hidden={hideValues}
                          value={cat.amount}
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
