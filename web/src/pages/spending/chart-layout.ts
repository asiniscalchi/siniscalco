import { formatMoney } from "@/lib/format-money";

import { DECIMAL_SCALE, divideExact } from "./spending-model";

export const CHART_HEIGHT = 212;
export const LABEL_FONT_SIZE = 10;
export const MIN_LABEL_FONT_SIZE = 7.5;
export const X_AXIS_HEIGHT_COMPACT = 20;
export const X_AXIS_HEIGHT_WITH_PARTIAL = 36;

const MICRO_UNIT_SCALE = 10n ** BigInt(DECIMAL_SCALE);
const WHOLE_UNIT_MONEY_OPTIONS = {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
} as const;

export function formatColumnTotal(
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

export function estimateLabelEmWidth(text: string): number {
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

export function splitCurrencySuffix(
  label: string,
  shouldSplit: boolean,
): [string, string] | null {
  if (!shouldSplit || !label.includes(" ")) {
    return null;
  }
  const parts = label.split(" ");
  return parts.length === 2 ? [parts[0], parts[1]] : null;
}

export function computeColumnTotalLayout(
  labels: string[],
  stepWidth: number,
  {
    gutterPx,
    splitStepWidth,
    minAvailablePx,
    hideWhenTooSmall = false,
  }: {
    gutterPx: number;
    splitStepWidth: number;
    minAvailablePx?: number;
    hideWhenTooSmall?: boolean;
  },
): { showTotals: boolean; fontSize: number; shouldSplitSuffix: boolean } {
  const shouldSplitSuffix = stepWidth < splitStepWidth;

  let maxEm = 0;
  for (const label of labels) {
    const lines = splitCurrencySuffix(label, shouldSplitSuffix) ?? [label];
    for (const line of lines) {
      maxEm = Math.max(maxEm, estimateLabelEmWidth(line));
    }
  }

  if (maxEm <= 0) {
    return {
      showTotals: !hideWhenTooSmall,
      fontSize: LABEL_FONT_SIZE,
      shouldSplitSuffix,
    };
  }

  const rawAvailable = stepWidth - gutterPx;
  const availablePx =
    minAvailablePx !== undefined
      ? Math.max(minAvailablePx, rawAvailable)
      : rawAvailable;
  const stepped = Math.floor((availablePx / maxEm) * 2) / 2;

  if (hideWhenTooSmall && stepped < MIN_LABEL_FONT_SIZE) {
    return {
      showTotals: false,
      fontSize: LABEL_FONT_SIZE,
      shouldSplitSuffix,
    };
  }

  return {
    showTotals: true,
    fontSize: Math.max(MIN_LABEL_FONT_SIZE, Math.min(LABEL_FONT_SIZE, stepped)),
    shouldSplitSuffix,
  };
}

export function roundedTopRectPath(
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
