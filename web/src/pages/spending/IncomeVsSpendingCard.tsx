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
  type CashFlowMonthPoint,
  type CashFlowSelectionId,
  type CashFlowSourceItem,
} from "./cash-flow-model";
import {
  DECIMAL_SCALE,
  divideExact,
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

const CHART_HEIGHT = 212;
const BAR_GAP = 2;
const BAR_CATEGORY_GAP = "14%";
const MAX_BAR_SIZE = 36;
const LABEL_FONT_SIZE = 10;
const MIN_LABEL_FONT_SIZE = 7.5;
const LABEL_GUTTER_PX = 4;
const SUFFIX_SPLIT_STEP_WIDTH = 56;
const MICRO_UNIT_SCALE = 10n ** BigInt(DECIMAL_SCALE);
const WHOLE_UNIT_MONEY_OPTIONS = {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
} as const;
const X_AXIS_HEIGHT_COMPACT = 20;
const X_AXIS_HEIGHT_WITH_PARTIAL = 36;
const PARTIAL_PATTERN_FILL_OPACITY = 0.3;

const PARTIAL_SERIES = [
  {
    key: "regular",
    color: CASH_FLOW_REGULAR_INCOME_COLOR,
    strokeOpacity: 0.85,
  },
  {
    key: "occasional",
    color: CASH_FLOW_OCCASIONAL_INCOME_COLOR,
    strokeOpacity: 0.85,
  },
  {
    key: "spending",
    color: CASH_FLOW_SPENDING_COLOR,
    strokeOpacity: 0.85,
  },
] as const;

type SeriesKey = (typeof PARTIAL_SERIES)[number]["key"];

function formatColumnTotal(
  totalMicros: bigint,
  currency: string,
  hideValues: boolean,
): string {
  const wholeUnits = divideExact(totalMicros, MICRO_UNIT_SCALE).toString();
  return formatMoney(
    wholeUnits,
    currency,
    hideValues,
    WHOLE_UNIT_MONEY_OPTIONS,
  ).text;
}

function estimateLabelEmWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ch === "," || ch === ".") {
      width += 0.32;
    } else if (ch === "-" || ch === "+" || ch === " ") {
      width += 0.45;
    } else if (ch >= "0" && ch <= "9") {
      width += 0.64;
    } else {
      width += 0.7;
    }
  }
  return width;
}

function computeTotalsLayout(
  labels: string[],
  barWidth: number,
  slotWidth: number,
): { showTotals: boolean; fontSize: number; shouldSplitSuffix: boolean } {
  const innerStep = barWidth + BAR_GAP;
  const outerStep = Math.max(0, slotWidth - innerStep);
  const minStep = Math.min(innerStep, outerStep);
  const shouldSplitSuffix = minStep < SUFFIX_SPLIT_STEP_WIDTH;

  let maxEm = 0;
  for (const label of labels) {
    const parts = label.includes(" ") ? label.split(" ") : null;
    const lines =
      shouldSplitSuffix && parts !== null && parts.length === 2
        ? parts
        : [label];
    for (const line of lines) {
      maxEm = Math.max(maxEm, estimateLabelEmWidth(line));
    }
  }

  if (maxEm <= 0) {
    return { showTotals: false, fontSize: LABEL_FONT_SIZE, shouldSplitSuffix };
  }

  const availablePx = minStep - LABEL_GUTTER_PX;
  if (availablePx <= 0) {
    return { showTotals: false, fontSize: LABEL_FONT_SIZE, shouldSplitSuffix };
  }

  const stepped = Math.floor((availablePx / maxEm) * 2) / 2;
  if (stepped < MIN_LABEL_FONT_SIZE) {
    return { showTotals: false, fontSize: LABEL_FONT_SIZE, shouldSplitSuffix };
  }

  return {
    showTotals: true,
    fontSize: Math.min(LABEL_FONT_SIZE, stepped),
    shouldSplitSuffix,
  };
}

function roundedTopRectPath(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): string {
  const r = Math.min(radius, width / 2, height);
  if (r <= 0) {
    return `M${x},${y} h${width} v${height} h${-width} Z`;
  }
  return [
    `M${x},${y + r}`,
    `Q${x},${y} ${x + r},${y}`,
    `L${x + width - r},${y}`,
    `Q${x + width},${y} ${x + width},${y + r}`,
    `L${x + width},${y + height}`,
    `L${x},${y + height}`,
    "Z",
  ].join(" ");
}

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
          <pattern
            key={series.key}
            height={4}
            id={`${idPrefix}-${series.key}`}
            patternTransform="rotate(45)"
            patternUnits="userSpaceOnUse"
            width={4}
          >
            <rect
              fill={series.color}
              fillOpacity={PARTIAL_PATTERN_FILL_OPACITY}
              height={4}
              width={4}
            />
            <line
              stroke={series.color}
              strokeOpacity={series.strokeOpacity}
              strokeWidth={1.3}
              x1={0}
              x2={0}
              y1={0}
              y2={4}
            />
          </pattern>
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
  spendingUnavailable = false,
}: {
  model: CashFlowModel;
  spendingUnavailable?: boolean;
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
        incomeTotalLabel:
          item.hasIncome &&
          item.incomeTotalMicros !== null &&
          item.incomeCurrency !== null
            ? formatColumnTotal(
                item.incomeTotalMicros,
                item.incomeCurrency,
                hideValues,
              )
            : null,
        spendingTotalLabel:
          item.hasSpending &&
          item.spendingTotalMicros !== null &&
          item.spendingCurrency !== null
            ? formatColumnTotal(
                item.spendingTotalMicros,
                item.spendingCurrency,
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

  const isAverageSelected =
    selectedId === "average" && model.average !== null;
  const selectedMonth = !isAverageSelected
    ? (monthByKey.get(selectedId) ?? chartData[chartData.length - 1])
    : null;

  function buildMonthAriaLabel(item: CashFlowChartDatum): string {
    const parts: string[] = [
      formatSpendingMonth(item.month),
      item.isPartial ? "partial month" : "complete month",
    ];
    if (
      item.hasIncome &&
      item.incomeTotal !== null &&
      item.incomeCurrency !== null
    ) {
      parts.push(
        `income ${formatMoney(item.incomeTotal, item.incomeCurrency, hideValues).text}`,
      );
    } else {
      parts.push("income not loaded");
    }
    if (
      item.hasSpending &&
      item.spendingTotal !== null &&
      item.spendingCurrency !== null
    ) {
      parts.push(
        `spending ${formatMoney(item.spendingTotal, item.spendingCurrency, hideValues).text}`,
      );
    } else {
      parts.push(
        spendingUnavailable
          ? "spending could not be loaded"
          : "spending not loaded",
      );
    }
    if (item.netAll) {
      parts.push(formatDifferencePhrase(item.netAll, hideValues));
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

    const color =
      kind === "regular"
        ? CASH_FLOW_REGULAR_INCOME_COLOR
        : kind === "occasional"
          ? CASH_FLOW_OCCASIONAL_INCOME_COLOR
          : CASH_FLOW_SPENDING_COLOR;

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
    const slotWidth =
      parentViewBox?.width && chartData.length > 0
        ? parentViewBox.width / chartData.length
        : width * 2 + BAR_GAP + 12;

    const layout = computeTotalsLayout(allTotalLabels, width, slotWidth);
    const centerX = x + width / 2;
    const barTopY = y + height;
    const isSelected = selectedId === payload.month;

    const parts = label && label.includes(" ") ? label.split(" ") : null;
    const shouldSplit =
      layout.shouldSplitSuffix && parts !== null && parts.length === 2;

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
          <text
            className="pointer-events-none select-none tabular-nums"
            data-testid={`cash-flow-${side}-total-${payload.month}`}
            fill={isSelected ? "var(--foreground)" : "var(--muted-foreground)"}
            fontSize={layout.fontSize}
            fontWeight={isSelected ? 600 : 500}
            paintOrder="stroke fill"
            stroke="var(--background)"
            strokeLinejoin="round"
            strokeWidth={4}
            textAnchor="middle"
            x={centerX}
            y={Math.max(11, barTopY - (shouldSplit ? 16 : 6))}
          >
            {shouldSplit ? (
              <>
                <tspan dy="0" x={centerX}>
                  {parts[0]}
                </tspan>
                <tspan dy={Math.ceil(layout.fontSize + 1)} x={centerX}>
                  {parts[1]}
                </tspan>
              </>
            ) : (
              label
            )}
          </text>
        ) : null}
      </g>
    );
  }

  function renderMonthTick(props: TickRenderProps) {
    const x = Number(props.x ?? 0);
    const y = Number(props.y ?? 0);
    const month = props.payload?.value ?? "";
    const item = monthByKey.get(month);
    const isSelected = selectedId === month;
    const isPartial = item?.isPartial ?? false;

    return (
      <g
        className="cursor-pointer"
        onClick={() => setUserSelection(month)}
        transform={`translate(${x},${y})`}
      >
        <text
          className="select-none tabular-nums"
          dy={14}
          fill={isSelected ? "var(--foreground)" : "var(--muted-foreground)"}
          fontSize={LABEL_FONT_SIZE}
          fontWeight={isSelected ? 700 : 500}
          textAnchor="middle"
        >
          {item?.axisLabel ?? formatSpendingMonth(month)}
        </text>
        {isPartial ? (
          <text
            className="select-none"
            data-testid={`cash-flow-partial-${month}`}
            dy={27}
            fill="#d97706"
            fontSize={9}
            fontWeight={600}
            textAnchor="middle"
          >
            Partial
          </text>
        ) : null}
      </g>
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
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs"
              data-color={CASH_FLOW_REGULAR_INCOME_COLOR}
              style={{ backgroundColor: CASH_FLOW_REGULAR_INCOME_COLOR }}
            />
            <span>Regular income</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs"
              data-color={CASH_FLOW_OCCASIONAL_INCOME_COLOR}
              style={{ backgroundColor: CASH_FLOW_OCCASIONAL_INCOME_COLOR }}
            />
            <span>Occasional income</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs"
              data-color={CASH_FLOW_SPENDING_COLOR}
              style={{ backgroundColor: CASH_FLOW_SPENDING_COLOR }}
            />
            <span>Spending</span>
          </span>
          {model.hasAnyPartial ? (
            <span className="inline-flex items-center gap-1.5">
              <CashFlowPartialLegendSwatch />
              <span>Partial</span>
            </span>
          ) : null}
          {model.average ? (
            <button
              aria-pressed={isAverageSelected}
              className={`inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                isAverageSelected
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
                  <pattern
                    key={series.key}
                    height={6}
                    id={`${idPrefix}-partial-${series.key}`}
                    patternTransform="rotate(45)"
                    patternUnits="userSpaceOnUse"
                    width={6}
                  >
                    <rect
                      fill={series.color}
                      fillOpacity={PARTIAL_PATTERN_FILL_OPACITY}
                      height={6}
                      width={6}
                    />
                    <line
                      stroke={series.color}
                      strokeOpacity={series.strokeOpacity}
                      strokeWidth={1.5}
                      x1={0}
                      x2={0}
                      y1={0}
                      y2={6}
                    />
                  </pattern>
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

        {isAverageSelected && model.average ? (
          <div
            className="min-w-0 space-y-4 border-t border-border/60 pt-4"
            data-testid="cash-flow-detail"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span
                className="text-sm font-semibold text-foreground"
                data-testid="cash-flow-detail-title"
              >
                Average ({model.average.monthsUsed.length} complete months)
              </span>
              <span
                className="text-xs text-muted-foreground"
                data-testid="cash-flow-average-months"
              >
                {model.average.monthsUsed.map(formatSpendingMonth).join(", ")}
              </span>
            </div>

            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5 rounded-lg border border-border/60 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span>Income</span>
                  <span className="text-sm font-semibold text-foreground">
                    <MoneyText
                      currency={model.average.currency}
                      hidden={hideValues}
                      value={model.average.incomeTotal}
                    />
                    <span className="text-xs font-normal text-muted-foreground">
                      /mo
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-2 w-2 shrink-0 rounded-xs"
                      style={{
                        backgroundColor: CASH_FLOW_REGULAR_INCOME_COLOR,
                      }}
                    />
                    <span>
                      Regular:{" "}
                      <MoneyText
                        className="font-medium text-foreground"
                        currency={model.average.currency}
                        hidden={hideValues}
                        value={model.average.regularIncome}
                      />
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-2 w-2 shrink-0 rounded-xs"
                      style={{
                        backgroundColor: CASH_FLOW_OCCASIONAL_INCOME_COLOR,
                      }}
                    />
                    <span>
                      Occasional:{" "}
                      <MoneyText
                        className="font-medium text-foreground"
                        currency={model.average.currency}
                        hidden={hideValues}
                        value={model.average.occasionalIncome}
                      />
                    </span>
                  </span>
                </div>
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
                      currency={model.average.currency}
                      hidden={hideValues}
                      value={model.average.spendingTotal}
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
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">All income</span>
                  <span
                    className={`font-semibold ${differenceToneClass(model.average.netAll, hideValues)}`}
                  >
                    {differenceLabel(model.average.netAll)}{" "}
                    <MoneyText
                      currency={model.average.netAll.currency}
                      hidden={hideValues}
                      value={model.average.netAll.magnitude}
                    />
                    <span className="text-xs font-normal text-muted-foreground">
                      /mo
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/50 pt-2 text-xs">
                  <span className="text-muted-foreground">
                    Regular income only
                  </span>
                  <span
                    className={`font-semibold ${differenceToneClass(model.average.netRegularOnly, hideValues)}`}
                  >
                    {differenceLabel(model.average.netRegularOnly)}{" "}
                    <MoneyText
                      currency={model.average.netRegularOnly.currency}
                      hidden={hideValues}
                      value={model.average.netRegularOnly.magnitude}
                    />
                    <span className="text-xs font-normal text-muted-foreground">
                      /mo
                    </span>
                  </span>
                </div>
              </div>
            </div>

            <div className="min-w-0 space-y-2" data-testid="cash-flow-sources">
              <div className="text-xs font-medium text-muted-foreground">
                Income sources (monthly avg)
              </div>
              <SourcesList
                currency={model.average.currency}
                emptyMessage="No income recorded in these months."
                hideValues={hideValues}
                perMonth
                sources={model.average.sources}
              />
            </div>
          </div>
        ) : selectedMonth ? (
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
                  {formatSpendingMonth(selectedMonth.month)}
                </span>
                {selectedMonth.isPartial ? (
                  <span
                    className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                    data-testid="cash-flow-detail-partial-badge"
                  >
                    Partial
                  </span>
                ) : null}
              </div>
              {selectedMonth.isPartial ? (
                <span className="text-xs text-muted-foreground">
                  Partial month · not included in average
                </span>
              ) : null}
            </div>

            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5 rounded-lg border border-border/60 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span>Income</span>
                  {selectedMonth.hasIncome &&
                  selectedMonth.incomeTotal !== null &&
                  selectedMonth.incomeCurrency !== null ? (
                    <MoneyText
                      className="text-sm font-semibold text-foreground"
                      currency={selectedMonth.incomeCurrency}
                      hidden={hideValues}
                      value={selectedMonth.incomeTotal}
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

                {selectedMonth.hasIncome &&
                selectedMonth.incomeCurrency !== null &&
                selectedMonth.regularIncome !== null &&
                selectedMonth.occasionalIncome !== null &&
                selectedMonth.sources.length > 0 ? (
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block h-2 w-2 shrink-0 rounded-xs"
                        style={{
                          backgroundColor: CASH_FLOW_REGULAR_INCOME_COLOR,
                        }}
                      />
                      <span>
                        Regular:{" "}
                        <MoneyText
                          className="font-medium text-foreground"
                          currency={selectedMonth.incomeCurrency}
                          hidden={hideValues}
                          value={selectedMonth.regularIncome}
                        />
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block h-2 w-2 shrink-0 rounded-xs"
                        style={{
                          backgroundColor: CASH_FLOW_OCCASIONAL_INCOME_COLOR,
                        }}
                      />
                      <span>
                        Occasional:{" "}
                        <MoneyText
                          className="font-medium text-foreground"
                          currency={selectedMonth.incomeCurrency}
                          hidden={hideValues}
                          value={selectedMonth.occasionalIncome}
                        />
                      </span>
                    </span>
                  </div>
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
                  {selectedMonth.hasSpending &&
                  selectedMonth.spendingTotal !== null &&
                  selectedMonth.spendingCurrency !== null ? (
                    <MoneyText
                      className="text-sm font-semibold text-foreground"
                      currency={selectedMonth.spendingCurrency}
                      hidden={hideValues}
                      value={selectedMonth.spendingTotal}
                    />
                  ) : (
                    <span
                      className="text-xs font-medium text-muted-foreground"
                      data-testid="cash-flow-missing-spending"
                    >
                      {spendingUnavailable
                        ? "Spending could not be loaded"
                        : "Spending not loaded"}
                    </span>
                  )}
                </div>
              </div>

              <div
                className="min-w-0 space-y-2 rounded-lg border border-border/60 p-3"
                data-testid="cash-flow-difference"
              >
                {selectedMonth.netAll ? (
                  <>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                      <span className="text-muted-foreground">Difference</span>
                      <span
                        className={`text-sm font-semibold ${differenceToneClass(selectedMonth.netAll, hideValues)}`}
                      >
                        {differenceLabel(selectedMonth.netAll)}{" "}
                        <MoneyText
                          currency={selectedMonth.netAll.currency}
                          hidden={hideValues}
                          value={selectedMonth.netAll.magnitude}
                        />
                      </span>
                    </div>
                    {selectedMonth.occasionalIncomeMicros !== null &&
                    selectedMonth.occasionalIncomeMicros !== 0n &&
                    selectedMonth.netRegularOnly ? (
                      <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/50 pt-2 text-xs">
                        <span className="text-muted-foreground">
                          Regular income only
                        </span>
                        <span
                          className={`font-semibold ${differenceToneClass(selectedMonth.netRegularOnly, hideValues)}`}
                        >
                          {differenceLabel(selectedMonth.netRegularOnly)}{" "}
                          <MoneyText
                            currency={selectedMonth.netRegularOnly.currency}
                            hidden={hideValues}
                            value={selectedMonth.netRegularOnly.magnitude}
                          />
                        </span>
                      </div>
                    ) : null}
                  </>
                ) : selectedMonth.hasCurrencyMismatch ? (
                  <p className="text-xs text-muted-foreground">
                    Income and spending are in different currencies, so no
                    difference is shown.
                  </p>
                ) : !selectedMonth.hasIncome ? (
                  <p className="text-xs text-muted-foreground">
                    Income is missing for this month, so no difference is shown.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {spendingUnavailable
                      ? "Spending could not be loaded, so no difference is shown."
                      : "Spending is missing for this month, so no difference is shown."}
                  </p>
                )}
              </div>
            </div>

            <div className="min-w-0 space-y-2" data-testid="cash-flow-sources">
              <div className="text-xs font-medium text-muted-foreground">
                Income sources
              </div>
              {selectedMonth.hasIncome &&
              selectedMonth.incomeCurrency !== null ? (
                <SourcesList
                  currency={selectedMonth.incomeCurrency}
                  emptyMessage="No income recorded for this month."
                  hideValues={hideValues}
                  perMonth={false}
                  sources={selectedMonth.sources}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  Income has not been loaded for this month.
                </p>
              )}
            </div>
          </div>
        ) : null}

        <div className="sr-only">
          <table data-testid="cash-flow-table">
            <caption>
              Monthly income and spending
              {model.average
                ? ` (average of ${model.average.monthsUsed.map(formatSpendingMonth).join(", ")}: all income ${formatDifferencePhrase(model.average.netAll, hideValues, true)}, regular income only ${formatDifferencePhrase(model.average.netRegularOnly, hideValues, true)})`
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
                    {item.hasIncome &&
                    item.incomeTotal !== null &&
                    item.incomeCurrency !== null
                      ? formatMoney(
                          item.incomeTotal,
                          item.incomeCurrency,
                          hideValues,
                        ).text
                      : "Not loaded"}
                  </td>
                  <td>
                    {item.hasIncome &&
                    item.regularIncome !== null &&
                    item.incomeCurrency !== null
                      ? formatMoney(
                          item.regularIncome,
                          item.incomeCurrency,
                          hideValues,
                        ).text
                      : "—"}
                  </td>
                  <td>
                    {item.hasIncome &&
                    item.occasionalIncome !== null &&
                    item.incomeCurrency !== null
                      ? formatMoney(
                          item.occasionalIncome,
                          item.incomeCurrency,
                          hideValues,
                        ).text
                      : "—"}
                  </td>
                  <td>
                    {item.hasSpending &&
                    item.spendingTotal !== null &&
                    item.spendingCurrency !== null
                      ? formatMoney(
                          item.spendingTotal,
                          item.spendingCurrency,
                          hideValues,
                        ).text
                      : spendingUnavailable
                        ? "Unavailable"
                        : "Not loaded"}
                  </td>
                  <td>
                    {item.netAll
                      ? formatDifferencePhrase(item.netAll, hideValues)
                      : "—"}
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
