"""Where the analyses write their outputs: output/<analysis>/<YYYYmmdd-HHMMSS>_<suffix>/, a new directory per run."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

from analytics.paths import OUTPUT


def output_dir(analysis: str) -> Path:
    """The parent of an analysis's run directories, e.g. output/market/ (its directory name in analysis/)."""
    return OUTPUT / analysis


def make_run_dir(out: Path, started: datetime, suffix: str) -> Path:
    """A new directory for this run under `out` (usually output_dir(analysis)), e.g. 20261209-161530_<suffix>."""
    base = f"{started:%Y%m%d-%H%M%S}_{suffix}"
    out.mkdir(parents=True, exist_ok=True)
    for n in range(1, 100):
        run_dir = out / (base if n == 1 else f"{base}-{n}")
        try:
            run_dir.mkdir()
            return run_dir
        except FileExistsError:
            continue
    raise RuntimeError(f"could not create a run directory under {out}")
