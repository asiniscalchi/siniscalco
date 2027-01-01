import { useQuery } from "@apollo/client/react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  type CashRunwayQuery,
  type MonthlyIncomeQuery,
  type MonthlyIncomeQueryVariables,
  type MonthlySpendingQuery,
  type MonthlySpendingQueryVariables,
} from "@/gql/types";

import {
  buildCashFlowModel,
  type SpendingLoadStatus,
} from "./cash-flow-model";
import { CashRunwayCard } from "./CashRunwayCard";
import { IncomeEmptyCard, IncomeVsSpendingCard } from "./IncomeVsSpendingCard";
import {
  buildSpendingModel,
  type SpendingPeriodId,
} from "./spending-model";
import {
  CASH_RUNWAY_QUERY,
  MONTHLY_INCOME_MAX_MONTHS,
  MONTHLY_INCOME_QUERY,
  MONTHLY_SPENDING_MAX_MONTHS,
  MONTHLY_SPENDING_QUERY,
} from "./spending-queries";
import { SpendingBreakdownCard } from "./SpendingBreakdownCard";
import { SpendingTrendCard } from "./SpendingTrendCard";

function CashFlowHeading() {
  return (
    <h1 className="text-2xl font-semibold tracking-tight">Cash flow</h1>
  );
}

function SpendingLoadingState({
  label,
  testId,
}: {
  label: string;
  testId: string;
}) {
  return (
    <Card
      className="border-dashed bg-background/70"
      data-testid={testId}
      role="status"
    >
      <CardHeader>
        <CardTitle className="text-base font-medium text-muted-foreground">
          {label}
        </CardTitle>
        <div className="h-4 w-48 rounded-full bg-muted" />
      </CardHeader>
    </Card>
  );
}

function SpendingEmptyState() {
  return (
    <Card
      className="border-dashed bg-background"
      data-testid="spending-empty-state"
    >
      <CardHeader>
        <CardTitle>No cash flow data yet</CardTitle>
        <CardDescription>
          Once monthly income or spending is recorded, your cash runway, cash
          flow, and monthly breakdown will appear here.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function SpendingErrorCard({
  title,
  description,
  onRetry,
  testId,
}: {
  title: string;
  description: string;
  onRetry: () => void;
  testId: string;
}) {
  return (
    <Card className="border-destructive/30 bg-background" data-testid={testId}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardFooter className="justify-end">
        <Button onClick={onRetry} type="button">
          Retry
        </Button>
      </CardFooter>
    </Card>
  );
}

function CashFlowSection({
  incomeMonths,
  spendingMonths,
  runway,
  spendingStatus,
}: {
  incomeMonths: MonthlyIncomeQuery["monthlyIncome"];
  spendingMonths: MonthlySpendingQuery["monthlySpending"];
  runway: CashRunwayQuery["cashRunway"] | undefined;
  spendingStatus: SpendingLoadStatus;
}) {
  const model = useMemo(
    () =>
      buildCashFlowModel(incomeMonths, spendingMonths, runway, undefined, {
        spendingStatus,
      }),
    [incomeMonths, spendingMonths, runway, spendingStatus],
  );

  return (
    <IncomeVsSpendingCard model={model} spendingStatus={spendingStatus} />
  );
}

function SpendingChartsSection({
  months,
  runway,
}: {
  months: MonthlySpendingQuery["monthlySpending"];
  runway: CashRunwayQuery["cashRunway"] | undefined;
}) {
  const model = useMemo(
    () => buildSpendingModel(months, runway),
    [months, runway],
  );
  const [userSelectedPeriod, setUserSelectedPeriod] =
    useState<SpendingPeriodId | null>(null);

  const validPeriodIds = useMemo(
    () => new Set(model.periodOptions.map((option) => option.id)),
    [model.periodOptions],
  );

  const selectedPeriod =
    userSelectedPeriod !== null && validPeriodIds.has(userSelectedPeriod)
      ? userSelectedPeriod
      : model.defaultPeriod;

  const breakdown = useMemo(
    () => model.getPeriodBreakdown(selectedPeriod),
    [model, selectedPeriod],
  );

  return (
    <div
      className="flex min-w-0 flex-col gap-8"
      data-testid="monthly-spending-card"
    >
      <SpendingTrendCard
        hasAverageOption={model.periodOptions.some((o) => o.isAverage)}
        onSelectPeriod={setUserSelectedPeriod}
        selectedPeriod={selectedPeriod}
        trend={model.trend}
      />
      <SpendingBreakdownCard
        breakdown={breakdown}
        onSelectPeriod={setUserSelectedPeriod}
        periodOptions={model.periodOptions}
        selectedPeriod={selectedPeriod}
      />
    </div>
  );
}

export function SpendingPage() {
  const {
    data: runwayData,
    loading: runwayLoading,
    error: runwayError,
    refetch: refetchRunway,
  } = useQuery<CashRunwayQuery>(CASH_RUNWAY_QUERY, {
    fetchPolicy: "cache-and-network",
  });

  const {
    data: spendingData,
    loading: spendingLoading,
    error: spendingError,
    refetch: refetchSpending,
  } = useQuery<MonthlySpendingQuery, MonthlySpendingQueryVariables>(
    MONTHLY_SPENDING_QUERY,
    {
      variables: { limit: MONTHLY_SPENDING_MAX_MONTHS },
      fetchPolicy: "cache-and-network",
    },
  );

  const {
    data: incomeData,
    loading: incomeLoading,
    error: incomeError,
    refetch: refetchIncome,
  } = useQuery<MonthlyIncomeQuery, MonthlyIncomeQueryVariables>(
    MONTHLY_INCOME_QUERY,
    {
      variables: { limit: MONTHLY_INCOME_MAX_MONTHS },
      fetchPolicy: "cache-and-network",
    },
  );

  const runway = runwayData?.cashRunway;
  const spendingMonths = spendingData?.monthlySpending;
  const incomeMonths = incomeData?.monthlyIncome;

  const isRunwayInitialLoading = runwayLoading && !runway;
  const isSpendingInitialLoading = spendingLoading && !spendingMonths;
  const isIncomeInitialLoading = incomeLoading && !incomeMonths;
  const isRunwayInitialError = !runwayLoading && Boolean(runwayError) && !runway;
  const isSpendingInitialError =
    !spendingLoading && Boolean(spendingError) && !spendingMonths;
  const isIncomeInitialError =
    !incomeLoading && Boolean(incomeError) && !incomeMonths;

  const isRunwayEmpty = Boolean(runway && runway.status === "NO_SPENDING_DATA");
  const isSpendingEmpty = Boolean(
    spendingMonths && spendingMonths.length === 0,
  );
  const isIncomeEmpty = Boolean(incomeMonths && incomeMonths.length === 0);

  const hasRunwayCard = Boolean(runway && runway.status !== "NO_SPENDING_DATA");
  const hasSpendingData = Boolean(spendingMonths && spendingMonths.length > 0);
  const hasIncomeData = Boolean(incomeMonths && incomeMonths.length > 0);

  function retryRunway() {
    void refetchRunway().catch(() => {});
  }

  function retrySpending() {
    void refetchSpending().catch(() => {});
  }

  function retryIncome() {
    void refetchIncome().catch(() => {});
  }

  function retryAll() {
    retryRunway();
    retrySpending();
    retryIncome();
  }

  if (
    isRunwayInitialLoading &&
    isSpendingInitialLoading &&
    isIncomeInitialLoading
  ) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        <CashFlowHeading />
        <SpendingLoadingState
          label="Loading cash flow…"
          testId="spending-loading-state"
        />
      </div>
    );
  }

  if (isRunwayEmpty && isSpendingEmpty && isIncomeEmpty) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        <CashFlowHeading />
        <SpendingEmptyState />
      </div>
    );
  }

  if (isRunwayInitialError && isSpendingInitialError && isIncomeInitialError) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        <CashFlowHeading />
        <SpendingErrorCard
          description="The cash flow requests failed. Try again to reload the page data."
          onRetry={retryAll}
          testId="spending-error-state"
          title="Could not load cash flow"
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
      <CashFlowHeading />

      {isRunwayInitialLoading ? (
        <SpendingLoadingState
          label="Loading cash runway…"
          testId="cash-runway-loading-state"
        />
      ) : null}
      {isRunwayInitialError ? (
        <SpendingErrorCard
          description="The cash runway request failed. Try again to reload it."
          onRetry={retryRunway}
          testId="cash-runway-error-state"
          title="Could not load cash runway"
        />
      ) : null}
      {hasRunwayCard ? <CashRunwayCard runway={runway!} /> : null}

      {isIncomeInitialLoading ? (
        <SpendingLoadingState
          label="Loading monthly income…"
          testId="monthly-income-loading-state"
        />
      ) : null}
      {isIncomeInitialError ? (
        <SpendingErrorCard
          description="The monthly income request failed. Try again to reload it."
          onRetry={retryIncome}
          testId="monthly-income-error-state"
          title="Could not load monthly income"
        />
      ) : null}
      {hasIncomeData ? (
        <CashFlowSection
          incomeMonths={incomeMonths!}
          runway={runway}
          spendingMonths={spendingMonths ?? []}
          spendingStatus={
            isSpendingInitialLoading
              ? "loading"
              : isSpendingInitialError
                ? "unavailable"
                : "ready"
          }
        />
      ) : null}
      {isIncomeEmpty && (hasSpendingData || hasRunwayCard) ? (
        <IncomeEmptyCard />
      ) : null}

      {isSpendingInitialLoading ? (
        <SpendingLoadingState
          label="Loading monthly spending…"
          testId="monthly-spending-loading-state"
        />
      ) : null}
      {isSpendingInitialError ? (
        <SpendingErrorCard
          description="The monthly spending request failed. Try again to reload it."
          onRetry={retrySpending}
          testId="monthly-spending-error-state"
          title="Could not load monthly spending"
        />
      ) : null}
      {hasSpendingData ? (
        <SpendingChartsSection months={spendingMonths!} runway={runway} />
      ) : null}
    </div>
  );
}
