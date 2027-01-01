import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DonutChart } from "@/components/ui/donut-chart";
import { formatMoney } from "@/lib/format-money";
import { MoneyText } from "@/lib/money";
import { useUiState } from "@/lib/ui-state";

import {
  type BreakdownCategoryItem,
  type PeriodBreakdown,
  type SpendingPeriodId,
  type SpendingPeriodOption,
} from "./spending-model";

const DONUT_SIZE = 216;
const DONUT_INNER_RADIUS = 68;
const DONUT_OUTER_RADIUS = 98;

function formatSharePct(pct: number): string {
  if (pct > 0 && pct < 0.1) {
    return "<0.1%";
  }
  return `${pct.toFixed(1)}%`;
}

function CategoryListRow({
  item,
  currency,
  hideValues,
  isNested = false,
  isNonPositive = false,
}: {
  item: BreakdownCategoryItem;
  currency: string;
  hideValues: boolean;
  isNested?: boolean;
  isNonPositive?: boolean;
}) {
  const isNegative = item.amountMicros < 0n;
  const deltaIsHigher = item.deltaMicros !== null && item.deltaMicros > 0n;
  const deltaText =
    item.delta !== null
      ? `${formatMoney(item.delta, currency, hideValues, { signDisplay: "always" }).text} vs avg`
      : null;

  return (
    <li
      className="flex min-w-0 items-start justify-between gap-3"
      data-testid={`spending-category-row-${item.category}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span
          aria-hidden="true"
          className={`mt-1 inline-block shrink-0 rounded-full ${
            isNested ? "h-2.5 w-2.5" : "h-3 w-3"
          } ${isNonPositive ? "border-2 bg-transparent" : ""}`}
          data-color={item.color}
          data-testid={`spending-category-dot-${item.category}`}
          style={
            isNonPositive
              ? { borderColor: item.color }
              : { backgroundColor: item.color }
          }
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={`min-w-0 wrap-anywhere ${
                isNested
                  ? "text-xs text-muted-foreground"
                  : "text-sm font-medium text-foreground"
              }`}
            >
              {item.category}
            </span>
            {item.isExceptional ? (
              <span
                className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                data-testid={`spending-exceptional-${item.category}`}
              >
                Exceptional
              </span>
            ) : null}
          </div>
          {deltaText ? (
            <div
              className={`font-mono text-xs tabular-nums ${
                hideValues
                  ? "text-muted-foreground"
                  : deltaIsHigher
                    ? "text-rose-600 dark:text-rose-400"
                    : "text-emerald-600 dark:text-emerald-400"
              }`}
              data-testid={`spending-delta-${item.category}`}
            >
              {deltaText}
            </div>
          ) : null}
        </div>
      </div>

      <div className="shrink-0 text-right">
        <MoneyText
          className={`${isNested ? "text-xs" : "text-sm"} font-medium ${
            isNegative && !hideValues
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-foreground"
          }`}
          currency={currency}
          hidden={hideValues}
          value={item.amount}
        />
        {item.sharePct !== null ? (
          <div className="font-mono text-xs text-muted-foreground tabular-nums">
            {hideValues ? "•••%" : formatSharePct(item.sharePct)}
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function SpendingBreakdownCard({
  periodOptions,
  selectedPeriod,
  onSelectPeriod,
  breakdown,
}: {
  periodOptions: SpendingPeriodOption[];
  selectedPeriod: SpendingPeriodId;
  onSelectPeriod: (period: SpendingPeriodId) => void;
  breakdown: PeriodBreakdown;
}) {
  const { hideValues } = useUiState();

  const totalFormatted = formatMoney(
    breakdown.total,
    breakdown.currency,
    hideValues,
  ).text;

  const sliceSummary =
    breakdown.donutSlices.length > 0
      ? breakdown.donutSlices
          .map((slice) => {
            const amountText = formatMoney(
              slice.amount,
              breakdown.currency,
              hideValues,
            ).text;
            const shareText = hideValues
              ? "percentage hidden"
              : formatSharePct(slice.sharePct);
            return `${slice.label} ${amountText} (${shareText})`;
          })
          .join(", ")
      : "no positive spending slices";

  const donutAriaLabel = `Spending breakdown for ${breakdown.title}, total ${totalFormatted}: ${sliceSummary}`;
  const isNegativeTotal = breakdown.totalMicros < 0n;

  return (
    <Card
      className="min-w-0 bg-background"
      data-testid="spending-breakdown-card"
    >
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Where the money goes</CardTitle>
            <span
              className="text-sm font-medium text-muted-foreground"
              data-testid="spending-breakdown-period-title"
            >
              {breakdown.title}
            </span>
            {breakdown.isPartial ? (
              <span
                className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                data-testid="spending-breakdown-partial-badge"
              >
                Partial
              </span>
            ) : null}
          </div>
          {breakdown.subtitle ? (
            <span className="text-xs text-muted-foreground">
              {breakdown.subtitle}
            </span>
          ) : null}
        </div>

        <div
          aria-label="Select spending period"
          className="mt-2 flex flex-wrap gap-2"
          data-testid="spending-period-selector"
          role="group"
        >
          {periodOptions.map((option) => {
            const isSelected = option.id === selectedPeriod;
            return (
              <button
                key={option.id}
                aria-pressed={isSelected}
                className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
                  isSelected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
                data-selected={isSelected ? "true" : "false"}
                data-testid={`spending-period-option-${option.id}`}
                onClick={() => onSelectPeriod(option.id)}
                type="button"
              >
                <span className="tabular-nums">{option.label}</span>
                {option.isPartial ? (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                      isSelected
                        ? "bg-amber-200/90 text-amber-950 dark:bg-amber-900 dark:text-amber-100"
                        : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                    }`}
                  >
                    Partial
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </CardHeader>

      <CardContent className="min-w-0 px-4 pb-6 pt-6 sm:px-6">
        <div className="flex min-w-0 flex-col items-center gap-6 md:flex-row md:items-start">
          <div
            aria-label={donutAriaLabel}
            className="relative flex h-[216px] w-[216px] shrink-0 items-center justify-center"
            data-testid="spending-donut-figure"
            role="img"
          >
            {breakdown.donutSlices.length > 0 ? (
              <div
                aria-hidden="true"
                className={hideValues ? "select-none blur-sm" : ""}
              >
                <DonutChart
                  innerRadius={DONUT_INNER_RADIUS}
                  outerRadius={DONUT_OUTER_RADIUS}
                  size={DONUT_SIZE}
                  slices={breakdown.donutSlices.map((slice) => ({
                    value: slice.value,
                    color: slice.color,
                  }))}
                />
              </div>
            ) : (
              <svg
                aria-hidden="true"
                data-testid="spending-donut-empty"
                height={DONUT_SIZE}
                viewBox={`0 0 ${DONUT_SIZE} ${DONUT_SIZE}`}
                width={DONUT_SIZE}
              >
                <circle
                  cx={DONUT_SIZE / 2}
                  cy={DONUT_SIZE / 2}
                  fill="none"
                  r={(DONUT_INNER_RADIUS + DONUT_OUTER_RADIUS) / 2}
                  stroke="var(--border)"
                  strokeDasharray="6 4"
                  strokeWidth={DONUT_OUTER_RADIUS - DONUT_INNER_RADIUS}
                />
              </svg>
            )}

            <div
              className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
              data-testid="spending-donut-center"
            >
              <span className="text-[11px] text-muted-foreground">
                {breakdown.isAverage ? "Monthly avg" : "Total"}
              </span>
              <MoneyText
                className={`max-w-full wrap-anywhere text-sm font-bold sm:text-base ${
                  isNegativeTotal && !hideValues
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-foreground"
                }`}
                currency={breakdown.currency}
                hidden={hideValues}
                value={breakdown.total}
              />
            </div>
          </div>

          <div className="min-w-0 w-full flex-1">
            <ul
              aria-label={`Spending categories for ${breakdown.title}`}
              className="min-w-0 space-y-3"
              data-testid="spending-category-list"
            >
              {breakdown.topItems.map((item) => (
                <CategoryListRow
                  key={item.key}
                  currency={breakdown.currency}
                  hideValues={hideValues}
                  item={item}
                />
              ))}

              {breakdown.smallerGroup ? (
                <li
                  className="min-w-0 space-y-2.5 border-t border-border/60 pt-3"
                  data-testid="spending-smaller-group"
                >
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <span
                        aria-hidden="true"
                        className="mt-1 inline-block h-3 w-3 shrink-0 rounded-full"
                        data-color={breakdown.smallerGroup.color}
                        data-testid="spending-smaller-group-dot"
                        style={{
                          backgroundColor: breakdown.smallerGroup.color,
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <span className="text-sm font-medium text-foreground">
                          {breakdown.smallerGroup.label}
                        </span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          ({breakdown.smallerGroup.items.length})
                        </span>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <MoneyText
                        className="text-sm font-medium text-foreground"
                        currency={breakdown.currency}
                        hidden={hideValues}
                        value={breakdown.smallerGroup.amount}
                      />
                      {breakdown.smallerGroup.sharePct !== null ? (
                        <div className="font-mono text-xs text-muted-foreground tabular-nums">
                          {hideValues
                            ? "•••%"
                            : formatSharePct(breakdown.smallerGroup.sharePct)}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <ul
                    aria-label="Smaller categories breakdown"
                    className="ml-1.5 min-w-0 space-y-2 border-l-2 border-border pl-3.5"
                    data-testid="spending-smaller-group-items"
                  >
                    {breakdown.smallerGroup.items.map((item) => (
                      <CategoryListRow
                        key={item.key}
                        currency={breakdown.currency}
                        hideValues={hideValues}
                        isNested
                        item={item}
                      />
                    ))}
                  </ul>
                </li>
              ) : null}

              {breakdown.nonPositiveItems.map((item) => (
                <CategoryListRow
                  key={item.key}
                  currency={breakdown.currency}
                  hideValues={hideValues}
                  isNonPositive
                  item={item}
                />
              ))}
            </ul>

            {breakdown.sharesBasis === "positive_only" ? (
              <p
                className="mt-4 text-xs text-muted-foreground"
                data-testid="spending-shares-note"
              >
                Shares are of positive spending (refunds are excluded from the
                donut).
              </p>
            ) : null}

            {breakdown.sharesBasis === "none" ? (
              <p
                className="mt-4 text-xs text-muted-foreground"
                data-testid="spending-shares-note"
              >
                No positive spending in this period; shares are omitted.
              </p>
            ) : null}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
