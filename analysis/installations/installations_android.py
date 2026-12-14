"""Updates and installs per app version on Google Play, compared with the devices active in the last 30 days.

Reads the Play Console "installs" report by app version (data/google-play/, through
analytics.sources.google_play), for one app (--package, default the L'essentiel app): by day and
app version code, the update, install and uninstall events, and the active devices (devices that
have the app installed and were active in the last 30 days).

What this script does:
  1. Loads the report from --since (events are reported from Nov 2017).
  2. Sums the events per version code. A version counts as released during the data when its code
     is higher than that of every version with an event on the first day, and as a release when it
     also got at least MIN_EVENTS updates and installs (lower ones are test builds). The others are
     kept in the CSV but left off the poster's per-version charts.
  3. Compares each version with the active devices: on the day before its first day (all
     versions), and on the version itself at its peak.
  4. Writes, in a new directory per run, OUT/<YYYYmmdd-HHMMSS>_<package>/:
       installations.png and .pdf   a one-page poster in the presentation style
       per_version.csv              one row per version: events, first and last day, active devices
       monthly.csv                  one row per month: events, mean active devices
       daily_by_version.csv         one row per day and release: events and active devices on the version
       run.json                     the options, the data range and the totals

Usage:
  python analysis/installations/installations_android.py [--package com.swernerus.android.lessentiel]
      [--since 2024-01-01] [--cumulative-days 30] [--table-versions 20] [--out output/installations]
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
from matplotlib.ticker import FuncFormatter, MultipleLocator

from analytics.outputs import make_run_dir, output_dir
from analytics.sources import google_play
from analytics.style import (
    BG, BLUE, GRID, MUTED, NAVY, PERI, SLATE, TITLE_FONT, Box, Drawn, Pill, Text, calendar_axis, legend_row, num,
    ramp_colors, style_chart, text_width,
)
# The App Store script's chart drawers and page layout (this script's folder is on the import path).
from installations_ios import (
    EARLIER_MIN_SHARE, LABEL_MIN, PCW, PL, PW, aligned_cumulative, panel_header, plot, share, since_first_day,
    version_lines,
)

PACKAGE = "com.swernerus.android.lessentiel"
SOURCE = 'Google Play Console, "installs" report by app version (data/google-play/)'

UPDATE, INSTALL, UNINSTALL = "Update events", "Install events", "Uninstall events"
EVENTS = [UPDATE, INSTALL, UNINSTALL]
ACTIVE = "Active Device Installs"  # Google's column: devices with the app, active in the last 30 days
COLORS = {UPDATE: BLUE, INSTALL: PERI, UNINSTALL: SLATE, ACTIVE: NAVY}
NAMES = {UPDATE: "Updates", INSTALL: "Installs", UNINSTALL: "Uninstalls", ACTIVE: "Active devices"}

# A version released during the data needs this many updates and installs to count as a release.
MIN_EVENTS = 100
# The poster's share chart leaves out the shares under this (versions replaced by the next one within days).
SHARE_MIN = 0.5
FIRST_EVENTS = pd.Timestamp(2018, 1, 1)  # the event columns are filled from Nov 2017


# ------------------------------------------------------------------------- data


def load(package: str, since: pd.Timestamp) -> pd.DataFrame:
    """The daily report by version for one app from `since`: Date, version (code as text), the events and the
    active devices as numbers."""
    df = google_play.load_table("installs", "app_version")
    df = df[(df["Package Name"] == package) & (df["Date"] >= since)]
    if df.empty:
        raise SystemExit(f"no rows for {package} from {since:%Y-%m-%d}")
    df = df[df["App Version Code"] != ""].rename(columns={"App Version Code": "version"})
    for c in EVENTS + [ACTIVE]:
        df[c] = pd.to_numeric(df[c].replace("", None)).fillna(0).astype(int)
    return df[["Date", "version"] + EVENTS + [ACTIVE]].reset_index(drop=True)


def per_version(df: pd.DataFrame, total: pd.Series) -> pd.DataFrame:
    """One row per version, oldest first: the events, first and last day with an update or install, the active
    devices the day before its first day (all versions) and on the version at its peak, released and release."""
    pv = df.groupby("version")[EVENTS].sum()
    pv["events"] = pv[UPDATE] + pv[INSTALL]
    ev = df[df[UPDATE] + df[INSTALL] > 0]
    pv = pv.join(ev.groupby("version")["Date"].agg(first_day="min", last_day="max"))
    peak = df.loc[df.groupby("version")[ACTIVE].idxmax(), ["version", ACTIVE, "Date"]].set_index("version")
    pv["peak_active"] = peak[ACTIVE]
    pv["peak_day"] = peak["Date"]
    pv["active_before"] = pv["first_day"].map(lambda d: total.get(d - pd.Timedelta(days=1), np.nan))
    pv["share_updated"] = pv["events"] / pv["active_before"]
    pv["peak_share"] = pv["peak_active"] / pv["active_before"]
    pv = pv.loc[sorted(pv.index, key=int)]
    # Released during the data: a higher code than every version with an event on the first day.
    start = df["Date"].min()
    newest_at_start = max((int(v) for v in ev.loc[ev["Date"] == start, "version"]), default=0)
    pv["released"] = [int(v) > newest_at_start and pd.notna(pv.at[v, "first_day"]) for v in pv.index]
    pv["release"] = pv["released"] & (pv["events"] >= MIN_EVENTS)
    pv.index.name = "version"
    return pv


def monthly(df: pd.DataFrame, total: pd.Series) -> pd.DataFrame:
    """Events per month (first day of the month), and the mean of the daily active devices."""
    m = df.groupby(pd.Grouper(key="Date", freq="MS"))[EVENTS].sum()
    m["active_devices_mean"] = total.resample("MS").mean().round().astype(int)
    m.index.name = "month"
    return m


def daily_by_version(df: pd.DataFrame, pv: pd.DataFrame, column: str | list[str]) -> pd.DataFrame:
    """`column` (summed, if several) per day of each release: one column per version, every day of the data, 0 on
    days without a row, empty before the version's first day."""
    rel = pv[pv["release"]]
    d = df[df["version"].isin(rel.index)].assign(value=df[column].sum(axis=1) if isinstance(column, list)
                                                 else df[column])
    d = d.pivot_table(index="Date", columns="version", values="value", aggfunc="sum", fill_value=0)
    d = d.reindex(index=pd.date_range(df["Date"].min(), df["Date"].max()), columns=rel.index, fill_value=0)
    d = d.astype(float)
    for v in d.columns:
        d.loc[d.index < rel.at[v, "first_day"], v] = float("nan")
    d.index.name = "date"
    return d


def earlier_versions(daily: pd.DataFrame, first_days: pd.Series, years: list[int]) -> dict[int, list[str]]:
    """Per calendar year, the versions released before it that had at least EARLIER_MIN_SHARE of their total in it."""
    year_share = daily.groupby(daily.index.year).sum() / daily.sum()
    return {y: [v for v in daily.columns if first_days[v].year < y and year_share.at[y, v] >= EARLIER_MIN_SHARE]
            for y in years}


# ----------------------------------------------------------------------- poster


def keys(columns: list[str]) -> list:
    return [("square", COLORS[c], NAMES[c]) for c in columns]


def shown_medians(rel: pd.DataFrame) -> dict[str, float]:
    """Median share updated and peak share of the releases, each over the shares of at least SHARE_MIN (the dots of
    the poster's share chart)."""
    return {c: float(rel.loc[rel[c] >= SHARE_MIN, c].median()) for c in ("share_updated", "peak_share")}


def percent_axis(ax) -> None:
    ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{v * 100:.0f} %"))


def version_bars(versions: pd.DataFrame, slots: int, ymax: float):
    """A chart drawer: per version, updates and installs as a stacked bar, its peak active devices as a dot and the
    active devices the day before its first day as a dash."""
    def draw(ax, w, h):
        style_chart(ax)
        x = np.arange(len(versions))
        ax.bar(x, versions[UPDATE], 0.64, color=COLORS[UPDATE], lw=0.6, edgecolor=BG)
        ax.bar(x, versions[INSTALL], 0.64, bottom=versions[UPDATE], color=COLORS[INSTALL], lw=0.6, edgecolor=BG)
        ax.scatter(x, versions["active_before"], marker="_", s=110, color=NAVY, linewidths=2.4, zorder=3)
        ax.scatter(x, versions["peak_active"], s=34, color=NAVY, edgecolors=BG, linewidths=1.3, zorder=4)
        ax.set_xticks(list(x))
        ax.set_xticklabels(versions.index, rotation=90)
        ax.set_xlim(-0.6, slots - 0.4)
        ax.spines["bottom"].set_bounds(-0.6, len(versions) - 0.4)
        ax.set_ylim(0, ymax)
    return draw


def share_dots(rel: pd.DataFrame, first: pd.Timestamp, last: pd.Timestamp):
    """A chart drawer: per release, by its first day, updates and installs and its peak active devices as shares
    of the active devices the day before; only the shares of at least SHARE_MIN, on an axis starting there."""
    def draw(ax, w, h):
        style_chart(ax)
        for col, color in [("share_updated", BLUE), ("peak_share", NAVY)]:
            kept = rel[rel[col] >= SHARE_MIN]
            ax.plot(kept["first_day"], kept[col], "o", ms=6.5, color=color, mec=BG, mew=1.3)
        ax.set_xlim(first - pd.Timedelta(days=5), last + pd.Timedelta(days=5))
        ax.set_ylim(SHARE_MIN - 0.02, max(1.0, rel[["share_updated", "peak_share"]].max().max() * 1.03))
        ax.yaxis.set_major_locator(MultipleLocator(0.1))
        percent_axis(ax)
        calendar_axis(ax)
    return draw


def poster_elements(df: pd.DataFrame, pv: pd.DataFrame, months: pd.DataFrame, events: pd.DataFrame,
                    total: pd.Series, package: str, cumulative_days: int,
                    table_versions: int, generated: datetime) -> tuple[list, float]:
    """The poster's elements, and the page height in inches."""
    first, last = df["Date"].min(), df["Date"].max()
    period = f"{first:%-d %b %Y} – {last:%-d %b %Y}"
    rel = pv[pv["release"]]
    years = sorted(rel["first_day"].dt.year.unique())
    by_year = {y: rel[rel["first_day"].dt.year == y] for y in years}
    slots = max(len(v) for v in by_year.values())
    first_days = rel["first_day"]
    cal_years = list(range(first.year, last.year + 1))

    # Header: pill, title, what is counted, and the totals as a row of figures.
    intro = Text(f"Every update and install of the app {package} from Google Play, by app version code, and the "
                 f"devices that have the app installed and were active in the last 30 days (Google's \"active "
                 f"devices\"), in total and per version. Updates and installs are events: a device that installs "
                 f"twice counts twice. {len(rel)} releases from {rel['first_day'].min():%-d %b %Y} to "
                 f"{rel['first_day'].max():%-d %b %Y}.", PL, 1.8, PCW, 13, spacing=1.4)
    els = [Pill("App analytics · Google Play", PL, 0.6),
           Text("Google Play: updates per app version, and active devices", PL, 1.1, PCW, 30, bold=True,
                font=TITLE_FONT),
           intro]
    top = intro.top + intro.height + 0.4
    els.append(Text(f"Events, {period}, and active devices on the last day", PL, top, PCW, 12, color=MUTED,
                    bold=True))
    top += 0.4
    figures = [(UPDATE, df[UPDATE].sum(), "update events"), (INSTALL, df[INSTALL].sum(), "install events"),
               (UNINSTALL, df[UNINSTALL].sum(), "uninstall events"),
               (ACTIVE, total.iloc[-1], f"active in the 30 days to {last:%-d %b %Y}")]
    step = PCW / len(figures)
    for i, (c, value, caption) in enumerate(figures):
        x = PL + i * step
        els += [Box(x, top + 0.04, 0.15, 0.15, COLORS[c], radius=0.02),
                Text(NAMES[c], x + 0.24, top, step, 12, color=MUTED),
                Text(num(value), x, top + 0.3, step, 28, bold=True, font=TITLE_FONT),
                Text(caption, x, top + 0.82, step, 10.5, color=MUTED)]
    top += 1.45

    # 1. Per month, complete months only.
    full = months[months.index + pd.offsets.MonthEnd(0) <= last]
    half = (PCW - 0.5) / 2
    right = PL + half + 0.5

    def month_lines(columns):
        def draw(ax, w, h):
            style_chart(ax)
            for c in columns:
                ax.plot(full.index, full[c], color=COLORS[c], lw=2.4)
            ax.set_ylim(0, None)
            calendar_axis(ax)
        return draw

    els += [Text("Updates per month", PL, top, half, 16, bold=True, font=TITLE_FONT),
            Text("Installs and uninstalls per month", right, top, half, 16, bold=True, font=TITLE_FONT),
            Drawn(PL, top + 0.42, half, 0.3, legend_row(keys([UPDATE]), "", size=11)),
            Drawn(right, top + 0.42, half, 0.3, legend_row(keys([INSTALL, UNINSTALL]), "", size=11)),
            Drawn(PL, top + 0.85, half, 3.0, month_lines([UPDATE]), pad=(0.85, 0.4, 0.05, 0.1)),
            Drawn(right, top + 0.85, half, 3.0, month_lines([INSTALL, UNINSTALL]), pad=(0.75, 0.4, 0.05, 0.1))]
    top += 0.85 + 3.0 + 0.45

    # 2. Updates and installs of each version day by day, one row per calendar year.
    named = rel["events"] >= LABEL_MIN
    earlier = earlier_versions(events, first_days, cal_years)
    ymax = events.max().max() * 1.35  # room for the version names above the peaks
    els += panel_header("Updates and installs per day, by app version",
                        [("line", BLUE, "Versions released that year"),
                         ("line", SLATE, "Earlier versions still updated to that year")],
                        f"Update and install events together · named: versions with {num(LABEL_MIN)}+", top)
    top += 0.85
    for y in cal_years:
        els += [Text(str(y), PL, top, PCW, 11.5, color=MUTED, bold=True),
                Drawn(PL, top + 0.3, PCW, 2.6, version_lines(events, first_days, y, earlier[y], ymax, named),
                      pad=(0.85, 0.4, 0.05, 0.1))]
        top += 0.3 + 2.6 + 0.15
    top += 0.3

    # 3. Each version's running total of updates and installs by day since its first day.
    cum = since_first_day(events, cumulative_days)
    year_colors = ramp_colors(years)
    short = [v for v in cum.columns if cum[v].isna().any()]
    els += panel_header(f"Cumulative updates and installs by day since the version's first day, first "
                        f"{cumulative_days} days",
                        [("square", year_colors[y], str(y)) for y in years],
                        "Release year · thin lines: each version · thick lines: median per release year, "
                        f"labelled with its day-{cumulative_days - 1} value", top)
    els.append(Drawn(PL, top + 0.85, PCW, 4.2, aligned_cumulative(cum, first_days.dt.year, year_colors),
                     pad=(0.85, 0.65, 0.05, 0.1)))
    top += 0.85 + 4.2 + 0.1
    note = Text("Update and install events together. Day 0 is the version's first day with an update or install. "
                + (f"{len(short)} version{'s' if len(short) != 1 else ''} ({', '.join(short)}) "
                   f"{'have' if len(short) != 1 else 'has'} fewer than {cumulative_days} days of data: "
                   f"{'their lines stop' if len(short) != 1 else 'its line stops'} at {last:%-d %b %Y}, and the "
                   f"median of a day counts the versions with data that day." if short else ""),
                PL, top, PCW, 9.5, color=MUTED, spacing=1.4)
    els.append(note)
    top += note.height + 0.45

    # 4. Per version: updates and installs against the active devices, one row of bars per release year.
    ymax = max(rel["events"].max(), rel["peak_active"].max(), rel["active_before"].max()) * 1.05
    els += panel_header("Updates and installs per app version, and active devices",
                        keys([UPDATE, INSTALL]) + [("line", NAVY, "Active devices the day before its first day"),
                                                   ("dot", NAVY, "Peak active devices on the version")],
                        "One bar per version, by release year", top)
    top += 0.85
    for y in years:
        n = len(by_year[y])
        els += [Text(f"Released in {y} · {n} version{'s' if n != 1 else ''}", PL, top, PCW, 11.5, color=MUTED,
                     bold=True),
                Drawn(PL, top + 0.3, PCW, 2.9, version_bars(by_year[y], slots, ymax), pad=(0.85, 0.75, 0.05, 0.1))]
        top += 0.3 + 2.9 + 0.15
    top += 0.3

    # 5. The same as shares of the active devices the day before, by first day, from SHARE_MIN.
    shares = rel.dropna(subset=["active_before"])
    medians = shown_medians(shares)
    low = {c: int((shares[c] < SHARE_MIN).sum()) for c in medians}
    els += panel_header("Updates and installs, and peak active devices, as a share of the active devices the day "
                        "before, per app version",
                        [("dot", BLUE, "Updates and installs"), ("dot", NAVY, "Peak active devices on the version")],
                        f"One dot per version · median of the dots: {share(medians['share_updated'])} and "
                        f"{share(medians['peak_share'])}", top)
    els.append(Drawn(PL, top + 0.85, PCW, 3.6, share_dots(shares, first, last), pad=(0.85, 0.4, 0.05, 0.1)))
    top += 0.85 + 3.6 + 0.1
    note = Text(f"Shares under {SHARE_MIN * 100:.0f} % are left out: {low['share_updated']} of the "
                f"{len(shares)} versions for updates and installs, {low['peak_share']} for peak active devices, "
                f"mostly versions replaced by the next one within days. The active devices of all versions are at "
                f"times about 8'000 lower, from 30–36 days after a release until the next one (probably devices "
                f"counted as active only because they updated the app): the versions released then have higher "
                f"shares.", PL, top, PCW, 9.5, color=MUTED, spacing=1.4)
    els.append(note)
    top += note.height + 0.45

    # 6. The latest versions as a table.
    els.append(Text(f"The latest {table_versions} versions: updates, installs and active devices", PL, top, PCW, 16,
                    bold=True, font=TITLE_FONT))
    top += 0.55
    recent = rel.sort_values("first_day").tail(table_versions)
    columns = [("Version", "version", None), ("First day", "first_day", None), ("Update\nevents", UPDATE, UPDATE),
               ("Install\nevents", INSTALL, INSTALL), ("Uninstall\nevents", UNINSTALL, UNINSTALL),
               ("Active\nbefore", "active_before", None), ("Peak\nactive", "peak_active", None),
               ("Share\nupdated", "share_updated", None), ("Peak\nshare", "peak_share", None)]
    num_w = (PCW - 1.0 - 1.45) / (len(columns) - 2)
    widths = [1.0, 1.45] + [num_w] * (len(columns) - 2)
    line_h = 11 * 1.25 / 72
    x = PL
    for (name, _, key), w in zip(columns, widths):
        align = "left" if x < PL + 2.4 else "right"
        els.append(Text(name, x, top + (2 - name.count("\n") - 1) * line_h, w, 11, color=MUTED, bold=True,
                        align=align))
        if key:  # colour key just left of the header's first line
            first_w = text_width(name.split("\n")[0], 11, bold=True)
            els.append(Box(x + w - first_w - 0.2, top + 0.04, 0.12, 0.12, COLORS[key], radius=0.02))
        x += w
    top += 2 * line_h + 0.12

    def cell(field: str, r: pd.Series, version: str) -> str:
        v = version if field == "version" else r[field]
        if field == "first_day":
            return f"{v:%-d %b %Y}"
        if field in ("share_updated", "peak_share"):
            return "" if pd.isna(v) else share(v)
        if isinstance(v, str):
            return v
        return "" if pd.isna(v) else num(v)

    for version, r in recent.iterrows():
        els.append(Box(PL, top, PCW, 0.01, GRID, radius=0))
        x = PL
        for (name, field, _), w in zip(columns, widths):
            els.append(Text(cell(field, r, version), x, top + 0.07, w, 11, bold=field in ("version", "share_updated"),
                            align="left" if x < PL + 2.4 else "right"))
            x += w
        top += 0.3
    els.append(Box(PL, top, PCW, 0.01, GRID, radius=0))
    top += 0.15
    note = Text(f"Events are counted until {last:%-d %b %Y}: the latest versions are still being updated to. Active "
                f"before: devices active in the last 30 days, on any version, the day before the version's first day. "
                f"Peak active: the most devices active in the last 30 days on the version, on any day. Share updated: "
                f"update and install events ÷ active before. Peak share: peak active ÷ active before.",
                PL, top, PCW, 9.5, color=MUTED, spacing=1.4)
    els.append(note)
    top += note.height + 0.4

    # Footer: source, what was left out, generated date.
    old = pv[~pv["released"]]
    test = pv[pv["released"] & ~pv["release"]]
    source = Text(f"Source: {SOURCE}, {package}, {period}.\n"
                  f"Left out of the per-version charts: {len(old)} versions already out on {first:%-d %b %Y} "
                  f"({num(old['events'].sum())} updates and installs), whose counts would start part-way through "
                  f"their life, and {len(test)} later versions with fewer than {MIN_EVENTS} updates and installs "
                  f"(test builds, {num(test['events'].sum())}); they are in per_version.csv. Monthly charts: complete "
                  f"months only.", PL, top + 0.2, PCW - 2.2, 9.5, spacing=1.5)
    els += [Box(PL, top, PCW, 0.012, GRID, radius=0), source,
            Text(f"Generated {generated:%-d %b %Y %H:%M}", PW - PL - 2.2, top + 0.2, 2.2, 9.5, color=MUTED,
                 align="right")]
    return els, top + 0.2 + source.height + 0.5


# ------------------------------------------------------------------------- main


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--package", default=PACKAGE, help=f"the app's package name (default {PACKAGE})")
    ap.add_argument("--since", type=pd.Timestamp, default=pd.Timestamp(2024, 1, 1),
                    help="first day of data to use, from 2018-01-01 (default 2024-01-01, as the App Store data)")
    ap.add_argument("--cumulative-days", type=int, default=30,
                    help="days since a version's first day on the cumulative chart (default 30)")
    ap.add_argument("--table-versions", type=int, default=20,
                    help="how many of the latest versions the table lists (default 20)")
    ap.add_argument("--out", type=Path, default=output_dir("installations"),
                    help="parent of the per-run directories (default output/installations/)")
    args = ap.parse_args()
    if args.since < FIRST_EVENTS:
        ap.error(f"--since must be {FIRST_EVENTS:%Y-%m-%d} or later: the events start in Nov 2017")
    if args.table_versions < 1:
        ap.error("--table-versions must be at least 1")
    if args.cumulative_days < 5:
        ap.error("--cumulative-days must be at least 5")

    df = load(args.package, args.since)
    total = df.groupby("Date")[ACTIVE].sum()
    total = total.reindex(pd.date_range(total.index.min(), total.index.max()))
    pv = per_version(df, total)
    if not pv["release"].any():
        raise SystemExit(f"no release of {args.package} from {args.since:%Y-%m-%d}")
    months = monthly(df, total)
    events = daily_by_version(df, pv, [UPDATE, INSTALL])
    active = daily_by_version(df, pv, ACTIVE)

    started = datetime.now()
    run_dir = make_run_dir(args.out, started, args.package)
    pv.reset_index().to_csv(run_dir / "per_version.csv", index=False, date_format="%Y-%m-%d", float_format="%.4f")
    months.reset_index().to_csv(run_dir / "monthly.csv", index=False, date_format="%Y-%m-%d")
    long = pd.DataFrame({"events": events.stack(), "cumulative": events.cumsum().stack(),
                         "active_devices": active.stack()}).dropna().astype(int)
    long = long.reset_index()
    long.insert(2, "day", (long["date"] - long["version"].map(pv["first_day"])).dt.days)
    long.to_csv(run_dir / "daily_by_version.csv", index=False, date_format="%Y-%m-%d")
    els, height = poster_elements(df, pv, months, events, total, args.package, args.cumulative_days,
                                  args.table_versions, started)
    plot(els, height, run_dir / "installations")  # .png and .pdf

    rel = pv[pv["release"]]
    medians = shown_medians(rel)
    run_info = {
        "run_at": started.isoformat(timespec="seconds"),
        "source": SOURCE,
        "options": {"package": args.package, "since": f"{args.since:%Y-%m-%d}",
                    "cumulative_days": args.cumulative_days, "table_versions": args.table_versions},
        "data": {"first_day": f"{df['Date'].min():%Y-%m-%d}", "last_day": f"{df['Date'].max():%Y-%m-%d}"},
        "versions": {"releases": len(rel), "test_builds": int((pv["released"] & ~pv["release"]).sum()),
                     "left_out": int((~pv["released"]).sum()), "first": rel.index[0], "last": rel.index[-1]},
        "events": {c: int(df[c].sum()) for c in EVENTS},
        "active_devices_last_day": int(total.iloc[-1]),
        # Over the releases with a share of at least SHARE_MIN, as on the poster.
        "share_min": SHARE_MIN,
        "median_share_updated": round(medians["share_updated"], 4),
        "median_peak_share": round(medians["peak_share"], 4),
    }
    (run_dir / "run.json").write_text(json.dumps(run_info, indent=2) + "\n")
    print(f"{args.package}: {len(rel)} releases {rel['first_day'].min():%Y-%m-%d} to "
          f"{rel['first_day'].max():%Y-%m-%d}, {num(rel['events'].sum())} updates and installs, "
          f"median share updated {share(medians['share_updated'])}, peak share {share(medians['peak_share'])} "
          f"(shares of {SHARE_MIN * 100:.0f} % or more)")
    print(f"Outputs written to {run_dir}")


if __name__ == "__main__":
    main()
