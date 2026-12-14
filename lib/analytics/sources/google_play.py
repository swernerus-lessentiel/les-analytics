"""Read the Google Play Console reports that play-sync keeps in the data directory.

The data directory (data/google-play/, or $GOOGLE_PLAY_DATA_DIR) is written by play-sync (Node,
sync/google-play/) and only read here. Its layout is described in its manifest.json:

    raw/<object name>                 the bucket's files as Google wrote them (UTF-16, never needed here)
    tables/<type>/<dimension>.csv     one table per report type and dimension, e.g. installs/app_version.csv
    manifest.json                     what is there
    sync_log.jsonl                    one line per sync run

Tables join every month and app (package) of a report type and dimension, with Google's columns (dates
as YYYY-MM-DD) then source_file. A day is in one monthly file only, so rows can be summed.

Not to be confused with data/exports/google-play/: the Play Console charts downloaded by hand.

Usage:
    from analytics.sources import google_play
    google_play.tables()                                   # what is available
    df = google_play.load_table("installs", "app_version")  # daily installs per app version
    df = google_play.load_table("installs", "overview")
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pandas as pd

from analytics.paths import DATA

__all__ = ["DataNotFound", "data_dir", "manifest", "tables", "load_table"]

FORMAT_VERSION = 1  # the manifest format this package reads
DEFAULT_DATA_DIR = DATA / "google-play"


class DataNotFound(FileNotFoundError):
    pass


def data_dir(path: str | Path | None = None) -> Path:
    """The data directory: `path`, else $GOOGLE_PLAY_DATA_DIR, else data/google-play/."""
    return Path(path or os.environ.get("GOOGLE_PLAY_DATA_DIR") or DEFAULT_DATA_DIR).expanduser().resolve()


def manifest(path: str | Path | None = None) -> dict:
    """The data directory's manifest.json."""
    file = data_dir(path) / "manifest.json"
    if not file.is_file():
        raise DataNotFound(f"{file} not found: no data yet (run sync/google-play/scripts/sync.sh)")
    m = json.loads(file.read_text())
    if m.get("format_version", 0) > FORMAT_VERSION:
        raise RuntimeError(f"{file} has format {m['format_version']}; analytics.sources.google_play reads "
                           f"{FORMAT_VERSION}: update it")
    return m


def tables(path: str | Path | None = None) -> pd.DataFrame:
    """One row per table: type, dimension, rows, first and last date, apps, file."""
    rows = []
    for type_, dims in manifest(path).get("tables", {}).items():
        for dim, t in dims.items():
            rows.append({"type": type_, "dimension": dim, "rows": t["rows"], "first_date": t["first_date"],
                         "last_date": t["last_date"], "packages": ", ".join(t["packages"]), "file": t["file"]})
    return pd.DataFrame(rows, columns=["type", "dimension", "rows", "first_date", "last_date", "packages", "file"])


def load_table(type_: str = "installs", dimension: str = "overview", path: str | Path | None = None) -> pd.DataFrame:
    """A table as a DataFrame, e.g. load_table("installs", "app_version").

    Every column is text except Date (datetime): convert counts with pd.to_numeric where needed (text keeps
    values like version codes intact). Column names are Google's. df.attrs holds the table's summary from
    the manifest.
    """
    t = manifest(path).get("tables", {}).get(type_, {}).get(dimension)
    if t is None:
        have = ", ".join(f"{r.type}/{r.dimension}" for r in tables(path).itertuples()) or "none"
        raise DataNotFound(f"no table {type_}/{dimension} in {data_dir(path)} (tables: {have})")
    file = data_dir(path) / t["file"]
    df = pd.read_csv(file, dtype=str, keep_default_na=False)
    if "Date" in df.columns:
        df["Date"] = pd.to_datetime(df["Date"], errors="coerce")
    df.attrs.update({"type": type_, "dimension": dimension, "file": str(file), "summary": t})
    return df
