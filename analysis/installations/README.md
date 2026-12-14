# Installations per app version

How many devices install or update to each version of the app: on the App Store split by type of installation (first-time download, redownload, restore, auto-update, manual update); on Google Play as update, install and uninstall events, compared with the devices active in the last 30 days.

- [`installations_ios.py`](installations_ios.py): App Store, the poster and the per-version table ([below](#the-app-store-poster-installations_iospy)).
- [`installations_android.py`](installations_android.py): Google Play, the poster and the per-version table ([below](#google-play-installations_androidpy)). It imports the App Store script's chart drawers.
- [`explore.ipynb`](explore.ipynb): exploration of the App Store reports, the download types and the versions.

## Scope

- **App Store**: iPhone and iPad together, all territories: no split by device or country.
- **Google Play**: one app, `com.swernerus.android.lessentiel` by default (`--package` for the others), all devices and countries. Versions are version codes (41177), not names.
- **The five download types as Apple names them**, not grouped further.

## Data

iPhone and iPad: the App Store Connect API reports in `data/appstore-connect/`, read through `analytics.sources.asc`, from 1 Jan 2024.

| Report | Opt-in only | App Version | Type column |
| --- | --- | --- | --- |
| App Downloads Standard / Detailed | no | yes | `Download Type`: Auto-update, Manual update, Restore, Redownload, First-time download |
| App Store Installation and Deletion Standard / Detailed | yes | yes | `Event` (Install / Delete) × `Download Type` |
| Platform App Installs | | no | `Install Type` (Apple's other names: Update, Reinstall, First-time install, ...), from Mar 2024 |

**App Downloads Standard** is the main source: every device, not only those that opted in, with the version and the type. Its daily totals per type match the dashboard exports in `data/exports/app-store/` exactly (Updates = Auto-update + Manual update, First-Time Downloads, Redownloads).

## First observations (data up to 10 Dec 2026)

- Auto-updates are about 92 % of all downloads; first-time downloads about 0.2 %.
- A normal release reaches about 80,000–130,000 auto-updates; most arrive on days 1–2, the rest within a week.
- From its first day, the median version gets about half its downloads within 7 days, 91 % within 14 days and nearly all within 30, when the next version replaces it.
- Some versions have few auto-updates but the usual ~4,000 manual updates (26.6.1, 26.7.0, 26.7.1, 26.11.0): probably replaced by the next version within days, before automatic updates reached most devices.
- Old versions (1.x, 2.x) show a few redownloads and manual updates in 2024, perhaps devices on old iOS versions getting the last build they support.
- The opt-in report (Installation and Deletion) classifies updates differently: no Auto-update, and 1.7 M "Manual update". Not used for the types until this is understood.

## The App Store poster: `installations_ios.py`

```sh
.venv/bin/python analysis/installations/installations_ios.py                    # App Store, all devices
.venv/bin/python analysis/installations/installations_ios.py --device iPhone    # iPhones only
.venv/bin/python analysis/installations/installations_ios.py --cumulative-days 60 --table-versions 30
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--device` | `all` | `all` (iPhone, iPad and the few Mac, iPod and Vision downloads together), `iPhone` or `iPad` |
| `--cumulative-days` | `30` | Days since a version's first day on the cumulative chart (day 0 to day N-1) |
| `--table-versions` | `20` | How many of the latest versions the poster's table lists |
| `--out` | `output/installations/` | Parent of the run directories |

A version counts as **released during the data** when it is newer than every version downloaded on the first day of the data (1 Jan 2024). The others (23.13.1 and older: versions already out then, and old builds that devices on old systems still download) are left off the per-version charts, because their counts start part-way through their life; they stay in `per_version.csv` with `released` = False. A version's **first day** is its first day with any download.

Each run writes to `output/installations/<YYYYmmdd-HHMMSS>_<device>/`:

- `installations.png` and `.pdf`: a one-page poster:
    - downloads per download type over the whole period
    - updates and other downloads per month
    - downloads per day of each version, one row per calendar year (all download types together). Versions released that year are in blue; earlier versions that still got at least 10 % of their downloads that year (e.g. a version released in December) in slate. Versions with at least 10'000 downloads are named at their peak
    - the running total of each version by day since its first day in the data (day 0), for `--cumulative-days` days: one thin line per version and the median per release year, coloured by release year. Versions with fewer days of data stop early; the median of a day counts the versions with data that day
    - updates and other downloads per version, one row of bars per release year
    - a table of the latest versions
- `per_version.csv`: one row per version: the five download types, `total`, `first_day`, `last_day`, `released`
- `monthly.csv`: one row per month, the five download types (the last month may be incomplete)
- `daily_by_version.csv`: one row per day and released version, from its first day: `day` (days since its first day), `downloads` (all types) and `cumulative`
- `run.json`: the options, the data range, the versions counted and the totals per type

## Google Play: `installations_android.py`

### Data

The Play Console "installs" report by app version, `data/google-play/tables/installs/app_version.csv` (written by [`sync/google-play/`](../../sync/google-play), read through `analytics.sources.google_play`), from 1 Jan 2024 by default (`--since`; the events start in Nov 2017). Per day and version code:

| Column | Meaning (Google's) | Used as |
| --- | --- | --- |
| `Update events` | every update to the version | updates |
| `Install events` | every install, reinstalls included | installs |
| `Uninstall events` | every uninstall | uninstalls |
| `Active Device Installs` | devices with the version installed that were active in the last 30 days | active devices |

There is no download type: "Update events" mix automatic and manual updates, and "Install events" first installs and reinstalls. Events count actions, not devices: a device that updates to two versions in a row (41174 on 24 Nov, 41177 two days later) counts once for each. The per-version rows add up to the app's `overview` table (the active devices exactly). "Active" is Google's definition, not the app's own count of users: Google doesn't say whether the app has to be opened.

A version is **released during the data** when its code is higher than that of every version with an update or install on the first day of the data, and a **release** when it also got at least 100 updates and installs (below that: test builds, 23 since 2024 with 82 events in all). Only releases are on the per-version charts; everything is in `per_version.csv`. A version's **first day** is its first day with an update or install.

Each version is compared with the active devices:

- **active before**: devices active in the last 30 days, all versions, on the day before the version's first day;
- **peak active**: the most devices active in the last 30 days on the version itself, on any day;
- **share updated** = (updates + installs) ÷ active before, and **peak share** = peak active ÷ active before.

### First observations (data up to 9 Dec 2026)

- 74 releases since Jan 2024, 55 of them with 10'000+ updates and installs; most of the other 19 (176–7'478) are probably hotfixes or releases replaced by the next version within days.
- About 42'000 active devices in 2026 (60'000 in early 2024). Updates are 96 % of the events, installs 4 %.
- For the median release with 10'000+ updates and installs, updates and installs equal 64 % of the devices active the day before, and the version peaks at 65 % of them, a median 13 days after its first day. The median release gets a quarter of its updates and installs by day 2 and 81 % by day 6; in 2026 most releases get 25'000–37'000.
- The total of active devices drops by about 8'000 at once, 30–36 days after a release, and comes back with the next release: 18 Aug–3 Sep 2025, 25 Oct 2025–23 Jan 2026 (no release in between), 24 Feb–2 Mar 2026, 28 Aug–4 Sep 2026. Probably devices that count as active only because they updated the app, and stop counting 30 days after the update. If so, about 8'000 of the 42'000 "active devices" don't use the app, and the share of the devices actually using the app that update is higher than the share above.

### Running it

```sh
.venv/bin/python analysis/installations/installations_android.py                      # L'essentiel, from 2024
.venv/bin/python analysis/installations/installations_android.py --since 2018-01-01   # from the first full year of events
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--package` | `com.swernerus.android.lessentiel` | the app's package name |
| `--since` | `2024-01-01` | first day of data (2018-01-01 or later), as the App Store data |
| `--cumulative-days` | `30` | days since a version's first day on the cumulative chart |
| `--table-versions` | `20` | how many of the latest releases the poster's table lists |
| `--out` | `output/installations/` | parent of the run directories |

Each run writes to `output/installations/<YYYYmmdd-HHMMSS>_<package>/`:

- `installations.png` and `.pdf`: a one-page poster:
    - updates, installs and uninstalls per month
    - updates and installs per day of each version, one row per calendar year (as the App Store poster)
    - the running total of updates and installs of each version by day since its first day, with the median per release year
    - per release, one row of bars per release year: updates and installs, with the active devices before and the peak active devices on the version
    - share updated and peak share per release, by first day: only the shares of 50 % or more (versions replaced by the next one within days are left out), with their medians (66 % and 67 % up to 9 Dec 2026)
    - a table of the latest releases
- `per_version.csv`: one row per version code: the three events, `events` (updates + installs), `first_day`, `last_day`, `peak_active`, `peak_day`, `active_before`, `share_updated`, `peak_share`, `released`, `release`
- `monthly.csv`: one row per month: the three events, `active_devices_mean` (the last month may be incomplete)
- `daily_by_version.csv`: one row per day and release, from its first day: `day`, `events` (updates + installs), `cumulative`, `active_devices`
- `run.json`: the options, the data range, the versions counted, the totals and the median shares (of 50 % or more, as on the poster)

## Open questions

- Is `App Version` always the version installed (for an update, the version updated to)?
- Google Play: what makes a device "active"? The drops of about 8'000 after each release suggest that an update counts as activity. And why do some releases get more updates than active devices at their peak (36'361 updates and installs against 30'240 for 38650)? Devices updating more than once, devices active only on the day they update, or devices counted under several accounts?
