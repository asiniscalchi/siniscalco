import { gql } from "@apollo/client/core";

export const MONTHLY_SPENDING_MAX_MONTHS = 6;
export const MONTHLY_INCOME_MAX_MONTHS = 6;

export const CASH_RUNWAY_QUERY = gql`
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

export const MONTHLY_SPENDING_QUERY = gql`
  query MonthlySpending($limit: Int) {
    monthlySpending(limit: $limit) {
      month
      currency
      isComplete
      total
      categories {
        category
        amount
        isExceptional
      }
    }
  }
`;

export const MONTHLY_INCOME_QUERY = gql`
  query MonthlyIncome($limit: Int) {
    monthlyIncome(limit: $limit) {
      month
      currency
      isComplete
      total
      sources {
        source
        amount
        isOccasional
      }
    }
  }
`;
