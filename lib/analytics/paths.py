"""Where things are in the repository. The package must be installed editable (pip install -e lib/),
so that these paths point into the repository rather than into site-packages."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # lib/analytics/paths.py -> the repository
DATA = ROOT / "data"  # git-ignored
EXPORTS = DATA / "exports"  # files downloaded by hand from the dashboards: app-store/, google-play/
OUTPUT = ROOT / "output"  # git-ignored: output/<analysis>/<run>/
