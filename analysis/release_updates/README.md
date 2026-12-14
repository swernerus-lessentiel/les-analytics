# Install base: updates per release

Goal: estimate how many devices have the app installed, used or not.

Most App Store metrics are opt-in only. **Updates** is not: every device with the app installed and automatic updates on downloads each new version, even if the app is never opened. Counting how many devices update after each release therefore tracks the reachable install base.

The same analysis runs on either platform (`--platform`):

| Platform           | Data                                                                             | Since                                  |
| ------------------ | -------------------------------------------------------------------------------- | -------------------------------------- |
| `iphone` (default) | App Store Connect "Updates": `data/exports/app-store/l’essentiel-updates-*.csv` | 1 Dec 2021 (earlier days are all zero) |
| `android`          | Google Play Console "Device updates": `data/exports/google-play/android_device_updates.csv` | 8 Dec 2021                             |

The last panel of the figure also draws each platform's daily active devices, on the same axis as the release totals: iPhone "Active Last 30 Days" (opt-in users only) from `data/exports/app-store/l’essentiel-active_last_30_days-*.csv`, Android "Install base" from `data/exports/google-play/android_install_base.csv`. Because the iPhone metric only counts users who opted in to share usage data, the panel also draws an estimate for all iPhone users, dashed: Active Last 30 Days / 40%, an assumed opt-in rate (`optin_rate` in `PLATFORMS`). Apple's `App Opt In` report, synced into `data/appstore-connect/`, gives the real rate among new downloaders.

## The poster: `release_updates.py`

`release_updates.py` does this:

1. Detects release days from jumps in daily updates (at least 2x the minimum of the previous 3 days, and at least +2,500 on iPhone, +1,500 on Android, which has fewer users). Releases often roll out over 3-4 days (iPhone since 2025, Android staged rollouts); jumps within 3 days are merged and day 0 is the start of the rise in updates.
2. Keeps isolated releases: no other release in the 5 days before nor in the 10 days after, and no second jump inside the 10 days followed.
3. Writes each run to its own directory, `output/release_updates/<date>-<time>_<platform>_b<before>_a<after>/` (e.g. `output/release_updates/20261207-171300_android_b5_a10/`), so runs can be compared side by side:
    - `release_updates.png` and `release_updates.pdf`: a one-page poster in the Data Team presentation style (see [`analytics.style`](../../lib/analytics/style.py)), as an image and as a vector PDF (sharp at any zoom, editable text)
    - `releases_all.csv`: all detected releases, with the checks applied to each. On Android, `rollout_notes` lists the Play Console rollout events (started, increased, halted, with the rollout %) from 7 days before day 0 to the end of the window, to check what each detected release really was
    - `releases_selected.csv`: the selected releases with their daily values (`d0`, `d1`, ...)
    - `release_windows_long.csv`: the same, one row per release and day
    - `run.json`: when it ran, the options and detection parameters, the data range and the yearly summary

Run it:

```sh
.venv/bin/python analysis/release_updates/release_updates.py                       # iPhone, defaults: --before 5 --after 10
.venv/bin/python analysis/release_updates/release_updates.py --before 7 --after 14
.venv/bin/python analysis/release_updates/release_updates.py --platform android
```

| Option       | Default  | Meaning                                                                                      |
| ------------ | -------- | -------------------------------------------------------------------------------------------- |
| `--platform` | `iphone` | `iphone` or `android`                                                                        |
| `--before N` | 5        | No other release in the N days before a release (0 disables the check)                       |
| `--after N`  | 10       | No other release in the N days after a release; also the number of days followed (5 minimum) |
| `--out DIR`  | `output` | Directory the run directories are created in                                                 |

## iPhone findings

Data up to 5 Dec 2026, defaults, 66 of 96 releases selected:

| Year | Releases | Median updates in first 10 days |
| ---- | -------- | ------------------------------- |
| 2022 | 10       | 179k                            |
| 2023 | 14       | 184k                            |
| 2024 | 14       | 198k                            |
| 2025 | 12       | 118k                            |
| 2026 | 16       | 96k                             |

- Between January and May 2025, the 10-day total fell from about 180k to about 100k per release, and has been stable at 93-109k since.
- The rollout shape changed at the same time: before 2025 updates peaked on day 1-2 and decayed slowly (days 5-9 added about 55k); now they ramp up to a peak on day 3-4 and drop sharply on day 5 (days 5-9 add about 20k).
- Opt-in "Active Last 30 Days" stayed flat at 22-24k over the same period, so the drop is in dormant installs or in how updates reach them, not in active users.
- Open question: did the release process change in early 2025 (phased release, higher minimum iOS version)? Devices stuck on an older iOS keep the app installed but no longer show up in Updates.
- Known anomalies, annotated on the figure when selected: 24 Aug 2022 (low, right after a May 2022 data outage; excluded by the 5-day rule) and 23 Apr 2023 (probably two releases in one window).

## Android findings

Data up to 6 Dec 2026, defaults, 53 of 121 releases selected:

| Year | Releases | Median updates in first 10 days |
| ---- | -------- | ------------------------------- |
| 2022 | 10       | 37k                             |
| 2023 | 12       | 30k                             |
| 2024 | 13       | 30k                             |
| 2025 | 9        | 27k                             |
| 2026 | 9        | 29k                             |

- Much smaller and steadier than iPhone: about 30k devices per release, with a slow decline from 2022 and no 2025 break.
- Almost all updates come in the first 5 days (days 5-9 add 2-5k), so the 10-day window captures nearly the whole release.
- More releases are detected than versions shipped, because staged rollout steps (e.g. 25% then 100%) can each look like a release; the isolation rules drop most of them. Check `rollout_notes` for outliers: 1 Nov 2022 (67k, two versions reaching 100% three days apart), 15 Nov 2022 (60k, the same version pushed to 100% twice), and 20 Jan 2025 and 23 Apr 2026 (9k and 14k, staged rollouts halted part-way).

## Presentation slides: `release_deck.py`

The same analysis on both platforms, drawn as 16:9 slides in the Data Team presentation style (as in the "Traffic October to early December 2026" deck): pale blue background, a blue section pill above each title, Inter Tight titles and Inter text, a slate-to-navy palette (oldest to newest year), numbers as `1'234` and `-1,2 %`. One chart per slide, yearly medians only, neutral titles, the method in an appendix.

```sh
.venv/bin/python analysis/release_updates/release_deck.py                   # defaults: --before 5 --after 10
.venv/bin/python analysis/release_updates/release_deck.py --before 7 --after 14
```

Writes `output/release_updates/<date>-<time>_deck_b<before>_a<after>/`:

- `slides.pdf`: one page per slide, vector, fonts embedded
- `slides.pptx`: the same slides for Google Slides, PowerPoint or Keynote (upload to Drive, or File > Import slides into an existing deck). Text, pills and boxes are editable shapes; charts, legends and the title-slide panels are transparent images, also saved in `charts/`
- `run.json`: the options, the slide names and the release counts

Slides: title; per platform, the median 10-day updates per year (with the latest year and its change vs the previous and the first year), the updates per release with active devices, and the median cumulative updates by day since release; appendix with the method and the daily updates per platform.

The style (colours, fonts, number format, pills, legend rows, chart styling, page layout in inches) lives in [`analytics.style`](../../lib/analytics/style.py), shared by the deck and the `release_updates.py` poster. The fonts are in [`lib/analytics/fonts/`](../../lib/analytics/fonts) (Inter and Inter Tight, SIL Open Font License) and are used for the PDF and the charts without being installed. Google Slides has both fonts; to see them in the PPTX in PowerPoint or Keynote, install the `.ttf` files (double-click) or the full families from Google Fonts.
