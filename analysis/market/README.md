# Market analysis

Analyses of the Luxembourg media market based on the Gemius data in `data/gemius/tables/` (`day.csv`, `week.csv`, `month.csv`), kept up to date by [`sync/gemius`](../../sync/gemius) and read through `analytics.sources.gemius`.

Scripts run from the repository root, like the other analyses:

```sh
.venv/bin/python analysis/market/<script>.py
```

[`explore.ipynb`](explore.ipynb) is a starting point for exploring the data: it loads the tables and the media tree, and imports `market_trend.py`'s functions.

## Websites and apps against the rest of the market: `market_trend.py`

How much of a website's or an app's trend is its own, and how much is the market's. Each node of type `domain` (a website) is compared with the other domains, and each node of type `application` (a mobile app) with the other applications, all as listed in the media tree of the last sync (`data/gemius/meta/trees.json`). A node's market is **the rest of the market**: the total of the other nodes of its type, **never including the node itself**. Its change splits into the market's change and its own part, which is the change relative to the market (the change in its share):

```
1 + node change = (1 + market change) × (1 + own part)
```

```sh
.venv/bin/python analysis/market/market_trend.py                                 # everything below
.venv/bin/python analysis/market/market_trend.py --metric visits --basis avg_daily
.venv/bin/python analysis/market/market_trend.py --types application --recent 6
.venv/bin/python analysis/market/market_trend.py --exclude "Eldoradio App:2025-01:2025-03"
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--metric` | `audience visits` | `audience` is `unique_browsers` for websites and `unique_apps` for apps (Gemius fills only one of the two for each type); `visits` |
| `--basis` | `avg_daily month` | `avg_daily`: Gemius' average daily value in each month (`<metric>_avg_daily`); `month`: the monthly value, e.g. the month's unique browsers |
| `--types` | `domain application` | Node types analysed |
| `--start` | `2024-04` | First month analysed (see below) |
| `--overview-exclude` | `Eldoradio` `Eldoradio App` | Nodes left off the whole-market charts and their total; they stay in every other chart and figure. Give the option with no name to keep them all |
| `--index-base` | `2025-01` | Month where the indexes are 100; a node with no data that month starts at its first month with data after it |
| `--recent` | `3` | Months in the recent summary window |
| `--exclude` |  | `NODE:YYYY-MM:YYYY-MM`: leave out a node's months by hand (repeatable) |

What it computes, per metric and basis:

- **The whole market of each type**: all websites together and all apps together, chain-linked the same way (each month's change over the nodes with data in both months), with `--index-base` = 100. Eldoradio and Eldoradio App are left off these charts and their total by default (`--overview-exclude`): their visits index runs from 7 (website) to 945 (app) and flattens the other lines.

And per node:

- **Monthly**: the node's index and its market's index (`--index-base` = 100, from that month on), and their ratio. The market is chain-linked: each month's change only counts the other nodes with data in both months, so a node joining or dropping out of the data doesn't move the rest of the market.
- **Against a year earlier**, month by month: node, market and own part, with the same other nodes in both months.
- **Two summary windows**: the year to date (e.g. Jan–Nov 2026 vs Jan–Nov 2025) and the last `--recent` months, against the same months a year earlier, on the months the node has data for in both years.

Months left out: a node-month with any day at 0 or missing in the daily table is left out, for the node and for the rest of the market, because Gemius counts such days as 0 in its daily average. On the data up to Nov 2026 this catches the months before Eldoradio App, Le_Quotidien App and Tageblatt App were measured (until Aug, Jul and Sep 2024), Eldoradio App in March 2025, Le_Quotidien App in November 2026, and Tageblatt App from January 2026 (from 7 Jan 2026 it reports a handful of unique apps per day).

Why the analysis starts in April 2024 by default: in March 2024 Gemius moved much of the L'essentiel and RTL audience from their websites to their apps (websites about -40 %, apps about 2× and 7× in one month). Before that, websites would show a large own gain against an apparently collapsing market. Other breaks the script does not correct:

- Eldoradio App comes back from its March 2025 gap at about 3× its earlier level. Year-on-year changes spanning April 2025 include that step; use `--exclude "Eldoradio App:2025-01:2025-03"` to keep it out of the 2026 comparisons.
- RTL's website visits fall by about 35'000 a day from December 2025 while RTL Luxembourg App gains about 45'000. This looks like traffic moving from web to app, and shows as an own gain for the app and an own loss for the website.

Each run writes to `output/market/<YYYYmmdd-HHMMSS>_market_trend/`:

- `monthly.csv`: one row per metric, basis, node and month: `value`, `market_value` (the other nodes with data that month), `others` (how many), `node_index`, `market_index`, `relative_index`, `node_yoy`, `market_yoy`, `own_yoy`, `yoy_others` (the other nodes with data in both years)
- `summary.csv`: one row per metric, basis, node and window: `months_used`, `node_change`, `market_change`, `own_part`
- `market_total.csv`: the whole-market totals as charted (without `--overview-exclude`), one row per type, metric, basis and month: `value` (every node with data that month), `nodes`, `step` (the month's change over the nodes with data in both months), `index`
- `left_out.csv`: the node-months left out, and why
- `market_trend_<metric>_<basis>.png` and `.pdf`: a poster per metric and basis. For websites, then apps: the whole market and every node on one chart (index, log scale; each node in its own colour and line style, named at its end), the summary windows (market change, node change and own part per node), then one small chart per node with its index and its market's
- `run.json`: the options, the data range and the windows
