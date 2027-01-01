import { useQuery } from "@apollo/client/react";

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
  type MonthlySpendingQuery,
  type MonthlySpendingQueryVariables,
} from "@/gql/types";

import { CashRunwayCard } from "./CashRunwayCard";
import { MonthlySpendingCard } from "./MonthlySpendingCard";
import {
  CASH_RUNWAY_QUERY,
  MONTHLY_SPENDING_MAX_MONTHS,
  MONTHLY_SPENDING_QUERY,
} from "./spending-queries";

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
        <CardTitle>No spending data yet</CardTitle>
        <CardDescription>
          Once monthly spending is recorded, your cash runway and monthly
          breakdown will appear here.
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

  const runway = runwayData?.cashRunway;
  const spendingMonths = spendingData?.monthlySpending;

  const isRunwayInitialLoading = runwayLoading && !runway;
  const isSpendingInitialLoading = spendingLoading && !spendingMonths;
  const isRunwayInitialError = !runwayLoading && Boolean(runwayError) && !runway;
  const isSpendingInitialError =
    !spendingLoading && Boolean(spendingError) && !spendingMonths;

  const isRunwayEmpty = Boolean(runway && runway.status === "NO_SPENDING_DATA");
  const isSpendingEmpty = Boolean(
    spendingMonths && spendingMonths.length === 0,
  );

  const hasRunwayCard = Boolean(runway && runway.status !== "NO_SPENDING_DATA");
  const hasSpendingCard = Boolean(spendingMonths && spendingMonths.length > 0);

  function retryRunway() {
    void refetchRunway().catch(() => {});
  }

  function retrySpending() {
    void refetchSpending().catch(() => {});
  }

  function retryBoth() {
    retryRunway();
    retrySpending();
  }

  if (isRunwayInitialLoading && isSpendingInitialLoading) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        <SpendingLoadingState
          label="Loading spending…"
          testId="spending-loading-state"
        />
      </div>
    );
  }

  if (isRunwayEmpty && isSpendingEmpty) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        <SpendingEmptyState />
      </div>
    );
  }

  if (isRunwayInitialError && isSpendingInitialError) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        <SpendingErrorCard
          description="The spending requests failed. Try again to reload the page data."
          onRetry={retryBoth}
          testId="spending-error-state"
          title="Could not load spending"
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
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
      {hasRunwayCard ? <CashRunwayCard runway={runway} /> : null}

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
      {hasSpendingCard ? (
        <MonthlySpendingCard months={spendingMonths} />
      ) : null}
    </div>
  );
}
