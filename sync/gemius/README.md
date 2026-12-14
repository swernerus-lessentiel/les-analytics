# gemius-sync: Gemius audience data

`gemius-sync` (Node 22 + TypeScript) fetches audience data from the [Gemius E API](https://e-api.gemius.com/docs/index.html) for the nodes (media channels) chosen in [`sync/gemius/config.yaml`](config.yaml), by type or by id, and keeps a local copy up to date in `data/gemius/` (not in git). The API's OpenAPI description is in `sync/gemius/gemius-openapi-docs.json`.

It uses the `trendStats` endpoint: one value per node, per period and metric, with all platforms together (no split per platform). Days, weeks and months are each fetched on their own, because unique counts (`unique_browsers`, `unique_apps`, ...) are not additive: a month's unique browsers is not the sum of its days.

Setup, once:

1. Generate an API key for the Audience study at <https://e.gemius.com/account/api> (since 29 Oct 2025 these are separate from Prism keys).
2. Put it in `~/.gemius/api.env` (outside this repository) and make the file readable only by you:

    ```sh
    mkdir -p ~/.gemius && echo 'GEMIUS_API_KEY=...' > ~/.gemius/api.env && chmod 600 ~/.gemius/api.env
    ```

    Another file can be used with `--key-file PATH` or `GEMIUS_KEY_FILE`; without a file, `gemius-sync` reads the environment variable `GEMIUS_API_KEY`.
3. `cd sync/gemius && npm install` (see also [Setup](../../README.md#setup) in the main README)

## Choosing what to sync: `config.yaml`

| Field | Default | Meaning |
| --- | --- | --- |
| `market` | `lu` | Market ISO code |
| `start` | `2026-12-01` | First day synced when `sync` gets no `--from`; weeks and months that overlap it are included |
| `period_types` | `[day, week, month]` | Period types synced |
| `metrics` | `all` | Every metric `trendStats` offers to the key, except those that depend on which nodes are in the request (`*_share`, `*_composition`, `min/max_dup_users`, `exclusive_*`, `affinity_index*`); for weeks and months also `<metric>#avg_daily` (average daily value) when the metric has it. Or a list of metric ids |
| `platforms` | `all` | Every platform `trendStats` offers to the key, as one total. Or a list, e.g. `[phones, tablets]` |
| `filters` | `{}` | Optional `trendStats` filters sent as they are, e.g. `{geoTypes: [domestic]}` |
| `request_interval_seconds` | `5` | Least time between the starts of two API requests, for every command and retry |
| `node_types` | `[]` | Node types to sync, e.g. `[domain, application, service_3]`: every node of these types in the trees (media tree and aggregate trees), worked out again at each sync from the trees of the last published day. The current file takes everything down to the third level (1,581 nodes on 9 Dec 2026) |
| `nodes` | `[]` | Nodes to sync in addition: `- id: 123456` with an optional `name:` (a label for the file only) |

```sh
cd sync/gemius
npm run gemius -- info                     # markets; metrics, platforms, filters and node types of trendStats; published periods
npm run gemius -- nodes --search essentiel # node ids, types and parents, to put in config.yaml
npm run gemius -- nodes                    # the configured nodes as the trees list them, and how many node_types selects
```

A request carries at most 1000 nodes (the API's limit): with more, each run of periods is fetched in several requests. Custom trees are not used (their nodes need `publisherGroups`).

## Keeping it up to date: `gemius-sync sync`

`sync` fetches, for every period type, the **published** periods from `start` (or `--from`) to the last published one (or `--to`) that are missing for any configured node, then rebuilds the tables. With `node_types` it first reads the trees (one more API call). Nothing stored is fetched again, so the same command does the first download, the daily update and a catch-up after missed days. A node added to `config.yaml`, or appearing in the trees for `node_types`, is fetched alone, from `start`. A node with no data in a period is recorded as fetched and not asked again. Days are requested 31 at a time, weeks 13, months 12.

```sh
sync/gemius/scripts/sync.sh                                        # = npm run gemius -- sync (used by the daily job)
npm run gemius -- sync --from 2025-01-01                           # extend the history
npm run gemius -- sync --from 2026-11-01 --to 2026-11-30 --force   # fetch a range again (e.g. if Gemius revised it)
npm run gemius -- sync --period month --node 123456 --dry-run      # only show which requests would be made
npm run gemius -- tables                                           # rebuild the tables from raw/, no API call
```

| Option | Meaning |
| --- | --- |
| `--from` / `--to YYYY-MM-DD` | The date range (default: `start` to the last published period) |
| `--period TYPE` | Only `day`, `week` or `month` (repeatable) |
| `--node ID` | Only this node of `nodes` or `node_types` (repeatable) |
| `--force` | Fetch the range again even if stored; the newest fetch wins in the tables |
| `--dry-run` | Only list the requests a sync would make |

Changing `market`, `platforms` or `filters` makes the next sync fetch everything again; adding a metric fetches the periods that lack it. If the API refuses a request, the run stops with the API's message (`Status: error`, exit code 1); on HTTP 429 it retries with a pause, then stops (`Status: rate_limited`) and the next run continues.

Run it daily (macOS launchd), as for [`asc-sync`](../appstore-connect/README.md):

```sh
sync/gemius/scripts/schedule.sh install 08:00   # daily at 08:00; if the Mac is asleep, it runs on wake
sync/gemius/scripts/schedule.sh run             # run it now as the schedule would
sync/gemius/scripts/schedule.sh status
sync/gemius/scripts/schedule.sh uninstall
```

The log is `~/Library/Logs/les-analytics-gemius-sync.log`. If the log shows `Operation not permitted`, see [Daily jobs](../../README.md#daily-jobs) in the main README (Full Disk Access).

Other commands: `npm run build` (compiles to `sync/gemius/dist/`), `npm test` (tests against a simulated API), `npm run typecheck`.

## The data directory: `data/gemius/`

```
data/gemius/
  manifest.json            settings, nodes, and per table: rows, nodes, first and last period, columns
  sync_log.jsonl           one line per sync run: status, API requests, errors, periods fetched per type
  meta/                    the last marketInfo, periods and trees answers
  raw/<period type>/<first day>_<last day>_<fetched at>.json
                           each trendStats request with the API's answer, as returned; never modified
  tables/day.csv, week.csv, month.csv
```

- Tables have one row per node and period: `period` (first day), `last_day`, `node_id`, `node_name` (as Gemius names it), one column per metric (`#` becomes `_`, e.g. `unique_browsers_avg_daily`), then `platforms` (those requested, `+`-separated), `fetched_at` and `source_file`.
- For each node and period, the newest fetch made with the current settings wins. The API's summary rows (all requested nodes together) are left out, since they depend on which nodes were in the request.
- Another location can be used with `GEMIUS_DATA_DIR` or `--data-dir`.

```python
from analytics.sources import gemius
daily = gemius.load_table("day")      # period and last_day as datetimes
monthly = gemius.load_table("month")
trees = gemius.trees()                # meta/trees.json: the media tree of the last sync
```

Tested on a simulated API only: the first real `info` and `sync` will show whether the API's answers match its documentation.

Analyses of this data live in [`analysis/market/`](../../analysis/market), described in its [README](../../analysis/market/README.md): `market_trend.py` compares each website and app with the other websites or apps, to split its trend into the market's and its own.
