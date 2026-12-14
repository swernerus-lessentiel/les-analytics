# play-sync: Google Play Console reports

`play-sync` (Node 22 + TypeScript) keeps a local copy of the reports the Play Console writes to its Google Cloud Storage bucket, in `data/google-play/` (not in git). Analyses read it through `analytics.sources.google_play`. It is separate from `data/exports/google-play/`, the Play Console charts downloaded by hand.

The Play Console writes reports for every app of the developer account to a private bucket named `pubsite_prod_rev_<number>`. The statistics (`stats/installs/`, `stats/ratings/`, `stats/crashes/`, ...) are **monthly CSV files with one row per day**, named `<type>_<package>_<YYYYMM>_<dimension>.csv`: one file per dimension (`overview`, `app_version`, `country`, `device`, `os_version`, ...), so each is broken down by one dimension only (no app version × country). They hold counts, never individual installations: per day, installs, updates (upgrades) and uninstalls, per device and as events. App versions are version codes (e.g. 26112), not names. Google rewrites the current month's files every day. The files are UTF-16, stored gzip-compressed (`Content-Encoding: gzip`): they download decompressed, so their MD5 in the bucket, that of the compressed bytes, can't be checked against them. The tables are UTF-8.

First run against the real bucket on 14 Dec 2026; the files and columns are described below ([The installs tables](#the-installs-tables-tablesinstalls)). `npm run play -- status` lists what the bucket holds.

Setup: see [Setup](../../README.md#setup) in the main README (`npm install` in `sync/google-play/`), then the service account below.

## The service account

`play-sync` reads the bucket as a Google Cloud **service account**: an identity for programs, with its own email address. It is set up in two places: **Google Cloud** creates it and its key; the **Play Console** gives it access to the reports. It needs no Google Cloud role: its access to the bucket comes only from the Play Console.

Current setup: project `lessentiel-iphone`, service account `play-reports@lessentiel-iphone.iam.gserviceaccount.com`, key in `~/.googleplay/service-account.json`.

### 1. Google Cloud: the service account and its key

In the [Cloud Console](https://console.cloud.google.com):

1. Choose a project in the picker at the top, or create one (**New project**). It needs no billing.
2. **IAM & Admin > Service Accounts > Create service account**. Name it (e.g. `play-reports`); its email becomes `play-reports@<project-id>.iam.gserviceaccount.com`. Click **Create and continue**, skip "Grant this service account access to project" (no role is needed), then **Done**.
3. Open the service account, tab **Keys > Add key > Create new key > JSON > Create**. The browser downloads the key, **once**: Google keeps no copy.
4. Move it out of the downloads, readable only by you:

    ```sh
    mkdir -p ~/.googleplay
    mv ~/Downloads/<project-id>-*.json ~/.googleplay/service-account.json
    chmod 600 ~/.googleplay/service-account.json
    ```

The same with `gcloud`:

```sh
gcloud iam service-accounts create play-reports --project=<project-id> --display-name="Play Console reports"
gcloud iam service-accounts keys create ~/.googleplay/service-account.json \
  --iam-account=play-reports@<project-id>.iam.gserviceaccount.com
chmod 600 ~/.googleplay/service-account.json
```

If Google refuses to create a key ("Service account key creation is disabled"), the organization's policy `iam.disableServiceAccountKeyCreation` forbids keys (the default for organizations created since 2024). Either ask the Google Cloud admin for an exception on the project, or use no key: give your own Google account the role **Service Account Token Creator** on the service account (open it > **Permissions > Grant access**), then sign in with

```sh
gcloud auth application-default login --impersonate-service-account=play-reports@<project-id>.iam.gserviceaccount.com
```

Without a key file, `play-sync` uses these Application Default Credentials. They depend on your own sign-in, so they don't suit a job running unattended.

### 2. Play Console: access to the reports

An admin of the Play developer account, in the [Play Console](https://play.google.com/console), at the account level (the list of all apps, not inside one app):

1. **Users and permissions > Invite new users**. Email address: the service account's email.
2. Tab **Account permissions**: tick **View app information and download bulk reports (read-only)**. It must be an account permission: the same permission given on one app's page doesn't open the bucket. Nothing else is needed.
3. **Invite user**. A service account doesn't accept invitations: it is active at once.

A new permission can take up to a day to reach the bucket; until then the bucket answers HTTP 403 (`does not have storage.objects.list access`). Developers report, though Google doesn't document it, that saving a small change to one app's store listing (and reverting it) makes it apply sooner.

The bucket's name: **Download reports > Statistics > Copy Cloud Storage URI** gives `gs://pubsite_prod_rev_<number>/stats/installs/`; put the bucket name in `bucket:` in [`sync/google-play/config.yaml`](config.yaml). The number can differ from the developer account ID in the Play Console URLs (it does for this account): copy it rather than typing it. HTTP 404 means a wrong bucket name; HTTP 403, a missing (or not yet active) permission.

### 3. Check

```sh
cd sync/google-play
npm run play -- status          # the bucket's folders and, for the sync list, files, apps, months, dimensions
```

or with `gcloud`: `gcloud auth activate-service-account --key-file=$HOME/.googleplay/service-account.json`, then `gcloud storage ls gs://<bucket>/stats/installs/`.

Never put the key in this repository. If it is lost or exposed, delete it in the service account's **Keys** tab and create a new one: the Play Console permission belongs to the service account's email, not to the key, so it stays.

`play-sync` finds the credentials in this order: `--key-file PATH`, `$GOOGLE_PLAY_KEY_FILE`, `~/.googleplay/service-account.json` if it exists, else Application Default Credentials. It prints which it uses. A key file must be a service account key (`"type": "service_account"`).

## Choosing what to sync: `config.yaml`

| Field | Default | Meaning |
| --- | --- | --- |
| `bucket` | | The bucket's name (`gs://` and a folder are removed if pasted with them) |
| `reports` | `[stats/installs]` | Folders of the bucket to keep a copy of; `status` lists the folders |
| `packages` | `[]` | Only the files of these apps (package names); empty: every app of the account |

## Keeping it up to date: `play-sync sync`

`sync` lists the configured folders, downloads every file that is new or that Google rewrote since the last run (it compares the file's generation), then rebuilds the tables. The same command does the first download and the updates; a run with nothing new only lists the folders.

```sh
sync/google-play/scripts/sync.sh                               # = npm run play -- sync (used by the daily job)
npm run play -- sync --report stats/ratings                    # one folder instead of the list
npm run play -- tables                                         # rebuild the tables from raw/, no API call
```

Run it daily (macOS launchd), as for [`asc-sync`](../appstore-connect/README.md):

```sh
sync/google-play/scripts/schedule.sh install 07:45   # daily at 07:45; if the Mac is asleep, it runs on wake
sync/google-play/scripts/schedule.sh run             # run it now as the schedule would
sync/google-play/scripts/schedule.sh status
sync/google-play/scripts/schedule.sh uninstall
```

The log is `~/Library/Logs/les-analytics-play-sync.log`. If the log shows `Operation not permitted`, see [Daily jobs](../../README.md#daily-jobs) in the main README (Full Disk Access). If the bucket refuses access, the run stops with `Status: access_denied` and the permission it needs (exit code 1).

Other commands: `npm run build` (compiles to `sync/google-play/dist/`), `npm test` (tests against a simulated bucket), `npm run typecheck`.

## The data directory: `data/google-play/`

```
data/google-play/
  manifest.json      bucket, and per folder: files, apps, months, dimensions; per table: rows, dates, columns
  sync_log.jsonl     one line per sync run: status, API requests, errors, files downloaded per folder
  raw/<object name>  the bucket's files as Google wrote them, e.g. raw/stats/installs/installs_<package>_202611_app_version.csv
  raw/index.json     per file: the generation stored, size, MD5, when Google wrote it and when it was downloaded
  tables/<type>/<dimension>.csv   e.g. tables/installs/app_version.csv
```

- `raw/` holds the latest version of each file: a rewritten file replaces the one before. Files removed from the bucket are kept.
- Tables join every month and app of a report type and dimension: Google's columns (the union over all files), dates as `YYYY-MM-DD`, then `source_file`. Files without a dimension in their name go to `tables/<type>/all.csv`.
- Another location can be used with `GOOGLE_PLAY_DATA_DIR` or `--data-dir`. A data directory holds one bucket.

Reading it from Python (scripts and notebooks, with `.venv`):

```python
from analytics.sources import google_play
google_play.tables()                                      # the tables: type, dimension, rows, dates, apps
df = google_play.load_table("installs", "app_version")    # Date as datetime, the rest as text
updates = pd.to_numeric(df["Daily Device Upgrades"])      # column names as in Google's files
```

## The installs tables: `tables/installs/`

Checked on the bucket's files on 14 Dec 2026: 3 apps, Nov 2011 to Dec 2026. Every table has the same layout, one row per day, app and value of its dimension:

**`Date` | `Package Name` | the dimension's column | the counts | `source_file`**

| Table | Dimension's column | Holds |
| --- | --- | --- |
| `overview` | (none) | the totals per day and app |
| `app_version` | `App Version Code` | the version code (e.g. 26112), not the version name |
| `os_version` | `Android OS Version` | the device's Android version |
| `device` | `Device` | the phone or tablet model |
| `country` | `Country` | two-letter country code |
| `language` | `Language` | the device's language setting |
| `carrier` | `Carrier` | the mobile network operator |
| `tablets` | `Tablets` | tablet or not; **ends in July 2017**, and has no event columns |

The counts, the same in every table. "Device" counts phones and tablets; "User" counts Google accounts (one account can have the app on several devices); "events" count actions (a device that reinstalls twice is two install events). The meanings are Google's; the periods are those in which the column is filled in `overview`.

| Column | Meaning | Filled |
| --- | --- | --- |
| `Daily Device Installs` | devices that installed the app that day | whole history |
| `Daily Device Uninstalls` | devices that removed it that day | whole history |
| `Daily Device Upgrades` | devices that updated it that day | whole history |
| `Daily User Installs` | accounts that installed it that day | whole history |
| `Daily User Uninstalls` | accounts that removed it that day | whole history |
| `Total User Installs` | accounts that ever installed it (cumulative) | whole history |
| `Current Device Installs` | devices that have the app installed | **until Nov 2016** |
| `Current User Installs` | accounts that have the app installed | **until Nov 2016** |
| `Active Device Installs` | devices with the app installed, active in the last 30 days | **from Sep 2016** |
| `Install events` | every install, reinstalls included | **from Nov 2017** |
| `Update events` | every update | **from Nov 2017** |
| `Uninstall events` | every uninstall | **from Nov 2017** |

`source_file` is the bucket file the row comes from.

- Each table breaks the counts down by one dimension only: no app version × country.
- A column missing from a file is empty in its rows: count only within the period a column is filled.
- `device.csv` is large (11 million rows, 1.6 GB): with `load_table`, everything is read as text, which takes several GB of memory. Read only the columns needed (`pd.read_csv(..., usecols=...)`) or filter by package.
- Only installation statistics so far: ratings and crashes (`stats/ratings`, `stats/crashes`) are other folders, commented out in [`config.yaml`](config.yaml).
