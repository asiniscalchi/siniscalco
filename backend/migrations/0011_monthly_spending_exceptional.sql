ALTER TABLE monthly_spending_categories
ADD COLUMN is_exceptional INTEGER NOT NULL DEFAULT 0 CHECK (is_exceptional IN (0, 1));
