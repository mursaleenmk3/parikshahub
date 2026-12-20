CREATE TABLE IF NOT EXISTS charges (
    merchant_reference TEXT PRIMARY KEY,
    transaction_id UUID NOT NULL UNIQUE,
    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
    charged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);