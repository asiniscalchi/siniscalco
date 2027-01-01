import { gql } from "@apollo/client/core";
import { useQuery } from "@apollo/client/react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { type CashRunwayQuery } from "@/gql/types";
import { MoneyText } from "@/lib/money";
import { useUiState } from "@/lib/ui-state";

const CASH_RUNWAY_QUERY = gql`
  query CashRunway {
    cashRunway {
      status
      displayCurrency
      cashAmount
      monthsUsed
      isStale
      allSpending {
        averageMonthlySpending
        runwayMonths
        runwayYears
        runwayRemainingMonths
        exactMonths
      }
      withoutExceptional {
        averageMonthlySpending
        runwayMonths
        runwayYears
        runwayRemainingMonths
        exactMonths
      }
    }
  }
`;

type CashRunwayData = CashRunwayQuery["cashRunway"];
type CashRunwayFigure = NonNullable<CashRunwayData["allSpending"]>;

function formatRunwayDuration(
  figure: CashRunwayFigure,
  cashAmount: string | null,
): string {
  if (figure.runwayMonths <= 0) {
    const numericCash = cashAmount != null ? Number(cashAmount) : 0;
    return !Number.isNaN(numericCash) && numericCash > 0
      ? "Less than 1 month"
      : "0 months";
  }

  const parts: string[] = [];
  if (figure.runwayYears > 0) {
    parts.push(
      figure.runwayYears === 1 ? "1 year" : `${figure.runwayYears} years`,
    );
  }
  if (figure.runwayRemainingMonths > 0) {
    parts.push(
      figure.runwayRemainingMonths === 1
        ? "1 month"
        : `${figure.runwayRemainingMonths} months`,
    );
  }

  return parts.length > 0 ? parts.join(" ") : "0 months";
}

function unavailableMessage(runway: CashRunwayData): string | null {
  switch (runway.status) {
    case "NO_USABLE_MONTHS":
      return "Needs at least one complete past month of spending.";
    case "NON_POSITIVE_SPENDING":
      return "Average monthly spending is zero or negative.";
    case "CASH_CONVERSION_UNAVAILABLE":
      return `Cash balances could not be fully converted to ${runway.displayCurrency}.`;
    case "SPENDING_CONVERSION_UNAVAILABLE":
      return `Monthly spending could not be fully converted to ${runway.displayCurrency}.`;
    default:
      return null;
  }
}

export function CashRunwayCard() {
  const { hideValues } = useUiState();
  const { data, loading, error } = useQuery<CashRunwayQuery>(
    CASH_RUNWAY_QUERY,
    {
      fetchPolicy: "cache-and-network",
    },
  );

  const runway = data?.cashRunway;

  if (
    (loading && !runway) ||
    (error && !runway) ||
    !runway ||
    runway.status === "NO_SPENDING_DATA"
  ) {
    return null;
  }

  const monthCount = runway.monthsUsed.length;
  const staleMonthsBadge =
    runway.isStale && monthCount > 0 ? (
      <span
        className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
        data-testid="cash-runway-stale-months"
      >
        Months used: {runway.monthsUsed.join(", ")}
      </span>
    ) : null;

  const missingReason = unavailableMessage(runway);
  if (runway.status !== "OK" || !runway.allSpending) {
    return (
      <Card className="min-w-0 bg-background" data-testid="cash-runway-card">
        <CardHeader className="border-b">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Cash runway</CardTitle>
            {staleMonthsBadge}
          </div>
        </CardHeader>
        <CardContent className="pb-5 pt-4">
          <p className="text-sm text-muted-foreground">
            {missingReason ?? "Cash runway is currently unavailable."}
          </p>
        </CardContent>
      </Card>
    );
  }

  const { allSpending, withoutExceptional, displayCurrency, cashAmount } =
    runway;
  const basisLabel =
    monthCount === 1
      ? "Based on 1 complete month"
      : `Based on ${monthCount} complete months`;

  return (
    <Card className="min-w-0 bg-background" data-testid="cash-runway-card">
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Cash runway</CardTitle>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{basisLabel}</span>
            {staleMonthsBadge}
          </div>
        </div>
      </CardHeader>
      <CardContent className="min-w-0 space-y-4 pb-5 pt-5">
        <div
          className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between"
          data-testid="cash-runway-main"
        >
          <div className="text-2xl font-bold tracking-tight sm:text-3xl">
            {formatRunwayDuration(allSpending, cashAmount)}
          </div>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:text-sm">
            <span>
              at{" "}
              <MoneyText
                className="font-medium text-foreground"
                currency={displayCurrency}
                hidden={hideValues}
                value={allSpending.averageMonthlySpending}
              />
              /mo
            </span>
            {cashAmount != null ? (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  <MoneyText
                    className="font-medium text-foreground"
                    currency={displayCurrency}
                    hidden={hideValues}
                    value={cashAmount}
                  />{" "}
                  cash
                </span>
              </>
            ) : null}
          </div>
        </div>

        {withoutExceptional ? (
          <div
            className="flex flex-col gap-0.5 border-t border-border/60 pt-3 text-sm sm:flex-row sm:items-baseline sm:justify-between"
            data-testid="cash-runway-without-exceptional"
          >
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-muted-foreground">
                Without exceptional spending:
              </span>
              <span className="font-semibold text-foreground">
                {formatRunwayDuration(withoutExceptional, cashAmount)}
              </span>
            </div>
            <div className="text-xs text-muted-foreground">
              at{" "}
              <MoneyText
                className="font-medium text-foreground"
                currency={displayCurrency}
                hidden={hideValues}
                value={withoutExceptional.averageMonthlySpending}
              />
              /mo
            </div>
          </div>
        ) : null}

        <p className="text-xs text-muted-foreground">
          Income, investments and future taxes are not counted.
        </p>
      </CardContent>
    </Card>
  );
}
