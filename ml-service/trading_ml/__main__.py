import argparse
import json
from pathlib import Path

from .candles import read_candles
from .pipeline import audit, predict, train


def main() -> None:
    parser = argparse.ArgumentParser(description="Titan V1 hourly spot market research")
    actions = parser.add_subparsers(dest="command", required=True)
    training = actions.add_parser("train", help="Train and evaluate all three models")
    training.add_argument("--out", type=Path, required=True, help="New run directory")
    prediction = actions.add_parser("predict", help="Score the latest complete hour")
    evaluation = actions.add_parser("audit", help="Benchmark a saved run and any subsequent history")
    for action in (prediction, evaluation):
        action.add_argument("--model", type=Path, required=True, help="Saved run directory")
    for action in (training, prediction, evaluation):
        action.add_argument("--candles", type=Path, required=True, help="CSV or NDJSON candles")
        action.add_argument("--symbol", required=True, help="One spot symbol, e.g. BTCUSDT")
        action.add_argument("--as-of-ms", type=int, help="Replay cutoff in Unix milliseconds")
    args = parser.parse_args()
    symbol = args.symbol.strip().upper()
    try:
        candles = read_candles(args.candles, as_of_ms=args.as_of_ms)
        if args.command == "train":
            result = train(candles, symbol, args.out)
        elif args.command == "audit":
            result = audit(candles, symbol, args.model)
        else:
            result = predict(candles, symbol, args.model)
        print(json.dumps(result, indent=2, allow_nan=False))
    except (ValueError, OSError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
