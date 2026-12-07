-- Indian equities and indices (through the TradingView data gateway) are served as exchange NSE.
INSERT INTO exchanges (name, code, exchange_type)
VALUES ('National Stock Exchange of India', 'NSE', 'STOCKS')
ON CONFLICT (code) DO NOTHING;
