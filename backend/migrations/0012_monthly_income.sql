CREATE TABLE monthly_income (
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

CREATE TABLE monthly_income_sources (
    month TEXT NOT NULL,
    source TEXT NOT NULL CHECK (length(trim(source)) > 0),
    amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer'),
    is_occasional INTEGER NOT NULL DEFAULT 0 CHECK (is_occasional IN (0, 1)),
    PRIMARY KEY (month, source),
    FOREIGN KEY (month) REFERENCES monthly_income(month) ON DELETE CASCADE
);
