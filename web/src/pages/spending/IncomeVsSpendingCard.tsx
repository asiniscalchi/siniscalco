import { useId, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  DefaultZIndexes,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  CASH_FLOW_OCCASIONAL_INCOME_COLOR,
  CASH_FLOW_REGULAR_INCOME_COLOR,
  CASH_FLOW_SPENDING_COLOR,
} from "@/lib/colors";
import { formatMoney } from "@/lib/format-money";
import { MoneyText } from "@/lib/money";
import { useUiState } from "@/lib/ui-state";

import {
  type CashFlowDifference,
  type CashFlowModel,
  type CashFlowMonthNet,
  type CashFlowMonthPoint,
  type CashFlowSelectionId,
  type CashFlowSourceItem,
  type SpendingLoadStatus,
} from "./cash-flow-model";
import {
  CHART_HEIGHT,
  computeColumnTotalLayout,
  formatColumnTotal,
  roundedTopRectPath,
  X_AXIS_HEIGHT_COMPACT,
  X_AXIS_HEIGHT_WITH_PARTIAL,
} from "./chart-layout";
import {
  ColumnTotalText,
  MonthAxisTick,
  PartialStripePattern,
} from "./SpendingChartParts";
import {
  formatSpendingMonth,
  formatSpendingMonthShort,
} from "./spending-model";

interface CashFlowChartDatum extends CashFlowMonthPoint {
  axisLabel: string;
  incomeTotalLabel: string | null;
  spendingTotalLabel: string | null;
  incomeRemainingDraw: number;
  spendingRemainingDraw: number;
}

interface BarRenderProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  payload?: CashFlowChartDatum;
  parentViewBox?: { width?: number };
}

interface TickRenderProps {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string };
}

const BAR_GAP = 2;
const BAR_CATEGORY_GAP = "14%";
const MAX_BAR_SIZE = 36;
const LABEL_GUTTER_PX = 4;
const SUFFIX_SPLIT_STEP_WIDTH = 56;
const PARTIAL_PATTERN_FILL_OPACITY = 0.3;

const PARTIAL_SERIES = [
  {
    key: "regular",
    label: "Regular income",
    color: CASH_FLOW_REGULAR_INCOME_COLOR,
    strokeOpacity: 0.85,
  },
  {
    key: "occasional",
    label: "Occasional income",
    color: CASH_FLOW_OCCASIONAL_INCOME_COLOR,
    strokeOpacity: 0.85,
  },
  {
    key: "spending",
    label: "Spending",
    color: CASH_FLOW_SPENDING_COLOR,
    strokeOpacity: 0.85,
  },
] as const;

type SeriesKey = (typeof PARTIAL_SERIES)[number]["key"];

const SERIES_COLOR: Record<SeriesKey, string> = {
  regular: CASH_FLOW_REGULAR_INCOME_COLOR,
  occasional: CASH_FLOW_OCCASIONAL_INCOME_COLOR,
  spending: CASH_FLOW_SPENDING_COLOR,
};

const SPENDING_MISSING_COPY: Record<
  SpendingLoadStatus,
  {
    aria: string;
    badge: string;
    detail: string;
    table: string;
  }
> = {
  loading: {
    aria: "spending is loading",
    badge: "Loading spending…",
    detail: "Monthly spending is loading, so no difference is shown yet.",
    table: "Loading",
  },
  unavailable: {
    aria: "spending could not be loaded",
    badge: "Spending could not be loaded",
    detail: "Spending could not be loaded, so no difference is shown.",
    table: "Unavailable",
  },
  ready: {
    aria: "spending not loaded",
    badge: "Spending not loaded",
    detail: "Spending is missing for this month, so no difference is shown.",
    table: "Not loaded",
  },
};

function differenceLabel(diff: CashFlowDifference): string {
  switch (diff.kind) {
    case "from_savings":
      return "From savings";
    case "put_aside":
      return "Put aside";
    case "even":
      return "Even";
  }
}

function differenceToneClass(
  diff: CashFlowDifference,
  hideValues: boolean,
): string {
  if (hideValues) {
    return "text-foreground";
  }
  switch (diff.kind) {
    case "from_savings":
      return "text-amber-700 dark:text-amber-400";
    case "put_aside":
      return "text-emerald-700 dark:text-emerald-400";
    case "even":
      return "text-foreground";
  }
}

function formatDifferencePhrase(
  diff: CashFlowDifference,
  hideValues: boolean,
  perMonth = false,
): string {
  const amount = formatMoney(diff.magnitude, diff.currency, hideValues).text;
  return `${differenceLabel(diff)} ${amount}${perMonth ? "/mo" : ""}`;
}

function formatNetSummary(
  net: CashFlowMonthNet,
  hideValues: boolean,
  perMonth = false,
): string {
  const regularPhrase = formatDifferencePhrase(
    net.regularOnly,
    hideValues,
    perMonth,
  );
  if (net.regularOnly.signedMicros === net.all.signedMicros) {
    return regularPhrase;
  }
  return `regular income only ${regularPhrase}, all income ${formatDifferencePhrase(net.all, hideValues, perMonth)}`;
}

function DifferenceSummaryRows({
  net,
  hideValues,
  perMonth = false,
}: {
  net: CashFlowMonthNet;
  hideValues: boolean;
  perMonth?: boolean;
}) {
  const hasSeparateAllIncome =
    net.regularOnly.signedMicros !== net.all.signedMicros;
  const suffix = perMonth ? (
    <span className="text-xs font-normal text-muted-foreground">/mo</span>
  ) : null;

  return (
    <>
      <div
        className="flex flex-wrap items-baseline justify-between gap-2"
        data-testid="cash-flow-difference-primary"
      >
        <span className="text-xs font-medium text-foreground">
          {hasSeparateAllIncome ? "Regular income only" : "Difference"}
        </span>
        <span
          className={`text-base font-semibold ${differenceToneClass(net.regularOnly, hideValues)}`}
        >
          {differenceLabel(net.regularOnly)}{" "}
          <MoneyText
            currency={net.regularOnly.currency}
            hidden={hideValues}
            value={net.regularOnly.magnitude}
          />
          {suffix}
        </span>
      </div>
      {hasSeparateAllIncome ? (
        <div
          className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/50 pt-2 text-xs"
          data-testid="cash-flow-difference-secondary"
        >
          <span className="text-muted-foreground">All income</span>
          <span
            className={`font-medium ${differenceToneClass(net.all, hideValues)}`}
          >
            {differenceLabel(net.all)}{" "}
            <MoneyText
              currency={net.all.currency}
              hidden={hideValues}
              value={net.all.magnitude}
            />
            {suffix}
          </span>
        </div>
      ) : null}
    </>
  );
}

function IncomeSplitRow({
  regular,
  occasional,
  currency,
  hideValues,
}: {
  regular: string;
  occasional: string;
  currency: string;
  hideValues: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-block h-2 w-2 shrink-0 rounded-xs"
          style={{ backgroundColor: CASH_FLOW_REGULAR_INCOME_COLOR }}
        />
        <span>
          Regular:{" "}
          <MoneyText
            className="font-medium text-foreground"
            currency={currency}
            hidden={hideValues}
            value={regular}
          />
        </span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-block h-2 w-2 shrink-0 rounded-xs"
          style={{ backgroundColor: CASH_FLOW_OCCASIONAL_INCOME_COLOR }}
        />
        <span>
          Occasional:{" "}
          <MoneyText
            className="font-medium text-foreground"
            currency={currency}
            hidden={hideValues}
            value={occasional}
          />
        </span>
      </span>
    </div>
  );
}

function CashFlowPartialLegendSwatch() {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const idPrefix = `cash-flow-legend-partial-${rawId}`;
  const clipId = `${idPrefix}-clip`;

  return (
    <svg
      aria-hidden="true"
      className="h-3 w-3 shrink-0"
      data-testid="cash-flow-partial-swatch"
      viewBox="0 0 12 12"
    >
      <defs>
        <clipPath id={clipId}>
          <rect height={10.5} rx={1.5} width={10.5} x={0.75} y={0.75} />
        </clipPath>
        {PARTIAL_SERIES.map((series) => (
          <PartialStripePattern
            key={series.key}
            color={series.color}
            fillOpacity={PARTIAL_PATTERN_FILL_OPACITY}
            id={`${idPrefix}-${series.key}`}
            size={4}
            strokeOpacity={series.strokeOpacity}
            strokeWidth={1.3}
          />
        ))}
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect
          fill={`url(#${idPrefix}-regular)`}
          height={10.5}
          width={5.25}
          x={0.75}
          y={0.75}
        />
        <rect
          fill={`url(#${idPrefix}-spending)`}
          height={10.5}
          width={5.25}
          x={6}
          y={0.75}
        />
      </g>
      <rect
        fill="none"
        height={10.5}
        rx={1.5}
        stroke={CASH_FLOW_REGULAR_INCOME_COLOR}
        strokeDasharray="2.5 1.5"
        strokeWidth={1}
        width={10.5}
        x={0.75}
        y={0.75}
      />
    </svg>
  );
}

function SourcesList({
  sources,
  currency,
  hideValues,
  perMonth,
  emptyMessage,
}: {
  sources: CashFlowSourceItem[];
  currency: string;
  hideValues: boolean;
  perMonth: boolean;
  emptyMessage: string;
}) {
  if (sources.length === 0) {
    return <p className="text-xs text-muted-foreground">{emptyMessage}</p>;
  }

  return (
    <ul className="min-w-0 space-y-2">
      {sources.map((item) => (
        <li
          key={item.key}
          className="flex min-w-0 items-start justify-between gap-3"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <span
              aria-hidden="true"
              className="mt-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full"
              style={{
                backgroundColor: item.isOccasional
                  ? CASH_FLOW_OCCASIONAL_INCOME_COLOR
                  : CASH_FLOW_REGULAR_INCOME_COLOR,
              }}
            />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 wrap-anywhere text-sm font-medium text-foreground">
                {item.source}
              </span>
              {item.isOccasional ? (
                <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                  Occasional
                </span>
              ) : null}
            </div>
          </div>
          <div className="shrink-0 text-right text-sm font-medium text-foreground">
            <MoneyText
              currency={currency}
              hidden={hideValues}
              value={item.amount}
            />
            {perMonth ? (
              <span className="text-xs font-normal text-muted-foreground">
                /mo
              </span>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function IncomeEmptyCard() {
  return (
    <Card
      className="min-w-0 bg-background"
      data-testid="cash-flow-empty-income"
    >
      <CardHeader>
        <CardTitle>Income vs spending</CardTitle>
        <CardDescription>No monthly income recorded yet.</CardDescription>
      </CardHeader>
    </Card>
  );
}

export function IncomeVsSpendingCard({
  model,
  spendingStatus = "ready",
}: {
  model: CashFlowModel;
  spendingStatus?: SpendingLoadStatus;
}) {
  const { hideValues } = useUiState();
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const idPrefix = `cash-flow-${rawId}`;
  const [userSelection, setUserSelection] =
    useState<CashFlowSelectionId | null>(null);

  const validMonthKeys = useMemo(
    () => new Set(model.months.map((m) => m.month)),
    [model.months],
  );

  const selectedId: CashFlowSelectionId =
    userSelection !== null &&
    ((userSelection === "average" && model.average !== null) ||
      validMonthKeys.has(userSelection))
      ? userSelection
      : model.defaultSelection;

  const chartData = useMemo<CashFlowChartDatum[]>(
    () =>
      model.months.map((item, index) => ({
        ...item,
        axisLabel: formatSpendingMonthShort(
          item.month,
          index > 0 ? model.months[index - 1].month : undefined,
        ),
        incomeTotalLabel: item.income
          ? formatColumnTotal(
              item.income.totalMicros,
              item.income.currency,
              hideValues,
            )
          : null,
        spendingTotalLabel: item.spending
          ? formatColumnTotal(
              item.spending.totalMicros,
              item.spending.currency,
              hideValues,
            )
          : null,
        incomeRemainingDraw: Math.max(0.01, model.yMax - item.incomeDraw),
        spendingRemainingDraw: Math.max(0.01, model.yMax - item.spendingDraw),
      })),
    [model.months, model.yMax, hideValues],
  );

  const monthByKey = useMemo(
    () => new Map(chartData.map((m) => [m.month, m])),
    [chartData],
  );

  const allTotalLabels = useMemo(() => {
    const labels: string[] = [];
    for (const datum of chartData) {
      if (datum.incomeTotalLabel !== null) {
        labels.push(datum.incomeTotalLabel);
      }
      if (datum.spendingTotalLabel !== null) {
        labels.push(datum.spendingTotalLabel);
      }
    }
    return labels;
  }, [chartData]);

  if (model.months.length === 0) {
    return null;
  }

  const missingSpendingCopy = SPENDING_MISSING_COPY[spendingStatus];
  const activeAverage = selectedId === "average" ? model.average : null;
  const activeMonth =
    monthByKey.get(selectedId) ?? chartData[chartData.length - 1];

  function buildMonthAriaLabel(item: CashFlowChartDatum): string {
    const parts: string[] = [
      formatSpendingMonth(item.month),
      item.isPartial ? "partial month" : "complete month",
      item.income
        ? `income ${formatMoney(item.income.total, item.income.currency, hideValues).text}`
        : "income not loaded",
      item.spending
        ? `spending ${formatMoney(item.spending.total, item.spending.currency, hideValues).text}`
        : missingSpendingCopy.aria,
    ];
    if (item.net) {
      parts.push(formatNetSummary(item.net, hideValues));
    }
    return parts.join(", ");
  }

  function renderMonthSlot(props: BarRenderProps) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!payload) return <g />;

    const isSelected = selectedId === payload.month;
    const pairWidth = width * 2 + BAR_GAP;
    const padX = Math.max(2, Math.min(6, width * 0.16));
    const slotX = Math.max(0, x - padX);
    const slotWidth = pairWidth + padX * 2;
    const slotY = Math.max(0, y - 4);
    const slotHeight = Math.max(0, height + 4);

    return (
      <g
        aria-label={buildMonthAriaLabel(payload)}
        aria-pressed={isSelected}
        className="cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        data-partial={payload.isPartial ? "true" : "false"}
        data-selected={isSelected ? "true" : "false"}
        data-testid={`cash-flow-column-${payload.month}`}
        onClick={() => setUserSelection(payload.month)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setUserSelection(payload.month);
          }
        }}
        role="button"
        tabIndex={0}
      >
        <rect
          fill={isSelected ? "var(--accent)" : "transparent"}
          fillOpacity={isSelected ? 0.55 : 0}
          height={slotHeight}
          rx={6}
          stroke={isSelected ? "var(--foreground)" : "none"}
          strokeOpacity={isSelected ? 0.35 : 0}
          strokeWidth={isSelected ? 1.5 : 0}
          width={slotWidth}
          x={slotX}
          y={slotY}
        />
      </g>
    );
  }

  function renderSegmentBar(props: BarRenderProps, kind: SeriesKey) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!payload || width <= 0 || height <= 0) return <g />;

    const color = SERIES_COLOR[kind];
    const fill = payload.isPartial
      ? `url(#${idPrefix}-partial-${kind})`
      : color;

    const hasCapAbove = kind === "regular" && payload.occasionalDraw > 0;
    const d = hasCapAbove
      ? `M${x},${y} h${width} v${height} h${-width} Z`
      : roundedTopRectPath(x, y, width, height, 3);

    return (
      <path
        className="cursor-pointer"
        d={d}
        data-partial={payload.isPartial ? "true" : "false"}
        data-testid={`cash-flow-bar-${kind}-${payload.month}`}
        fill={fill}
        filter={hideValues ? `url(#${idPrefix}-hide-blur)` : undefined}
        onClick={() => setUserSelection(payload.month)}
        stroke={payload.isPartial ? color : "none"}
        strokeDasharray={payload.isPartial ? "4 3" : undefined}
        strokeWidth={payload.isPartial ? 1.25 : 0}
      />
    );
  }

  function renderRemainingSpacer(
    props: BarRenderProps,
    side: "income" | "spending",
  ) {
    const { x = 0, y = 0, width = 0, height = 0, payload, parentViewBox } = props;
    if (!payload || width <= 0) return <g />;

    const label =
      side === "income" ? payload.incomeTotalLabel : payload.spendingTotalLabel;
    const slotWidth = parentViewBox?.width
      ? parentViewBox.width / chartData.length
      : width * 2 + BAR_GAP + 12;
    const innerStep = width + BAR_GAP;
    const minStep = Math.min(innerStep, Math.max(0, slotWidth - innerStep));
    const layout = computeColumnTotalLayout(allTotalLabels, minStep, {
      gutterPx: LABEL_GUTTER_PX,
      splitStepWidth: SUFFIX_SPLIT_STEP_WIDTH,
      hideWhenTooSmall: true,
    });
    const isSelected = selectedId === payload.month;

    return (
      <g
        className="cursor-pointer"
        onClick={() => setUserSelection(payload.month)}
      >
        <rect
          fill="transparent"
          height={Math.max(0, height)}
          width={width}
          x={x}
          y={y}
        />
        {layout.showTotals && label !== null ? (
          <ColumnTotalText
            barTopY={y + height}
            centerX={x + width / 2}
            fill={isSelected ? "var(--foreground)" : "var(--muted-foreground)"}
            fontSize={layout.fontSize}
            isSelected={isSelected}
            label={label}
            shouldSplitSuffix={layout.shouldSplitSuffix}
            testId={`cash-flow-${side}-total-${payload.month}`}
          />
        ) : null}
      </g>
    );
  }

  function renderMonthTick(props: TickRenderProps) {
    const month = props.payload?.value ?? "";
    const item = monthByKey.get(month);

    return (
      <MonthAxisTick
        axisLabel={item?.axisLabel ?? formatSpendingMonth(month)}
        isPartial={item?.isPartial ?? false}
        isSelected={selectedId === month}
        onSelect={() => setUserSelection(month)}
        partialTestId={`cash-flow-partial-${month}`}
        x={Number(props.x ?? 0)}
        y={Number(props.y ?? 0)}
      />
    );
  }

  return (
    <Card className="min-w-0 bg-background" data-testid="cash-flow-card">
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>Income vs spending</CardTitle>
          <span className="text-xs text-muted-foreground">
            {model.months.length === 1
              ? "Last month"
              : `Last ${model.months.length} months`}
            {model.hasMultipleCurrencies ? " · scaled per currency" : ""}
          </span>
        </div>
      </CardHeader>

      <CardContent className="flex min-w-0 flex-col gap-4 px-3 pb-5 pt-4 sm:px-6">
        <div
          aria-label="Income vs spending legend"
          className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground"
          data-testid="cash-flow-legend"
        >
          {PARTIAL_SERIES.map((series) => (
            <span key={series.key} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs"
                data-color={series.color}
                style={{ backgroundColor: series.color }}
              />
              <span>{series.label}</span>
            </span>
          ))}
          {model.hasAnyPartial ? (
            <span className="inline-flex items-center gap-1.5">
              <CashFlowPartialLegendSwatch />
              <span>Partial</span>
            </span>
          ) : null}
          {model.average ? (
            <button
              aria-pressed={activeAverage !== null}
              className={`inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                activeAverage !== null
                  ? "bg-accent text-foreground ring-1 ring-foreground/30"
                  : "hover:text-foreground"
              }`}
              data-testid="cash-flow-average-button"
              onClick={() => setUserSelection("average")}
              type="button"
            >
              Average ({model.average.monthsUsed.length} mo)
            </button>
          ) : null}
        </div>

        {!model.average && model.averageUnavailableReason ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="cash-flow-average-unavailable"
          >
            {model.averageUnavailableReason}
          </p>
        ) : null}

        <div
          className="min-w-0 w-full overflow-hidden [&_*:not([role='button'])]:outline-none"
          data-hidden={hideValues ? "true" : "false"}
          data-testid="cash-flow-chart-bars"
        >
          <ResponsiveContainer
            height={CHART_HEIGHT}
            initialDimension={{ width: 600, height: CHART_HEIGHT }}
            width="100%"
          >
            <BarChart
              accessibilityLayer={false}
              barCategoryGap={BAR_CATEGORY_GAP}
              barGap={BAR_GAP}
              data={chartData}
              margin={{ top: 22, right: 6, left: 6, bottom: 0 }}
            >
              <defs>
                {PARTIAL_SERIES.map((series) => (
                  <PartialStripePattern
                    key={series.key}
                    color={series.color}
                    fillOpacity={PARTIAL_PATTERN_FILL_OPACITY}
                    id={`${idPrefix}-partial-${series.key}`}
                    size={6}
                    strokeOpacity={series.strokeOpacity}
                    strokeWidth={1.5}
                  />
                ))}
                <filter id={`${idPrefix}-hide-blur`}>
                  <feGaussianBlur stdDeviation="3" />
                </filter>
              </defs>
              <CartesianGrid
                stroke="var(--border)"
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis
                axisLine={{ stroke: "var(--border)" }}
                dataKey="month"
                height={
                  model.hasAnyPartial
                    ? X_AXIS_HEIGHT_WITH_PARTIAL
                    : X_AXIS_HEIGHT_COMPACT
                }
                interval={0}
                tick={renderMonthTick}
                tickLine={false}
                tickMargin={0}
                tickSize={0}
              />
              <YAxis domain={[0, model.yMax]} hide />

              <Bar
                dataKey="regularDraw"
                isAnimationActive={false}
                maxBarSize={MAX_BAR_SIZE}
                name="Regular income"
                shape={(props: BarRenderProps) =>
                  renderSegmentBar(props, "regular")
                }
                stackId="income"
              />
              <Bar
                dataKey="occasionalDraw"
                isAnimationActive={false}
                maxBarSize={MAX_BAR_SIZE}
                name="Occasional income"
                shape={(props: BarRenderProps) =>
                  renderSegmentBar(props, "occasional")
                }
                stackId="income"
              />
              <Bar
                background={renderMonthSlot}
                dataKey="incomeRemainingDraw"
                isAnimationActive={false}
                legendType="none"
                maxBarSize={MAX_BAR_SIZE}
                shape={(props: BarRenderProps) =>
                  renderRemainingSpacer(props, "income")
                }
                stackId="income"
                zIndex={DefaultZIndexes.label}
              />

              <Bar
                dataKey="spendingDraw"
                isAnimationActive={false}
                maxBarSize={MAX_BAR_SIZE}
                name="Spending"
                shape={(props: BarRenderProps) =>
                  renderSegmentBar(props, "spending")
                }
                stackId="spending"
              />
              <Bar
                dataKey="spendingRemainingDraw"
                isAnimationActive={false}
                legendType="none"
                maxBarSize={MAX_BAR_SIZE}
                shape={(props: BarRenderProps) =>
                  renderRemainingSpacer(props, "spending")
                }
                stackId="spending"
                zIndex={DefaultZIndexes.label}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {activeAverage ? (
          <div
            className="min-w-0 space-y-4 border-t border-border/60 pt-4"
            data-testid="cash-flow-detail"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span
                className="text-sm font-semibold text-foreground"
                data-testid="cash-flow-detail-title"
              >
                Average ({activeAverage.monthsUsed.length} complete months)
              </span>
              <span
                className="text-xs text-muted-foreground"
                data-testid="cash-flow-average-months"
              >
                {activeAverage.monthsUsed.map(formatSpendingMonth).join(", ")}
              </span>
            </div>

            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5 rounded-lg border border-border/60 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span>Income</span>
                  <span className="text-sm font-semibold text-foreground">
                    <MoneyText
                      currency={activeAverage.currency}
                      hidden={hideValues}
                      value={activeAverage.incomeTotal}
                    />
                    <span className="text-xs font-normal text-muted-foreground">
                      /mo
                    </span>
                  </span>
                </div>
                <IncomeSplitRow
                  currency={activeAverage.currency}
                  hideValues={hideValues}
                  occasional={activeAverage.occasionalIncome}
                  regular={activeAverage.regularIncome}
                />
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/50 pt-1.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-2 w-2 shrink-0 rounded-xs"
                      style={{ backgroundColor: CASH_FLOW_SPENDING_COLOR }}
                    />
                    <span>Spending</span>
                  </span>
                  <span className="text-sm font-semibold text-foreground">
                    <MoneyText
                      currency={activeAverage.currency}
                      hidden={hideValues}
                      value={activeAverage.spendingTotal}
                    />
                    <span className="text-xs font-normal text-muted-foreground">
                      /mo
                    </span>
                  </span>
                </div>
              </div>

              <div
                className="min-w-0 space-y-2 rounded-lg border border-border/60 p-3"
                data-testid="cash-flow-difference"
              >
                <DifferenceSummaryRows
                  hideValues={hideValues}
                  net={activeAverage.net}
                  perMonth
                />
              </div>
            </div>

            <div className="min-w-0 space-y-2" data-testid="cash-flow-sources">
              <div className="text-xs font-medium text-muted-foreground">
                Income sources (monthly avg)
              </div>
              <SourcesList
                currency={activeAverage.currency}
                emptyMessage="No income recorded in these months."
                hideValues={hideValues}
                perMonth
                sources={activeAverage.sources}
              />
            </div>
          </div>
        ) : (
          <div
            className="min-w-0 space-y-4 border-t border-border/60 pt-4"
            data-testid="cash-flow-detail"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="text-sm font-semibold text-foreground"
                  data-testid="cash-flow-detail-title"
                >
                  {formatSpendingMonth(activeMonth.month)}
                </span>
                {activeMonth.isPartial ? (
                  <span
                    className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                    data-testid="cash-flow-detail-partial-badge"
                  >
                    Partial
                  </span>
                ) : null}
              </div>
              {activeMonth.isPartial ? (
                <span className="text-xs text-muted-foreground">
                  Partial month · not included in average
                </span>
              ) : null}
            </div>

            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5 rounded-lg border border-border/60 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span>Income</span>
                  {activeMonth.income ? (
                    <MoneyText
                      className="text-sm font-semibold text-foreground"
                      currency={activeMonth.income.currency}
                      hidden={hideValues}
                      value={activeMonth.income.total}
                    />
                  ) : (
                    <span
                      className="text-xs font-medium text-muted-foreground"
                      data-testid="cash-flow-missing-income"
                    >
                      Income not loaded
                    </span>
                  )}
                </div>

                {activeMonth.income && activeMonth.income.sources.length > 0 ? (
                  <IncomeSplitRow
                    currency={activeMonth.income.currency}
                    hideValues={hideValues}
                    occasional={activeMonth.income.occasional}
                    regular={activeMonth.income.regular}
                  />
                ) : null}

                <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/50 pt-1.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-2 w-2 shrink-0 rounded-xs"
                      style={{ backgroundColor: CASH_FLOW_SPENDING_COLOR }}
                    />
                    <span>Spending</span>
                  </span>
                  {activeMonth.spending ? (
                    <MoneyText
                      className="text-sm font-semibold text-foreground"
                      currency={activeMonth.spending.currency}
                      hidden={hideValues}
                      value={activeMonth.spending.total}
                    />
                  ) : (
                    <span
                      className="text-xs font-medium text-muted-foreground"
                      data-testid="cash-flow-missing-spending"
                    >
                      {missingSpendingCopy.badge}
                    </span>
                  )}
                </div>
              </div>

              <div
                className="min-w-0 space-y-2 rounded-lg border border-border/60 p-3"
                data-testid="cash-flow-difference"
              >
                {activeMonth.net ? (
                  <DifferenceSummaryRows
                    hideValues={hideValues}
                    net={activeMonth.net}
                  />
                ) : activeMonth.hasCurrencyMismatch ? (
                  <p className="text-xs text-muted-foreground">
                    Income and spending are in different currencies, so no
                    difference is shown.
                  </p>
                ) : !activeMonth.income ? (
                  <p className="text-xs text-muted-foreground">
                    Income is missing for this month, so no difference is shown.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {missingSpendingCopy.detail}
                  </p>
                )}
              </div>
            </div>

            <div className="min-w-0 space-y-2" data-testid="cash-flow-sources">
              <div className="text-xs font-medium text-muted-foreground">
                Income sources
              </div>
              {activeMonth.income ? (
                <SourcesList
                  currency={activeMonth.income.currency}
                  emptyMessage="No income recorded for this month."
                  hideValues={hideValues}
                  perMonth={false}
                  sources={activeMonth.income.sources}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  Income has not been loaded for this month.
                </p>
              )}
            </div>
          </div>
        )}

        <div className="sr-only">
          <table data-testid="cash-flow-table">
            <caption>
              Monthly income and spending
              {model.average
                ? ` (average of ${model.average.monthsUsed.map(formatSpendingMonth).join(", ")}: ${formatNetSummary(model.average.net, hideValues, true)})`
                : ""}
            </caption>
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Status</th>
                <th scope="col">Income</th>
                <th scope="col">Regular income</th>
                <th scope="col">Occasional income</th>
                <th scope="col">Spending</th>
                <th scope="col">Difference</th>
              </tr>
            </thead>
            <tbody>
              {chartData.map((item) => (
                <tr key={item.month}>
                  <td>{formatSpendingMonth(item.month)}</td>
                  <td>{item.isPartial ? "Partial" : "Complete"}</td>
                  <td>
                    {item.income
                      ? formatMoney(
                          item.income.total,
                          item.income.currency,
                          hideValues,
                        ).text
                      : "Not loaded"}
                  </td>
                  <td>
                    {item.income
                      ? formatMoney(
                          item.income.regular,
                          item.income.currency,
                          hideValues,
                        ).text
                      : "—"}
                  </td>
                  <td>
                    {item.income
                      ? formatMoney(
                          item.income.occasional,
                          item.income.currency,
                          hideValues,
                        ).text
                      : "—"}
                  </td>
                  <td>
                    {item.spending
                      ? formatMoney(
                          item.spending.total,
                          item.spending.currency,
                          hideValues,
                        ).text
                      : missingSpendingCopy.table}
                  </td>
                  <td>
                    {item.net ? formatNetSummary(item.net, hideValues) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
