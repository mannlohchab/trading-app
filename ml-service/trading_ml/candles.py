"""Read hourly OHLCV candles for one market from CSV or NDJSON."""

import csv
from datetime import UTC, datetime
from itertools import chain
import json
from math import isfinite
from pathlib import Path
from time import time_ns

import pandas as pd

HOUR_MS = 3_600_000
OHLCV = ("open", "high", "low", "close", "volume")


def _timestamp(value: object) -> int:
    text = str(value).strip()
    if text.isdecimal():
        epoch = int(text)
        return epoch * 1000 if epoch < 100_000_000_000 else epoch
    instant = datetime.fromisoformat(text)
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=UTC)
    if instant.microsecond % 1000:
        raise ValueError("sub-millisecond timestamp")
    return round(instant.timestamp() * 1000)


def _rows(path: Path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        lines = (line for line in source if line.strip())
        first = next(lines, "")
        if first.lstrip().startswith("{"):
            for number, line in enumerate(chain([first], lines), start=1):
                row = json.loads(line)
                if not isinstance(row, dict):
                    raise ValueError(f"row {number}: expected a JSON object")
                yield number, {name.lower(): value for name, value in row.items()}
        else:
            header = [name.strip().lower() for name in next(csv.reader([first]))]
            if len(set(header)) != len(header):
                raise ValueError("duplicate CSV columns")
            yield from enumerate(csv.DictReader(lines, fieldnames=header), start=2)


def read_candles(path: Path, *, as_of_ms: int | None = None) -> pd.DataFrame:
    """Return contiguous closed bars indexed by UTC open time in milliseconds."""
    cutoff = time_ns() // 1_000_000 if as_of_ms is None else as_of_ms
    times, values = [], []
    identities = {}
    for number, row in _rows(path):
        try:
            start = _timestamp(row.get("opentime", row.get("time")))
            if start % HOUR_MS or row.get("timeframe", "1h") != "1h":
                raise ValueError("expected a UTC-aligned 1h candle")
            end = start + HOUR_MS
            if "closetime" in row and _timestamp(row["closetime"]) != end - 1:
                raise ValueError("closeTime must be the last millisecond of the hour")
            closed = str(row.get("isclosed", True)).strip().lower()
            if closed not in ("true", "false", "1", "0"):
                raise ValueError("invalid isClosed")
            if end > cutoff or closed in ("false", "0"):
                continue
            for key in ("exchange", "symbol", "instrumentid"):
                if key not in row and key not in identities:
                    continue
                value = str(row.get(key, "")).strip()
                if not value or row.get(key) is None:
                    raise ValueError(f"missing {key}")
                if times and identities.get(key) != value:
                    raise ValueError(f"mixed {key} values")
                identities[key] = value
            if times and start != times[-1] + HOUR_MS:
                raise ValueError("candles must be consecutive hours without gaps or duplicates")

            prices = tuple(float(str(row[field])) for field in OHLCV)
            opening, high, low, close, volume = prices
            if not all(map(isfinite, prices)) or volume < 0:
                raise ValueError("expected finite values and nonnegative volume")
            if low <= 0 or not low <= opening <= high or not low <= close <= high:
                raise ValueError("invalid OHLC price bounds")
            times.append(start)
            values.append(prices)
        except (KeyError, ValueError) as error:
            raise ValueError(f"row {number}: {error}") from error
    if not times:
        raise ValueError("no closed hourly candles")
    index = pd.Index(times, name="openTime", dtype="int64")
    candles = pd.DataFrame(values, index=index, columns=OHLCV, dtype="float64")
    candles.attrs.update(identities)
    return candles
