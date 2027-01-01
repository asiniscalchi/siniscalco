import { LABEL_FONT_SIZE, splitCurrencySuffix } from "./chart-layout";

export function PartialStripePattern({
  id,
  color,
  fillOpacity,
  strokeOpacity,
  size,
  strokeWidth,
}: {
  id: string;
  color: string;
  fillOpacity: number;
  strokeOpacity: number;
  size: number;
  strokeWidth: number;
}) {
  return (
    <pattern
      height={size}
      id={id}
      patternTransform="rotate(45)"
      patternUnits="userSpaceOnUse"
      width={size}
    >
      <rect
        fill={color}
        fillOpacity={fillOpacity}
        height={size}
        width={size}
      />
      <line
        stroke={color}
        strokeOpacity={strokeOpacity}
        strokeWidth={strokeWidth}
        x1={0}
        x2={0}
        y1={0}
        y2={size}
      />
    </pattern>
  );
}

export function ColumnTotalText({
  label,
  centerX,
  barTopY,
  fontSize,
  shouldSplitSuffix,
  fill,
  isSelected,
  testId,
}: {
  label: string;
  centerX: number;
  barTopY: number;
  fontSize: number;
  shouldSplitSuffix: boolean;
  fill: string;
  isSelected: boolean;
  testId: string;
}) {
  const lines = splitCurrencySuffix(label, shouldSplitSuffix);

  return (
    <text
      className="pointer-events-none select-none tabular-nums"
      data-testid={testId}
      fill={fill}
      fontSize={fontSize}
      fontWeight={isSelected ? 600 : 500}
      paintOrder="stroke fill"
      stroke="var(--background)"
      strokeLinejoin="round"
      strokeWidth={4}
      textAnchor="middle"
      x={centerX}
      y={Math.max(11, barTopY - (lines ? 16 : 6))}
    >
      {lines ? (
        <>
          <tspan dy="0" x={centerX}>
            {lines[0]}
          </tspan>
          <tspan dy={Math.ceil(fontSize + 1)} x={centerX}>
            {lines[1]}
          </tspan>
        </>
      ) : (
        label
      )}
    </text>
  );
}

export function MonthAxisTick({
  x,
  y,
  axisLabel,
  isSelected,
  isPartial,
  partialTestId,
  onSelect,
}: {
  x: number;
  y: number;
  axisLabel: string;
  isSelected: boolean;
  isPartial: boolean;
  partialTestId: string;
  onSelect: () => void;
}) {
  return (
    <g
      className="cursor-pointer"
      onClick={onSelect}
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
        {axisLabel}
      </text>
      {isPartial ? (
        <text
          className="select-none"
          data-testid={partialTestId}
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
