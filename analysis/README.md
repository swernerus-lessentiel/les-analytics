# Analyses

One directory per analysis, each with its own README: what it measures, the data it reads, how to run it, what it writes and, where there are some, the findings.

| Directory | What | Data |
| --- | --- | --- |
| [`release_updates/`](release_updates) | Install base estimated from the devices updating after each release, iPhone and Android: a one-page poster (`release_updates.py`) and a 16:9 deck (`release_deck.py`) | `data/exports/` (dashboard exports) |
| [`market/`](market) | The Luxembourg media market: each website and app against the rest of the market | `data/gemius/` |
| [`installations/`](installations) | Downloads (installations and updates) per app version: App Store by download type (`installations_ios.py`), Google Play compared with the active devices (`installations_android.py`); one-page posters | `data/appstore-connect/` (App Downloads), `data/google-play/` (installs by app version) |

## What goes in an analysis directory

```
analysis/<name>/
  README.md        the question, the data, how to run it, what it writes, the findings
  <script>.py      a deliverable: options as command-line flags, outputs in output/<name>/<run>/
  explore.ipynb    exploration: look at the data, try ideas (optional, as many as useful)
```

- **Notebooks are for exploring**: what is in the data, why a month looks odd, which chart works. Their outputs are stripped on commit (nbstripout), so commit the code, not the results.
- **Scripts make the deliverables**: posters, decks, CSVs to share. When something in a notebook is worth keeping, move it into a function of the script and give it a flag. A script runs from the top every time, so its output can always be made again with the options in its `run.json`.
- A notebook can import its script's functions (`import market_trend as mt`): the script's folder is the notebook's folder. Scripts keep their work in functions and only run it under `if __name__ == "__main__":`, so importing them runs nothing.

## Shared code: the `analytics` package

Everything shared lives in [`lib/analytics/`](../lib/analytics), installed editable in `.venv` by `requirements.txt`. Scripts and notebooks import it the same way, wherever they run from:

```python
from analytics.paths import EXPORTS                  # ROOT, DATA, EXPORTS, OUTPUT
from analytics.outputs import make_run_dir, output_dir
from analytics.sources import asc, gemius, google_play  # readers of data/appstore-connect/, data/gemius/, data/google-play/
from analytics.style import NAVY, num, pct, render_page
```

- `analytics.style` (and its `fonts/`): the presentation style, described in [`docs/style-guide.md`](../docs/style-guide.md)
- `analytics.outputs`: `output_dir("<name>")` is `output/<name>/`; `make_run_dir` makes a new directory per run in it, named `<YYYYmmdd-HHMMSS>_<suffix>`
- `analytics.sources.asc`: `reports()`, `load_report(name, granularity)` for the App Store Connect API reports
- `analytics.sources.gemius`: `load_table("day" | "week" | "month")`, `trees()` for the Gemius data
- `analytics.sources.google_play`: `tables()`, `load_table(type, dimension)` for the Play Console reports

## Running

From the repository root:

```sh
.venv/bin/python analysis/<name>/<script>.py
```

Notebooks: open the `.ipynb` in VS Code and choose the `.venv` kernel (or run `jupyter lab` if it is installed).

## Adding an analysis

1. Create `analysis/<name>/` with a `README.md`, and add a line to the table above.
2. Explore in `explore.ipynb`; load data through `analytics.sources` (or `analytics.paths.EXPORTS` for the dashboard exports).
3. Write the deliverable as a script with `argparse` options, writing to `make_run_dir(output_dir("<name>"), started, suffix)` with a `run.json`, and following [`docs/style-guide.md`](../docs/style-guide.md).
