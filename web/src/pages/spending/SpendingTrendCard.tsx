import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  Tooltip,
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
  type SpendingPeriodId,
  type SpendingTrendModel,
  type TrendMonthPoint,
} from "./spending-model";

interface TrendChartDatum extends TrendMonthPoint {
  totalLabel: string;
  remainingDraw: number;
}

interface BarRenderProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  payload?: TrendChartDatum;
}

interface TickRenderProps {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string };
}

interface ReferenceLabelProps {
  viewBox?: { x?: number; y?: number; width?: number; height?: number };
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

export function TrendTooltip({
  active,
  payload,
  hideValues,
}: {
  active?: boolean;
  payload?: Array<{ payload?: TrendChartDatum }>;
  hideValues: boolean;
}) {
  if (!active || !payload?.length) return null;
  const item = payload[0]?.payload;
  if (!item) return null;

  return (
    <div
      className="rounded-md border border-border bg-background px-3 py-2 text-xs shadow-sm"
      data-testid="spending-trend-tooltip"
    >
      <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
        <span className="font-mono tabular-nums">{item.month}</span>
        {item.isPartial ? (
          <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            Partial
          </span>
        ) : null}
      </div>
      <dl className="space-y-0.5 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <dt className="font-sans text-muted-foreground">Total</dt>
          <dd className="font-semibold text-foreground">
            {formatMoney(item.total, item.currency, hideValues).text}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="font-sans text-muted-foreground">Ordinary</dt>
          <dd className="text-foreground">
            {formatMoney(item.ordinary, item.currency, hideValues).text}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="font-sans text-muted-foreground">Exceptional</dt>
          <dd className="text-foreground">
            {formatMoney(item.exceptional, item.currency, hideValues).text}
          </dd>
        </div>
      </dl>
    </div>
  );
}

const DEFAULT_CHART_WIDTH = 600;
const CHART_HEIGHT = 240;

function useContainerWidth(fallbackWidth: number = DEFAULT_CHART_WIDTH) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(fallbackWidth);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    const update = (nextWidth: number) => {
      if (nextWidth > 0) {
        setWidth(Math.floor(nextWidth));
      }
    };

    update(node.getBoundingClientRect().width);

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        update(entry.contentRect.width);
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return { ref, width };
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
  const { ref: chartContainerRef, width: chartWidth } = useContainerWidth();

  const chartData = useMemo<TrendChartDatum[]>(
    () =>
      trend.months.map((item) => ({
        ...item,
        totalLabel: formatMoney(item.total, item.currency, hideValues).text,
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
  const isCompact = chartWidth < 360;
  const labelFontSize = isCompact ? 9 : 10;
  const averageLabelText = averageLine
    ? `Avg ${formatMoney(averageLine.amount, averageLine.currency, hideValues).text}`
    : null;
  const isAverageSelected = selectedPeriod === "average";

  function handleSelectMonth(month: string) {
    onSelectPeriod(month);
  }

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
    return `${item.month}, ${status}, total ${totalText}, ordinary ${ordinaryText}, exceptional ${exceptionalText}`;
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
        className="cursor-pointer outline-none focus-visible:outline-2"
        data-partial={payload.isPartial ? "true" : "false"}
        data-selected={isSelected ? "true" : "false"}
        data-testid={`spending-trend-column-${payload.month}`}
        onClick={() => handleSelectMonth(payload.month)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleSelectMonth(payload.month);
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

  function renderOrdinaryBar(props: BarRenderProps) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!payload || width <= 0 || height <= 0) return <g />;

    const hasExceptionalAbove = payload.exceptionalDraw > 0;
    const fill = payload.isPartial
      ? "url(#trend-partial-ordinary)"
      : TREND_ORDINARY_COLOR;
    const d = hasExceptionalAbove
      ? `M${x},${y} h${width} v${height} h${-width} Z`
      : roundedTopRectPath(x, y, width, height, 4);

    return (
      <path
        className="cursor-pointer"
        d={d}
        fill={fill}
        filter={hideValues ? "url(#trend-hide-blur)" : undefined}
        onClick={() => handleSelectMonth(payload.month)}
        stroke={payload.isPartial ? TREND_ORDINARY_COLOR : "none"}
        strokeDasharray={payload.isPartial ? "4 3" : undefined}
        strokeWidth={payload.isPartial ? 1.25 : 0}
      />
    );
  }

  function renderExceptionalBar(props: BarRenderProps) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!payload || width <= 0 || height <= 0) return <g />;

    const fill = payload.isPartial
      ? "url(#trend-partial-exceptional)"
      : TREND_EXCEPTIONAL_COLOR;
    const d = roundedTopRectPath(x, y, width, height, 4);

    return (
      <path
        className="cursor-pointer"
        d={d}
        fill={fill}
        filter={hideValues ? "url(#trend-hide-blur)" : undefined}
        onClick={() => handleSelectMonth(payload.month)}
        stroke={payload.isPartial ? TREND_EXCEPTIONAL_COLOR : "none"}
        strokeDasharray={payload.isPartial ? "4 3" : undefined}
        strokeWidth={payload.isPartial ? 1.25 : 0}
      />
    );
  }

  function renderRemainingSpacer(props: BarRenderProps) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!payload || width <= 0) return <g />;

    const centerX = x + width / 2;
    const barTopY = y + height;
    const label = payload.totalLabel;
    const isNegative = payload.totalMicros < 0n;
    const isSelected = selectedPeriod === payload.month;

    // For suffix currencies like "800.00 CHF" in tight columns, wrap onto two lines.
    const parts = label.includes(" ") ? label.split(" ") : null;
    const shouldSplit = parts !== null && parts.length === 2 && width < 58;

    return (
      <g className="cursor-pointer" onClick={() => handleSelectMonth(payload.month)}>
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
          textAnchor="middle"
          x={centerX}
          y={Math.max(12, barTopY - (shouldSplit ? 16 : 6))}
        >
          {shouldSplit ? (
            <>
              <tspan dy="0" x={centerX}>
                {parts[0]}
              </tspan>
              <tspan dy="11" x={centerX}>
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
        onClick={() => handleSelectMonth(month)}
        transform={`translate(${x},${y})`}
      >
        <text
          className="select-none tabular-nums"
          dy={14}
          fill={isSelected ? "var(--foreground)" : "var(--muted-foreground)"}
          fontSize={labelFontSize}
          fontWeight={isSelected ? 700 : 500}
          textAnchor="middle"
        >
          {month}
        </text>
        {isPartial ? (
          <text
            className="select-none"
            data-testid={`spending-trend-partial-${month}`}
            dy={28}
            fill="#d97706"
            fontSize={10}
            fontWeight={600}
            textAnchor="middle"
          >
            Partial
          </text>
        ) : null}
      </g>
    );
  }

  function renderAverageLabel(props: ReferenceLabelProps) {
    if (!averageLabelText) return null;
    const viewBox = props.viewBox;
    const rightX = (viewBox?.x ?? 0) + (viewBox?.width ?? 0) - 2;
    const lineY = viewBox?.y ?? 16;
    const labelY = Math.max(12, lineY - 6);

    return (
      <text
        className="pointer-events-none select-none tabular-nums"
        data-testid="spending-trend-average-label"
        fill="var(--foreground)"
        fontSize={10}
        fontWeight={isAverageSelected ? 700 : 600}
        textAnchor="end"
        x={rightX}
        y={labelY}
      >
        {averageLabelText}
      </text>
    );
  }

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
      <CardContent className="min-w-0 space-y-4 px-3 pb-5 pt-5 sm:px-6">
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
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs border border-dashed border-amber-600 bg-amber-500/25"
              />
              <span>Partial</span>
            </span>
          ) : null}
          {averageLine ? (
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
              </button>
            ) : (
              <span
                className="inline-flex items-center gap-1.5"
                data-testid="spending-trend-average-legend"
              >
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
              </span>
            )
          ) : null}
        </div>

        <div
          className="min-w-0 w-full overflow-hidden"
          data-hidden={hideValues ? "true" : "false"}
          data-testid="spending-trend-chart-bars"
          ref={chartContainerRef}
        >
          <BarChart
            barCategoryGap="18%"
            data={chartData}
            height={CHART_HEIGHT}
            margin={{ top: 28, right: 6, left: 6, bottom: 14 }}
            width={chartWidth}
          >
              <defs>
                <pattern
                  height={6}
                  id="trend-partial-ordinary"
                  patternTransform="rotate(45)"
                  patternUnits="userSpaceOnUse"
                  width={6}
                >
                  <rect
                    fill={TREND_ORDINARY_COLOR}
                    fillOpacity={0.32}
                    height={6}
                    width={6}
                  />
                  <line
                    stroke={TREND_ORDINARY_COLOR}
                    strokeOpacity={0.75}
                    strokeWidth={1.5}
                    x1={0}
                    x2={0}
                    y1={0}
                    y2={6}
                  />
                </pattern>
                <pattern
                  height={6}
                  id="trend-partial-exceptional"
                  patternTransform="rotate(45)"
                  patternUnits="userSpaceOnUse"
                  width={6}
                >
                  <rect
                    fill={TREND_EXCEPTIONAL_COLOR}
                    fillOpacity={0.32}
                    height={6}
                    width={6}
                  />
                  <line
                    stroke={TREND_EXCEPTIONAL_COLOR}
                    strokeOpacity={0.85}
                    strokeWidth={1.5}
                    x1={0}
                    x2={0}
                    y1={0}
                    y2={6}
                  />
                </pattern>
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
                height={40}
                interval={0}
                tick={renderMonthTick}
                tickLine={false}
              />
              <YAxis domain={[0, trend.yMax]} hide />
              <Tooltip
                content={<TrendTooltip hideValues={hideValues} />}
                cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
              />
              <Bar
                dataKey="ordinaryDraw"
                isAnimationActive={false}
                maxBarSize={64}
                name="Ordinary"
                shape={renderOrdinaryBar}
                stackId="spending"
              />
              <Bar
                dataKey="exceptionalDraw"
                isAnimationActive={false}
                maxBarSize={64}
                name="Exceptional"
                shape={renderExceptionalBar}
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
                tooltipType="none"
              />
            {averageLine ? (
              <ReferenceLine
                label={renderAverageLabel}
                stroke="var(--foreground)"
                strokeDasharray="5 4"
                strokeOpacity={isAverageSelected ? 0.9 : 0.55}
                strokeWidth={isAverageSelected ? 2 : 1.5}
                y={averageLine.drawValue}
              />
            ) : null}
          </BarChart>
        </div>

        <table className="sr-only" data-testid="spending-trend-table">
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
                <td>{item.month}</td>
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
      </CardContent>
    </Card>
  );
}
