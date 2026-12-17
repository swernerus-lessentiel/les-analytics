# CLAUDE.md

App Store and Google Play analytics for the L'essentiel app. See [README.md](README.md) for the data, the analyses and how to run them.

## Presentation style

Any chart, deck, poster or other visual output must follow the Data Team style in [docs/style-guide.md](docs/style-guide.md):

- Build it with [`analytics.style`](lib/analytics/style.py) (colours, Inter / Inter Tight fonts, `num()` / `pct()` number format, `Pill` / `Text` / `Box` / `Drawn` elements, `style_chart`, `legend_row`, `render_page`). Don't hard-code colours, fonts or sizes elsewhere.
- Examples: [`analysis/release_updates/release_deck.py`](analysis/release_updates/release_deck.py) (16:9 deck, PDF and PPTX) and [`analysis/release_updates/release_updates.py`](analysis/release_updates/release_updates.py) (one-page poster, PNG and PDF).
- Titles describe what is shown, without conclusions, unless the user asks for headline titles.
- Never write "Data Team" (or any team or author name) on generated decks and posters.
- When the style changes, update `lib/analytics/style.py` and `docs/style-guide.md` together.
- Before handing over visual output, render it (e.g. `pdftopng` on the PDF) and check it by eye for overlaps, clipped or wrapped labels.

## Conventions

- Layout: `sync/<source>/` (Node tools that fetch data) write `data/<source>/`; `data/exports/` holds dashboard exports downloaded by hand; `analysis/<name>/` reads `data/` and writes `output/<name>/<run>/`. See the Layout section of [README.md](README.md).
- Each analysis lives in its own directory `analysis/<name>/` with a `README.md`, scripts for deliverables and optionally notebooks for exploration, and is listed in [`analysis/README.md`](analysis/README.md). Put new analyses in a new directory, not in `analysis/` itself.
- Shared Python code goes in the `analytics` package ([`lib/analytics/`](lib/analytics), installed editable in `.venv`): paths, `outputs`, `style`, and readers in `analytics.sources`. Import it (`from analytics.style import ...`); never add `sys.path` hacks or hard-code paths to `data/` or `output/`: use `analytics.paths` or a reader.
- Python analyses run from the repository root with `.venv/bin/python analysis/<name>/<script>.py`. Each run writes to a new directory `make_run_dir(output_dir("<name>"), ...)` under `output/<name>/` (git-ignored).
- After changing Markdown, TypeScript, JSON or YAML files, format them with `npx prettier --write <files>` (the repository's Prettier and [`.prettierrc`](.prettierrc)). Format only the files you changed, not the whole repository. Python isn't formatted with Prettier.
- Notebooks are for exploring; anything worth keeping moves into a script. Their outputs are stripped on commit by nbstripout.
- `data/` and `output/` are git-ignored; don't commit them.
