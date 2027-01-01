import { useId, useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  DefaultZIndexes,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  TREND_EXCEPTIONAL_COLOR,
  TREND_ORDINARY_COLOR,
} from "@/lib/colors";
import { formatMoney } from "@/lib/format-money";
import { MoneyText } from "@/lib/money";
import { useUiState } from "@/lib/ui-state";

import {
  DECIMAL_SCALE,
  divideExact,
  formatSpendingMonth,
  formatSpendingMonthShort,
  type SpendingPeriodId,
  type SpendingTrendModel,
  type TrendMonthPoint,
} from "./spending-model";

interface TrendChartDatum extends TrendMonthPoint {
  axisLabel: string;
  totalLabel: string;
  remainingDraw: number;
}

interface BarRenderProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  payload?: TrendChartDatum;
  parentViewBox?: { width?: number };
}

interface TickRenderProps {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string };
}

interface ReferenceLineShapeProps {
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
}

const CHART_HEIGHT = 212;
const LABEL_FONT_SIZE = 10;
const MIN_LABEL_FONT_SIZE = 7.5;
const LABEL_SLOT_GUTTER_PX = 6;
const SUFFIX_SPLIT_SLOT_WIDTH = 72;
const MICRO_UNIT_SCALE = 10n ** BigInt(DECIMAL_SCALE);
const WHOLE_UNIT_MONEY_OPTIONS = {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
} as const;
const X_AXIS_HEIGHT_COMPACT = 20;
const X_AXIS_HEIGHT_WITH_PARTIAL = 36;
const PARTIAL_PATTERN_FILL_OPACITY = 0.32;
const PARTIAL_PATTERNS = [
  {
    key: "ordinary",
    id: "trend-partial-ordinary",
    color: TREND_ORDINARY_COLOR,
    strokeOpacity: 0.75,
  },
  {
    key: "exceptional",
    id: "trend-partial-exceptional",
    color: TREND_EXCEPTIONAL_COLOR,
    strokeOpacity: 0.85,
  },
] as const;

function PartialLegendSwatch() {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const idPrefix = `trend-legend-partial-${rawId}`;
  const clipId = `${idPrefix}-clip`;

  return (
    <svg
      aria-hidden="true"
      className="h-3 w-3 shrink-0"
      data-testid="spending-trend-partial-swatch"
      viewBox="0 0 12 12"
    >
      <defs>
        <clipPath id={clipId}>
          <rect height={10.5} rx={1.5} width={10.5} x={0.75} y={0.75} />
        </clipPath>
        {PARTIAL_PATTERNS.map((pattern) => (
          <pattern
            key={pattern.key}
            height={4}
            id={`${idPrefix}-${pattern.key}`}
            patternTransform="rotate(45)"
            patternUnits="userSpaceOnUse"
            width={4}
          >
            <rect
              fill={pattern.color}
              fillOpacity={PARTIAL_PATTERN_FILL_OPACITY}
              height={4}
              width={4}
            />
            <line
              stroke={pattern.color}
              strokeOpacity={pattern.strokeOpacity}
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
          fill={`url(#${idPrefix}-exceptional)`}
          height={4.5}
          width={10.5}
          x={0.75}
          y={0.75}
        />
        <rect
          fill={`url(#${idPrefix}-ordinary)`}
          height={6}
          width={10.5}
          x={0.75}
          y={5.25}
        />
      </g>
      <rect
        fill="none"
        height={10.5}
        rx={1.5}
        stroke={TREND_ORDINARY_COLOR}
        strokeDasharray="2.5 1.5"
        strokeWidth={1}
        width={10.5}
        x={0.75}
        y={0.75}
      />
    </svg>
  );
}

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

function computeTotalLabelFontSize(
  labels: string[],
  slotWidth: number,
): number {
  const shouldSplitSuffix = slotWidth < SUFFIX_SPLIT_SLOT_WIDTH;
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
    return LABEL_FONT_SIZE;
  }
  const availablePx = Math.max(16, slotWidth - LABEL_SLOT_GUTTER_PX);
  const stepped = Math.floor((availablePx / maxEm) * 2) / 2;
  return Math.max(MIN_LABEL_FONT_SIZE, Math.min(LABEL_FONT_SIZE, stepped));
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

export function SpendingTrendCard({
  trend,
  selectedPeriod,
  onSelectPeriod,
  hasAverageOption = false,
}: {
  trend: SpendingTrendModel;
  selectedPeriod: SpendingPeriodId;
  onSelectPeriod: (period: SpendingPeriodId) => void;
  hasAverageOption?: boolean;
}) {
  const { hideValues } = useUiState();

  const chartData = useMemo<TrendChartDatum[]>(
    () =>
      trend.months.map((item, index) => ({
        ...item,
        axisLabel: formatSpendingMonthShort(
          item.month,
          index > 0 ? trend.months[index - 1].month : undefined,
        ),
        totalLabel: formatColumnTotal(
          item.totalMicros,
          item.currency,
          hideValues,
        ),
        remainingDraw: Math.max(0.01, trend.yMax - item.totalDraw),
      })),
    [trend.months, trend.yMax, hideValues],
  );

  const monthByKey = useMemo(
    () => new Map(chartData.map((m) => [m.month, m])),
    [chartData],
  );

  if (trend.months.length === 0) {
    return null;
  }

  const averageLine = trend.averageLine;
  const isAverageSelected = selectedPeriod === "average";
  const selectedMonth = monthByKey.get(selectedPeriod) ?? null;

  function buildColumnAriaLabel(item: TrendChartDatum): string {
    const status = item.isPartial ? "partial month" : "complete month";
    const totalText = formatMoney(item.total, item.currency, hideValues).text;
    const ordinaryText = formatMoney(
      item.ordinary,
      item.currency,
      hideValues,
    ).text;
    const exceptionalText = formatMoney(
      item.exceptional,
      item.currency,
      hideValues,
    ).text;
    return `${formatSpendingMonth(item.month)}, ${status}, total ${totalText}, ordinary ${ordinaryText}, exceptional ${exceptionalText}`;
  }

  function renderColumnSlot(props: BarRenderProps) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!payload) return <g />;

    const isSelected = selectedPeriod === payload.month;
    const padX = Math.max(4, Math.min(10, width * 0.14));
    const slotX = Math.max(0, x - padX);
    const slotWidth = width + padX * 2;
    const slotY = Math.max(0, y - 4);
    const slotHeight = Math.max(0, height + 4);

    return (
      <g
        aria-label={buildColumnAriaLabel(payload)}
        aria-pressed={isSelected}
        className="cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        data-partial={payload.isPartial ? "true" : "false"}
        data-selected={isSelected ? "true" : "false"}
        data-testid={`spending-trend-column-${payload.month}`}
        onClick={() => onSelectPeriod(payload.month)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelectPeriod(payload.month);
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

  function renderSegmentBar(
    props: BarRenderProps,
    kind: "ordinary" | "exceptional",
  ) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!payload || width <= 0 || height <= 0) return <g />;

    const isOrdinary = kind === "ordinary";
    const color = isOrdinary ? TREND_ORDINARY_COLOR : TREND_EXCEPTIONAL_COLOR;
    const fill = payload.isPartial
      ? `url(#trend-partial-${kind})`
      : color;
    const d =
      isOrdinary && payload.exceptionalDraw > 0
        ? `M${x},${y} h${width} v${height} h${-width} Z`
        : roundedTopRectPath(x, y, width, height, 4);

    return (
      <path
        className="cursor-pointer"
        d={d}
        fill={fill}
        filter={hideValues ? "url(#trend-hide-blur)" : undefined}
        onClick={() => onSelectPeriod(payload.month)}
        stroke={payload.isPartial ? color : "none"}
        strokeDasharray={payload.isPartial ? "4 3" : undefined}
        strokeWidth={payload.isPartial ? 1.25 : 0}
      />
    );
  }

  function renderRemainingSpacer(props: BarRenderProps) {
    const { x = 0, y = 0, width = 0, height = 0, payload, parentViewBox } = props;
    if (!payload || width <= 0) return <g />;

    const centerX = x + width / 2;
    const barTopY = y + height;
    const label = payload.totalLabel;
    const isNegative = payload.totalMicros < 0n;
    const isSelected = selectedPeriod === payload.month;
    const slotWidth =
      parentViewBox?.width && chartData.length > 0
        ? parentViewBox.width / chartData.length
        : width / 0.64;
    const labelFontSize = computeTotalLabelFontSize(
      chartData.map((d) => d.totalLabel),
      slotWidth,
    );

    // For suffix currencies like "800 CHF" in tight columns, wrap onto two lines.
    const parts = label.includes(" ") ? label.split(" ") : null;
    const shouldSplit =
      parts !== null && parts.length === 2 && slotWidth < SUFFIX_SPLIT_SLOT_WIDTH;

    return (
      <g
        className="cursor-pointer"
        onClick={() => onSelectPeriod(payload.month)}
      >
        <rect
          fill="transparent"
          height={Math.max(0, height)}
          width={width}
          x={x}
          y={y}
        />
        <text
          className="pointer-events-none select-none tabular-nums"
          data-testid={`spending-trend-total-${payload.month}`}
          fill={
            isNegative && !hideValues
              ? "#10b981"
              : isSelected
                ? "var(--foreground)"
                : "var(--muted-foreground)"
          }
          fontSize={labelFontSize}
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
              <tspan dy={Math.ceil(labelFontSize + 1)} x={centerX}>
                {parts[1]}
              </tspan>
            </>
          ) : (
            label
          )}
        </text>
      </g>
    );
  }

  function renderMonthTick(props: TickRenderProps) {
    const x = Number(props.x ?? 0);
    const y = Number(props.y ?? 0);
    const month = props.payload?.value ?? "";
    const item = monthByKey.get(month);
    const isSelected = selectedPeriod === month;
    const isPartial = item?.isPartial ?? false;

    return (
      <g
        className="cursor-pointer"
        onClick={() => onSelectPeriod(month)}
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
            data-testid={`spending-trend-partial-${month}`}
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

  // Custom line shape omits Recharts' default forwarded `y={drawValue}` SVG
  // attribute so the raw average amount never leaks into the DOM markup.
  function renderAverageLineShape({
    x1,
    y1,
    x2,
    y2,
  }: ReferenceLineShapeProps) {
    if (x1 == null || y1 == null || x2 == null || y2 == null) {
      return <g />;
    }
    return (
      <line
        className="recharts-reference-line-line"
        filter={hideValues ? "url(#trend-hide-blur)" : undefined}
        stroke="var(--foreground)"
        strokeDasharray="5 4"
        strokeOpacity={isAverageSelected ? 0.9 : 0.55}
        strokeWidth={isAverageSelected ? 2 : 1.5}
        x1={x1}
        x2={x2}
        y1={y1}
        y2={y2}
      />
    );
  }

  const averageLegendContent = averageLine ? (
    <>
      <span
        aria-hidden="true"
        className="inline-block w-4 border-t-2 border-dashed border-foreground/70"
      />
      <span>
        Average:{" "}
        <MoneyText
          className="font-medium text-foreground"
          currency={averageLine.currency}
          hidden={hideValues}
          value={averageLine.amount}
        />
        /mo
      </span>
    </>
  ) : null;

  return (
    <Card className="min-w-0 bg-background" data-testid="spending-trend-card">
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>Spending trend</CardTitle>
          <span className="text-xs text-muted-foreground">
            {trend.months.length === 1
              ? "Last month"
              : `Last ${trend.months.length} months`}
            {trend.hasMultipleCurrencies ? " · scaled per currency" : ""}
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3 px-3 pb-4 pt-4 sm:px-6">
        <div
          aria-label="Trend legend"
          className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground"
          data-testid="spending-trend-legend"
        >
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs"
              style={{ backgroundColor: TREND_ORDINARY_COLOR }}
            />
            <span>Ordinary</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs"
              style={{ backgroundColor: TREND_EXCEPTIONAL_COLOR }}
            />
            <span>Exceptional</span>
          </span>
          {trend.hasAnyPartial ? (
            <span className="inline-flex items-center gap-1.5">
              <PartialLegendSwatch />
              <span>Partial</span>
            </span>
          ) : null}
          {averageLegendContent ? (
            hasAverageOption ? (
              <button
                aria-pressed={isAverageSelected}
                className={`inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors ${
                  isAverageSelected
                    ? "bg-accent text-foreground ring-1 ring-foreground/30"
                    : "hover:text-foreground"
                }`}
                data-testid="spending-trend-average-legend"
                onClick={() => onSelectPeriod("average")}
                type="button"
              >
                {averageLegendContent}
              </button>
            ) : (
              <span
                className="inline-flex items-center gap-1.5"
                data-testid="spending-trend-average-legend"
              >
                {averageLegendContent}
              </span>
            )
          ) : null}
        </div>

        <div
          className="min-w-0 w-full overflow-hidden [&_*:not([role='button'])]:outline-none"
          data-hidden={hideValues ? "true" : "false"}
          data-testid="spending-trend-chart-bars"
        >
          <ResponsiveContainer
            height={CHART_HEIGHT}
            initialDimension={{ width: 600, height: CHART_HEIGHT }}
            width="100%"
          >
            <BarChart
              accessibilityLayer={false}
              barCategoryGap="18%"
              data={chartData}
              margin={{ top: 22, right: 6, left: 6, bottom: 0 }}
            >
              <defs>
                {PARTIAL_PATTERNS.map((pattern) => (
                  <pattern
                    key={pattern.id}
                    height={6}
                    id={pattern.id}
                    patternTransform="rotate(45)"
                    patternUnits="userSpaceOnUse"
                    width={6}
                  >
                    <rect
                      fill={pattern.color}
                      fillOpacity={PARTIAL_PATTERN_FILL_OPACITY}
                      height={6}
                      width={6}
                    />
                    <line
                      stroke={pattern.color}
                      strokeOpacity={pattern.strokeOpacity}
                      strokeWidth={1.5}
                      x1={0}
                      x2={0}
                      y1={0}
                      y2={6}
                    />
                  </pattern>
                ))}
                <filter id="trend-hide-blur">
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
                  trend.hasAnyPartial
                    ? X_AXIS_HEIGHT_WITH_PARTIAL
                    : X_AXIS_HEIGHT_COMPACT
                }
                interval={0}
                tick={renderMonthTick}
                tickLine={false}
                tickMargin={0}
                tickSize={0}
              />
              <YAxis domain={[0, trend.yMax]} hide />
              <Bar
                dataKey="ordinaryDraw"
                isAnimationActive={false}
                maxBarSize={64}
                name="Ordinary"
                shape={(props: BarRenderProps) =>
                  renderSegmentBar(props, "ordinary")
                }
                stackId="spending"
              />
              <Bar
                dataKey="exceptionalDraw"
                isAnimationActive={false}
                maxBarSize={64}
                name="Exceptional"
                shape={(props: BarRenderProps) =>
                  renderSegmentBar(props, "exceptional")
                }
                stackId="spending"
              />
              <Bar
                background={renderColumnSlot}
                dataKey="remainingDraw"
                isAnimationActive={false}
                legendType="none"
                maxBarSize={64}
                shape={renderRemainingSpacer}
                stackId="spending"
                zIndex={DefaultZIndexes.label}
              />
              {averageLine ? (
                <ReferenceLine
                  shape={renderAverageLineShape}
                  y={averageLine.drawValue}
                />
              ) : null}
            </BarChart>
          </ResponsiveContainer>
        </div>

        {selectedMonth ? (
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground"
            data-testid="spending-trend-selected-summary"
          >
            <span className="font-medium text-foreground">
              {formatSpendingMonth(selectedMonth.month)}
            </span>
            {selectedMonth.isPartial ? (
              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                Partial
              </span>
            ) : null}
            <span>
              Total:{" "}
              <MoneyText
                className={`font-medium ${
                  selectedMonth.totalMicros < 0n && !hideValues
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-foreground"
                }`}
                currency={selectedMonth.currency}
                hidden={hideValues}
                value={selectedMonth.total}
              />
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 shrink-0 rounded-xs"
                style={{ backgroundColor: TREND_ORDINARY_COLOR }}
              />
              <span>
                Ordinary:{" "}
                <MoneyText
                  className="font-medium text-foreground"
                  currency={selectedMonth.currency}
                  hidden={hideValues}
                  value={selectedMonth.ordinary}
                />
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-2 shrink-0 rounded-xs"
                style={{ backgroundColor: TREND_EXCEPTIONAL_COLOR }}
              />
              <span>
                Exceptional:{" "}
                <MoneyText
                  className="font-medium text-foreground"
                  currency={selectedMonth.currency}
                  hidden={hideValues}
                  value={selectedMonth.exceptional}
                />
              </span>
            </span>
          </div>
        ) : null}

        <div className="sr-only">
          <table data-testid="spending-trend-table">
            <caption>
              Monthly spending trend
              {averageLine
                ? ` (average ${formatMoney(averageLine.amount, averageLine.currency, hideValues).text} per month)`
                : ""}
            </caption>
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Status</th>
                <th scope="col">Total</th>
                <th scope="col">Ordinary</th>
                <th scope="col">Exceptional</th>
              </tr>
            </thead>
            <tbody>
              {chartData.map((item) => (
                <tr key={item.month}>
                  <td>{formatSpendingMonth(item.month)}</td>
                  <td>{item.isPartial ? "Partial" : "Complete"}</td>
                  <td>
                    {formatMoney(item.total, item.currency, hideValues).text}
                  </td>
                  <td>
                    {formatMoney(item.ordinary, item.currency, hideValues).text}
                  </td>
                  <td>
                    {
                      formatMoney(item.exceptional, item.currency, hideValues)
                        .text
                    }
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
