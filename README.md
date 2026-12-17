# les-analytics

App Store, Google Play and Gemius analytics for the L'essentiel app and website.

## Layout

```
sync/                  fetch data from the APIs into data/ (Node 22 + TypeScript), one tool per source
  appstore-connect/      asc-sync: App Store Connect API analytics reports
  gemius/                gemius-sync: Gemius audience data
  google-play/           play-sync: Google Play Console reports (its Cloud Storage bucket)
data/                  all input data, not in git
  appstore-connect/      written by sync/appstore-connect
  gemius/                written by sync/gemius
  google-play/           written by sync/google-play
  exports/               files downloaded by hand from the dashboards
    app-store/             App Store Connect metrics (l'essentiel-<metric>-<from>-<to>.csv)
    google-play/           Google Play Console (android_device_updates.csv, android_install_base.csv)
lib/analytics/         shared Python code: paths, run directories, presentation style, data readers
analysis/<name>/       one directory per analysis: README, scripts (deliverables), notebooks (exploration)
output/<name>/         each run of an analysis's scripts, in its own timestamped directory, not in git
docs/                  the presentation style guide
```

The data flows one way: `sync/` writes `data/`, `analysis/` reads `data/` (through `lib/analytics`) and writes `output/`. Nothing under `analysis/` calls an API or needs a key.

## Setup

Once, from the repository root:

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt   # pandas, matplotlib, lib/analytics (editable), Jupyter kernel
.venv/bin/nbstripout --install --attributes .gitattributes          # strip notebook outputs on commit (per clone)
npm install                                                         # Prettier, to format Markdown, TypeScript, JSON, YAML
(cd sync/appstore-connect && npm install)                           # only to sync: Node 22
(cd sync/gemius && npm install)
(cd sync/google-play && npm install)
```

In VS Code, choose `.venv` as the Python interpreter and notebook kernel. Format the Markdown, TypeScript, JSON and YAML files you change with `npx prettier --write <files>` (settings in [`.prettierrc`](.prettierrc), e.g. compact Markdown tables); `npm run format:check` lists the files that differ. Then see [`analysis/README.md`](analysis/README.md) for the analyses and how to add one.

## Data sources

Each source has a sync tool in `sync/<source>/` (Node 22 + TypeScript) that fetches its data into `data/<source>/`, and a reader in [`lib/analytics/sources/`](lib/analytics/sources) that the analyses use: they need no key and no network. Each tool's README explains its credentials, configuration, commands and data directory.

| Source | Sync tool | Data | Python reader | Credentials |
| --- | --- | --- | --- | --- |
| App Store Connect API | [`sync/appstore-connect/`](sync/appstore-connect/README.md) (`asc-sync`) | `data/appstore-connect/` | `analytics.sources.asc` | two team API keys, `~/.appstoreconnect/` |
| Google Play Console | [`sync/google-play/`](sync/google-play/README.md) (`play-sync`) | `data/google-play/` | `analytics.sources.google_play` | a Google Cloud service account, `~/.googleplay/` |
| Gemius | [`sync/gemius/`](sync/gemius/README.md) (`gemius-sync`) | `data/gemius/` | `analytics.sources.gemius` | an API key, `~/.gemius/api.env` |
| Dashboard exports | downloaded by hand (below) | `data/exports/` | `analytics.paths.EXPORTS` |  |

- **App Store Connect API**: Apple's analytics reports, with what the dashboard exports don't have: downloads by type and app version, opt-in rate, sessions, crashes, ... Daily files since 1 Jan 2024. Apple deletes each file 35 days after creating it, so the sync must run regularly. Used by [`analysis/installations/`](analysis/installations).
- **Google Play Console**: the reports the Play Console writes to its Cloud Storage bucket: monthly CSV files with one row per day, e.g. installs and updates per app version. Used by [`analysis/installations/`](analysis/installations).
- **Gemius**: Luxembourg audience data (Gemius E API, `trendStats`) per website and app, by day, week and month. Used by [`analysis/market/`](analysis/market).

Each tool runs from its folder as `npm run asc|play|gemius -- <command>`. All have `sync` (download what is new, rebuild the tables) and `tables` (rebuild the tables without calling the API); `asc` and `play` also have `status`, and `gemius` has `info` and `nodes`, to see what is available (read-only). `npm test` runs a tool's tests against a simulated API.

### Daily jobs

Each tool has `scripts/sync.sh` (what the daily job runs) and `scripts/schedule.sh` to install it as a daily macOS launchd job:

```sh
sync/appstore-connect/scripts/schedule.sh install 07:30
sync/google-play/scripts/schedule.sh install 07:45
sync/gemius/scripts/schedule.sh install 08:00
sync/<source>/scripts/schedule.sh status       # installed? last exit code, end of the log
```

If the Mac is asleep at that time, the job runs when it wakes; a missed day is caught up by the next run. Logs are in `~/Library/Logs/les-analytics-<tool>.log`, and each run appends a line to `data/<source>/sync_log.jsonl`.

This repository is under `~/Desktop`, which macOS protects from background jobs. If a log shows `Operation not permitted`, give `/bin/bash` access in System Settings > Privacy & Security > Full Disk Access (or move the repository out of `~/Desktop`, then reinstall the jobs).

## App Store dashboard exports: `data/exports/`

Downloaded by hand: the App Store Connect dashboard metrics (one CSV per metric) into `data/exports/app-store/`, and the Google Play Console's "Device updates" and "Install base" into `data/exports/google-play/`. Used by [`analysis/release_updates/`](analysis/release_updates).

### The App Store metrics

- **Deletions**: The number of times your app was deleted on devices running iOS 12.3, macOS 10.15.1, tvOS 13.0, visionOS 1.0, or later. **Opt-in Only**.
- **Active Last 30 Days**: The total number of devices with at least one session within 30 days of the selected day. **Opt-in Only**.
- **Installations**: The total number of times your app has been installed. Includes redownloads and restores on the same or different device, downloads to multiple devices sharing the same Apple Account, and Family Sharing installations. **Opt-in Only**.
- **Sessions**: The number of times the app has been used for at least two seconds. **Opt-in Only**.
- **Active Devices**: The total number of devices with at least one session during the selected period. **Opt-in Only**.
- **Total Downloads**: The number of first-time downloads and redownloads on devices with iOS, macOS, tvOS, or visionOS.
- **First-Time Downloads**: The number of first-time downloads on devices with iOS, macOS, tvOS, or visionOS. Total Downloads: The number of first-time downloads and redownloads on devices with iOS, macOS, tvOS, or visionOS.
- **Product Page Views**: The number of times the app's product page was viewed on the App Store on devices running iOS 8, macOS 10.14.1, tvOS 9, visionOS 1.0, or later.
- **Updates**: The number of times the app has been updated to its latest version.
- **Impressions**: The number of times the app's icon was viewed on the App Store on devices running iOS 8, macOS 10.14.1, tvOS 9, visionOS 1.0, or later.
