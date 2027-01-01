CREATE TABLE monthly_spending (
    month TEXT PRIMARY KEY NOT NULL CHECK (
        length(month) = 7
        AND month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
        AND substr(month, 6, 2) BETWEEN '01' AND '12'
    ),
    currency_code TEXT NOT NULL,
    is_complete INTEGER NOT NULL CHECK (is_complete IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (currency_code) REFERENCES currencies(code)
);

CREATE TABLE monthly_spending_categories (
    month TEXT NOT NULL,
    category TEXT NOT NULL CHECK (length(trim(category)) > 0),
    amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer'),
    PRIMARY KEY (month, category),
    FOREIGN KEY (month) REFERENCES monthly_spending(month) ON DELETE CASCADE
);
