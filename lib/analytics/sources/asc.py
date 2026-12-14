"""Read the App Store Connect analytics reports that asc-sync keeps in the data directory.

The data directory (data/appstore-connect/, or $ASC_DATA_DIR) is written by asc-sync (Node,
sync/appstore-connect/) and only read here. Its layout is described in its manifest.json:

    raw/<report>/...                  the files as Apple delivered them (never needed here)
    tables/<report>/<granularity>.csv one table per report and granularity
    manifest.json                     what is there
    sync_log.jsonl                    one line per sync run

Tables hold Apple's columns as named in the report, then source_access_type, source_request_id
and source_processing_date. Each date comes from one request only (the newest snapshot, then the
ongoing request for later dates), so rows can be summed without counting anything twice.

Usage:
    from analytics.sources import asc
    asc.reports()                                       # what is available
    df = asc.load_report("App Opt In")                  # daily table, as a DataFrame
    df = asc.load_report("App Opt In", "weekly")
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

import pandas as pd

from analytics.paths import DATA

__all__ = ["DataNotFound", "data_dir", "manifest", "reports", "find_report", "load_report", "report_slug", "norm_name"]

FORMAT_VERSION = 1  # the manifest format this package reads
DEFAULT_DATA_DIR = DATA / "appstore-connect"
SOURCE_COLUMNS = ["source_access_type", "source_request_id", "source_processing_date"]
DATE_COLUMNS = ["Date", "source_processing_date"]


class DataNotFound(FileNotFoundError):
    pass


def data_dir(path: str | Path | None = None) -> Path:
    """The data directory: `path`, else $ASC_DATA_DIR, else data/appstore-connect/."""
    return Path(path or os.environ.get("ASC_DATA_DIR") or DEFAULT_DATA_DIR).expanduser().resolve()


def norm_name(name: str) -> str:
    """A report name with case, spacing and punctuation ignored: "App Opt-In" -> "app opt in"."""
    return " ".join(re.sub(r"[^a-z0-9]+", " ", name.lower()).split())


def report_slug(name: str) -> str:
    """The folder name of a report: "App Opt In" -> "app-opt-in"."""
    return norm_name(name).replace(" ", "-")


def manifest(path: str | Path | None = None) -> dict:
    """The data directory's manifest.json."""
    file = data_dir(path) / "manifest.json"
    if not file.is_file():
        raise DataNotFound(f"{file} not found: no data yet (run sync/appstore-connect/scripts/sync.sh)")
    m = json.loads(file.read_text())
    if m.get("format_version", 0) > FORMAT_VERSION:
        raise RuntimeError(f"{file} has format {m['format_version']}; analytics.sources.asc reads {FORMAT_VERSION}: update it")
    return m


def reports(path: str | Path | None = None) -> pd.DataFrame:
    """One row per stored report: name, folder, category, files, latest processing date, tables."""
    rows = []
    for folder, r in manifest(path)["reports"].items():
        rows.append({
            "name": r["name"], "folder": folder, "category": r.get("category"), "files": r["instances"],
            "latest_processing_date": r.get("latest_processing_date"),
            "tables": ", ".join(sorted(r.get("tables", {}))),
            "first_date": min((t["first_date"] for t in r.get("tables", {}).values() if t.get("first_date")), default=None),
            "last_date": max((t["last_date"] for t in r.get("tables", {}).values() if t.get("last_date")), default=None),
        })
    return pd.DataFrame(rows, columns=["name", "folder", "category", "files", "latest_processing_date", "tables",
                                       "first_date", "last_date"])


def find_report(names: str | list[str], path: str | Path | None = None) -> dict:
    """The manifest entry (plus its folder) of the first of `names` stored (case, spacing, punctuation ignored)."""
    stored = manifest(path)["reports"]
    for name in [names] if isinstance(names, str) else names:
        entry = stored.get(report_slug(name))
        if entry is not None:
            return {**entry, "folder": report_slug(name)}
    available = ", ".join(sorted(r["name"] for r in stored.values())) or "none"
    raise DataNotFound(f"no report named {names} in {data_dir(path)}; stored: {available} "
                       "(add it to reports: in sync/appstore-connect/config.yaml and sync)")


def load_report(names: str | list[str], granularity: str = "daily", path: str | Path | None = None) -> pd.DataFrame:
    """A report's table as a DataFrame.

    `names`: the report's name (or several, the first stored one is used), e.g. "App Opt In".
    `granularity`: daily, weekly or monthly (only those Apple delivers for the report exist).

    Every column is text except Date and source_processing_date (datetimes): convert counts with
    pd.to_numeric where needed (text keeps values like app version 26.10 intact). Column names are
    Apple's. df.attrs holds the report name, table file and its summary from the manifest.
    """
    entry = find_report(names, path)
    gran = granularity.lower()
    table = entry.get("tables", {}).get(gran)
    if table is None:
        have = ", ".join(sorted(entry.get("tables", {}))) or "none"
        raise DataNotFound(f"{entry['name']}: no {gran} table (tables: {have})")
    file = data_dir(path) / table["file"]
    df = pd.read_csv(file, dtype=str, keep_default_na=False)
    for col in DATE_COLUMNS:
        if col in df.columns:
            df[col] = pd.to_datetime(df[col], errors="coerce")
    df.attrs.update({"report": entry["name"], "granularity": gran, "file": str(file), "summary": table})
    return df
