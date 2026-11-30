-- Forex market data (NSE currency futures through Dhan) is served as exchange FOREX.
INSERT INTO exchanges (name, code, exchange_type)
VALUES ('Forex (NSE currency futures via Dhan)', 'FOREX', 'FOREX')
ON CONFLICT (code) DO NOTHING;
