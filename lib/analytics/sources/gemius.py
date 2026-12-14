"""Read the Gemius audience data that sync/gemius keeps in data/gemius/ (or $GEMIUS_DATA_DIR).

    data/gemius/
      manifest.json         settings, nodes, and per table: rows, nodes, first and last period, columns
      meta/trees.json       the media tree and aggregate trees of the last sync
      tables/day.csv, week.csv, month.csv   one row per node and period

Usage:
    from analytics.sources import gemius
    month = gemius.load_table("month")      # period and last_day as datetimes
    trees = gemius.trees()                  # meta/trees.json as a dict
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pandas as pd

from analytics.paths import DATA

__all__ = ["DataNotFound", "data_dir", "manifest", "trees", "load_table"]

DEFAULT_DATA_DIR = DATA / "gemius"
PERIOD_TYPES = ["day", "week", "month"]


class DataNotFound(FileNotFoundError):
    pass


def data_dir(path: str | Path | None = None) -> Path:
    """The data directory: `path`, else $GEMIUS_DATA_DIR, else data/gemius/."""
    return Path(path or os.environ.get("GEMIUS_DATA_DIR") or DEFAULT_DATA_DIR).expanduser().resolve()


def _file(rel: str, path: str | Path | None) -> Path:
    file = data_dir(path) / rel
    if not file.is_file():
        raise DataNotFound(f"{file} not found: no data yet (run sync/gemius/scripts/sync.sh)")
    return file


def manifest(path: str | Path | None = None) -> dict:
    """The data directory's manifest.json."""
    return json.loads(_file("manifest.json", path).read_text())


def trees(path: str | Path | None = None) -> dict:
    """meta/trees.json: the media tree (trees["mediaTree"]["nodes"]) and aggregate trees of the last sync."""
    return json.loads(_file("meta/trees.json", path).read_text())


def load_table(period_type: str = "month", path: str | Path | None = None) -> pd.DataFrame:
    """tables/<period_type>.csv (day, week or month), with period and last_day as datetimes."""
    if period_type not in PERIOD_TYPES:
        raise ValueError(f"period_type must be one of {PERIOD_TYPES}, not {period_type!r}")
    return pd.read_csv(_file(f"tables/{period_type}.csv", path), parse_dates=["period", "last_day"])
