# asc-sync: App Store Connect API analytics reports

The App Store Connect API gives analytics reports the dashboard exports in `data/exports/` don't have (downloads by type and app version, opt-in rate, ...). The work is split in three parts:

| Directory | What | Language |
| --- | --- | --- |
| `sync/appstore-connect/` (this folder, `asc-sync`) | Talks to the API: creates the report requests, checks what is available, downloads the reports and keeps them up to date | Node 22 + TypeScript |
| `data/appstore-connect/` | The data: the files as Apple delivered them, plus one clean table per report. Not in git | CSV, JSON |
| [`lib/analytics/sources/asc.py`](../../lib/analytics/sources/asc.py) | Reads `data/appstore-connect/` for the analyses (`analytics.sources.asc`) | Python |

[`analysis/installations/`](../../analysis/installations) reads it. Analyses read `data/appstore-connect/` through `analytics.sources.asc`, so they need no key and no network.

Setup: see [Setup](../../README.md#setup) in the main README (`npm install` in `sync/appstore-connect/`).

## Credentials

Two App Store Connect **team** API keys, so the Admin key is used only once:

| Key | Role | Used for |
| --- | --- | --- |
| admin | **Admin** | `npm run asc -- create`, once |
| reports | **Sales and Reports** (or Finance) | `npm run asc -- status`, `sync` |

Creating them (Account Holder or Admin):

1. The first time only, the Account Holder enables the API: Users and Access > Integrations > **Request Access**, accept the terms and submit. Apple reviews the request.
2. Users and Access > Integrations > App Store Connect API > **Team Keys** > **Generate API Key** (or **+**). Give it a name (e.g. `analytics-admin`), choose the role under Access, and click Generate. Team keys apply to all apps.
3. Download the key: a file `AuthKey_<KEY_ID>.p8`, which **can only be downloaded once**. Move it to `~/.appstoreconnect/private_keys/` and run `chmod 600` on it.
4. Repeat for the second key (e.g. `analytics-reports`, Sales and Reports).

`asc-sync` reads the key from a key file (the Python analysis needs no key). Each key has its own file, `~/.appstoreconnect/admin.env` and `~/.appstoreconnect/reports.env` (outside this repository, readable only by you), with these 4 lines:

| Variable               | What                                                  | Where to find it                                             |
| ---------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| `ASC_KEY_ID`           | Key ID, e.g. `2X9R4HXF34`                             | Team Keys list, next to the key                              |
| `ASC_ISSUER_ID`        | Issuer ID (a UUID), the same for both keys            | Top of the Team Keys page                                    |
| `ASC_PRIVATE_KEY_PATH` | Path to `AuthKey_<KEY_ID>.p8`                         | Downloaded once when the key is created; Apple keeps no copy |
| `ASC_APP_ID`           | The app's Apple ID (numeric)                          | App Store Connect > the app > App Information                |

`asc-sync` loads the right file itself: `admin.env` for `create`, `reports.env` for everything else, so the Admin key is never used by mistake. It prints which key it uses. To use another file, pass `--key-file PATH` or set `ASC_KEY_FILE`. Without a key file (e.g. on a server later), it reads the same names from environment variables.

Never put a key or these files in this repository. If a `.p8` file is lost or exposed, revoke the key in the same Integrations page and generate a new one.

## Report requests

Apple generates the reports only once the app has two **report requests**: a one-time snapshot (the history since 1 Jan 2024) and an ongoing one (new data every day). One request produces every analytics report.

```sh
cd sync/appstore-connect
npm run asc -- create                     # once (admin.env); data arrives 24-48 hours later
npm run asc -- status                     # any time (reports.env)
npm run asc -- status --filter download
```

- `status` (the default, read-only) lists the app's requests and whether Apple still runs them, every report available with the exact name the API uses (grouped by category; the names differ from Apple's help pages), and for the reports in the sync list, how many daily files are available and how many are stored.
- `create` creates the snapshot or ongoing request if the app has no active one. Run it again if Apple stops the ongoing request for inactivity (`status` and `sync` warn when it does). `create --new-snapshot` asks for a new snapshot even if one exists, e.g. to fill a gap in the history; Apple may refuse while another snapshot exists.

## Downloading and keeping up to date: `asc-sync sync`

Apple deletes each report file 35 days after creating it, so the reports must be downloaded regularly and kept locally. `sync` downloads every new file of the reports listed under `reports:` in [`sync/appstore-connect/config.yaml`](config.yaml) into `data/appstore-connect/`, then rebuilds their tables. Files already downloaded are never downloaded again, so the same command does the initial download and the updates. Edit `config.yaml` to choose the reports (names as `status` lists them; all of them, by category, in [`appstore-available-reports.txt`](appstore-available-reports.txt); another config file with `--config PATH`). Most of them are not analysed yet: they are kept so that their history builds up before anyone needs it.

```sh
sync/appstore-connect/scripts/sync.sh                          # = npm run asc -- sync (used by the daily job)
sync/appstore-connect/scripts/sync.sh --report "App Opt In"    # only one report
```

**Initial download**: once `status` shows files available, run `sync/appstore-connect/scripts/sync.sh`. It fetches the ongoing request's recent files first (they expire first), then the snapshot's history. Apple allows 3600 API requests per hour per key, and the history takes about 1100 requests per report, so with 5 reports the first run stops at the limit ("Status: rate_limited"; what was downloaded is kept). Run it again an hour later to finish.

**Updates**: the ongoing request adds one file per report per day. Run the sync **daily**: a run with nothing new takes seconds, missed days are caught up by the next run, and regular downloads keep Apple from stopping the ongoing request for inactivity. Weekly also works, as long as no gap reaches 35 days. To run it daily automatically (macOS launchd):

```sh
sync/appstore-connect/scripts/schedule.sh install 07:30   # daily at 07:30; if the Mac is asleep, it runs on wake
sync/appstore-connect/scripts/schedule.sh run             # run it now as the schedule would, to test it
sync/appstore-connect/scripts/schedule.sh status          # installed? last exit code, end of the log
sync/appstore-connect/scripts/schedule.sh uninstall
```

- The log is `~/Library/Logs/les-analytics-asc-sync.log`; each run also appends a line to `data/appstore-connect/sync_log.jsonl`.
- If the log shows `Operation not permitted`, see [Daily jobs](../../README.md#daily-jobs) in the main README (Full Disk Access).
- `npm run asc -- tables` rebuilds the tables and manifest from the stored files without calling the API.

Other commands: `npm run build` (compiles to `sync/appstore-connect/dist/`, for running with plain `node` on a server later), `npm test` (tests against a simulated API), `npm run typecheck`.

## The data directory: `data/appstore-connect/`

```
data/appstore-connect/
  manifest.json      format version, and per report: API name, files, requests, tables (rows, date range, columns)
  sync_log.jsonl     one line per sync run: status, API requests, errors, new files per report
  raw/<report>/<access type>/<request id>/<granularity>/
      <processing date>_<instance id>_<n>.gz   the files as Apple delivered them (gzipped, tab-separated)
      <processing date>_<instance id>.json     what each file is (report, request, granularity, checksums);
                                               written last, so a download interrupted half-way is ignored
  tables/<report>/<granularity>.csv            e.g. tables/app-opt-in/daily.csv
```

- `<report>` is the report's name in lower case with dashes, e.g. `app-downloads-standard`. Granularities are those Apple delivers for the report (standard reports are often daily only).
- Tables have Apple's columns, as named in the report, then `source_access_type`, `source_request_id` and `source_processing_date`. **Each date comes from one request only** (the newest snapshot, then the ongoing request for later dates), so rows can be summed without counting the overlap twice. Rows are not aggregated.
- `raw/` is never modified: the tables can always be rebuilt from it. Another location can be used with `ASC_DATA_DIR` (both `asc-sync` and `analytics.sources.asc` read it) or `--data-dir`.

Reading it from Python (scripts and notebooks, with `.venv`):

```python
from analytics.sources import asc
import pandas as pd
asc.reports()                                      # what is stored: names, files, tables, date range
df = asc.load_report("App Opt In")                 # daily table as a DataFrame (Date as datetime, the rest as text)
df = asc.load_report("App Opt In", "monthly")
counts = pd.to_numeric(df["Downloading Users"])
```

Values are text (so app versions such as 26.10 stay intact): convert counts with `pd.to_numeric`.
