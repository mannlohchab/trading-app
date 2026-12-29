"""Reproduce the BTCUSDT research dataset or extend it for forward testing."""

import argparse
import csv
import hashlib
import io
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile


def month_candles(month: str) -> list[list[str]]:
    stem = f"BTCUSDT-1h-{month}"
    url = f"https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1h/{stem}.zip"
    with urlopen(url + ".CHECKSUM", timeout=30) as response:
        expected = response.read().decode().split()[0]
    with urlopen(url, timeout=30) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Checksum mismatch for {stem}")

    with ZipFile(io.BytesIO(data)) as archive:
        lines = archive.read(stem + ".csv").decode().splitlines()
    # Spot archive timestamps switched from milliseconds to microseconds in 2025.
    scale = 1000 if month >= "2025-01" else 1
    return [[str(int(row[0]) // scale), *row[1:6]] for row in csv.reader(lines)]


BASE = Path("data/BTCUSDT-1h.csv")
EXTENDED = Path("data/BTCUSDT-1h-through-2026-11.csv")


def save_dataset(rows: list[list[str]], path: Path, end_date: datetime) -> None:
    start = int(datetime(2023, 4, 1, tzinfo=timezone.utc).timestamp()) * 1000
    end = int(end_date.timestamp()) * 1000
    if [int(row[0]) for row in rows] != list(range(start, end, 3_600_000)):
        raise ValueError("Expected uninterrupted hourly BTCUSDT history")
    path.parent.mkdir(exist_ok=True)
    with path.open("x", newline="") as output:
        writer = csv.writer(output)
        writer.writerow(["time", "open", "high", "low", "close", "volume", "symbol", "exchange", "timeframe"])
        writer.writerows([*row, "BTCUSDT", "BINANCE", "1h"] for row in rows)
    print(f"Wrote {len(rows)} hourly bars to {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extend", action="store_true", help="Add Jan–Nov 2026 to a separate file")
    extend = parser.parse_args().extend
    rows = []
    path = EXTENDED if extend else BASE
    if path.exists():
        parser.error(f"{path} already exists")
    if extend:
        with BASE.open(newline="") as source:
            reader = csv.reader(source)
            next(reader)
            for row in reader:
                if row[6:] != ["BTCUSDT", "BINANCE", "1h"]:
                    raise ValueError(f"Unexpected market in {BASE}")
                rows.append(row[:6])
        months = [f"2026-{month:02d}" for month in range(1, 12)]
        end = datetime(2026, 12, 1, tzinfo=timezone.utc)
    else:
        months = [
            f"{year}-{month:02d}"
            for year in range(2023, 2026)
            for month in range(1, 13)
            if (year, month) >= (2023, 4)
        ]
        end = datetime(2026, 1, 1, tzinfo=timezone.utc)
    with ThreadPoolExecutor(max_workers=4) as workers:
        for batch in workers.map(month_candles, months):
            rows.extend(batch)
    save_dataset(rows, path, end)
