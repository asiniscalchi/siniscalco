export const STOCK_COLORS = [
  "#3b82f6", // blue-500
  "#60a5fa", // blue-400
  "#2563eb", // blue-600
  "#93c5fd", // blue-300
  "#1d4ed8", // blue-700
];

export const ETF_COLORS = [
  "#10b981", // emerald-500
  "#34d399", // emerald-400
  "#059669", // emerald-600
  "#6ee7b7", // emerald-300
  "#047857", // emerald-700
];

export const CRYPTO_COLORS = [
  "#f59e0b", // amber-500
  "#fbbf24", // amber-400
  "#d97706", // amber-600
  "#fcd34d", // amber-300
  "#b45309", // amber-700
];

export const BOND_COLORS = [
  "#8b5cf6", // violet-500
  "#a78bfa", // violet-400
  "#7c3aed", // violet-600
  "#c4b5fd", // violet-300
  "#6d28d9", // violet-700
];

export const CASH_SLICE_COLORS = [
  "#9ca3af", // gray-400
  "#6b7280", // gray-500
  "#d1d5db", // gray-300
  "#4b5563", // gray-600
  "#e5e7eb", // gray-200
  "#374151", // gray-700
];

export const OTHER_COLORS = [
  "#6b7280", // gray-500
  "#9ca3af", // gray-400
  "#4b5563", // gray-600
  "#d1d5db", // gray-300
  "#374151", // gray-700
];

export const ACCOUNT_COLORS = [
  "#3b82f6", // blue-500
  "#10b981", // emerald-500
  "#f59e0b", // amber-500
  "#8b5cf6", // violet-500
  "#ec4899", // pink-500
  "#14b8a6", // teal-500
  "#f97316", // orange-500
  "#06b6d4", // cyan-500
];

// Ordered for strong adjacent hue separation in both light and dark themes.
// Neutral grey is reserved for the grouped "Smaller categories" donut slice.
export const SPENDING_CATEGORY_COLORS = [
  "#3b82f6", // blue-500
  "#f59e0b", // amber-500
  "#10b981", // emerald-500
  "#ec4899", // pink-500
  "#8b5cf6", // violet-500
  "#f97316", // orange-500
  "#06b6d4", // cyan-500
  "#f43f5e", // rose-500
  "#84cc16", // lime-500
  "#6366f1", // indigo-500
  "#14b8a6", // teal-500
  "#d946ef", // fuchsia-500
];

export const SMALLER_CATEGORIES_COLOR = "#94a3b8"; // slate-400
// Distinct from every SPENDING_CATEGORY_COLORS entry, with strong contrast in
// both light/dark themes and across protanopia, deuteranopia, and tritanopia.
export const TREND_ORDINARY_COLOR = "#64748b"; // slate-500
export const TREND_EXCEPTIONAL_COLOR = "#c2410c"; // orange-700 (terracotta)

// Kept for DonutChart re-export
export const SLICE_COLORS = STOCK_COLORS;
