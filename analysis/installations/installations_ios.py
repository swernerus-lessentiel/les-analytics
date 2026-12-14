"""Downloads per app version, by download type, from the App Store Connect API.

Reads Apple's "App Downloads Standard" report (data/appstore-connect/, through
analytics.sources.asc): every download of the app from the App Store, not only
from users who opted in to share data, by day, app version and download type
(Auto-update, Manual update, Restore, Redownload, First-time download).

What this script does:
  1. Loads the report, optionally for one device type (--device).
  2. Sums the downloads per app version and download type. A version counts as
     released during the data when it is newer than every version downloaded on
     the data's first day; older versions (builds that devices on old systems
     still download, and versions already out on the first day, whose counts
     are incomplete) are kept in the CSV but left off the poster.
  3. Writes, in a new directory per run, OUT/<YYYYmmdd-HHMMSS>_<device>/:
       installations.png and .pdf   a one-page poster in the presentation style
       per_version.csv              one row per version: first and last day, downloads per type, total
       monthly.csv                  one row per month: downloads per type
       daily_by_version.csv         one row per day and version: days since its first day, downloads (all
                                    types) and their running total
       run.json                     the options, the data range and the totals

Usage:
  python analysis/installations/installations_ios.py [--device all|iPhone|iPad] [--cumulative-days 30]
      [--table-versions 20] [--out output/installations]
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates
import matplotlib.patheffects as pe
import matplotlib.pyplot as plt
import pandas as pd

from analytics.outputs import make_run_dir, output_dir
from analytics.sources import asc
from analytics.style import (
    BG, BLUE, GRID, LABEL_PT, MUTED, NAVY, PERI, RAMP, RC, SLATE, TICK_PT, TITLE_FONT, Box, Drawn, Pill, Text,
    calendar_axis, legend_row, num, ramp_colors, render_page, spread, style_chart, text_width,
)

REPORT = "App Downloads Standard"
SOURCE = 'App Store Connect API, "App Downloads Standard" report (data/appstore-connect/)'

# The five download types, each with one colour on every chart. Updates and the other
# downloads differ by a factor of about 20, so they are drawn on separate charts.
UPDATES = ["Auto-update", "Manual update"]
OTHERS = ["First-time download", "Restore", "Redownload"]  # stacking order, bottom first
TYPES = UPDATES + OTHERS
COLORS = {"Auto-update": NAVY, "Manual update": PERI,
          "First-time download": RAMP[3], "Restore": SLATE, "Redownload": BLUE}

# Versions with at least this many downloads are labelled on the daily chart.
LABEL_MIN = 10_000
# A year's row of the daily and cumulative charts also draws the versions released before that year
# that got at least this share of their downloads during it (e.g. a version released in December).
EARLIER_MIN_SHARE = 0.10

# One tall page, as wide as a slide so type sizes read the same.
PW, PL = 13.333, 0.8
PCW = PW - 2 * PL
HALO = [pe.Stroke(linewidth=5.5, foreground=BG), pe.Normal()]  # page-coloured halo around median lines


# ------------------------------------------------------------------------- data


def version_key(v: str) -> tuple:
    """Sort app versions numerically: 26.9.1 < 26.10.0."""
    return tuple(int(p) if p.isdigit() else -1 for p in str(v).split("."))


def load_downloads(device: str) -> pd.DataFrame:
    """The daily report with Counts as numbers, for one device type or all ("all")."""
    df = asc.load_report(REPORT)
    df["Counts"] = pd.to_numeric(df["Counts"])
    if device != "all":
        df = df[df["Device"] == device]
        if df.empty:
            raise SystemExit(f"no downloads for device {device!r}")
    return df


def per_version(df: pd.DataFrame) -> pd.DataFrame:
    """One row per version, oldest first: first and last day, downloads per type, total, released."""
    pv = df.pivot_table(index="App Version", columns="Download Type", values="Counts", aggfunc="sum", fill_value=0)
    pv = pv.reindex(columns=TYPES, fill_value=0)
    pv["total"] = pv[TYPES].sum(axis=1)
    pv = pv.join(df.groupby("App Version")["Date"].agg(first_day="min", last_day="max"))
    pv = pv.loc[sorted(pv.index, key=version_key)]
    # Released during the data: newer than every version downloaded on the first day.
    start = df["Date"].min()
    newest_at_start = max(df.loc[df["Date"] == start, "App Version"].unique(), key=version_key)
    pv["released"] = [version_key(v) > version_key(newest_at_start) for v in pv.index]
    pv.index.name = "version"
    return pv


def monthly(df: pd.DataFrame) -> pd.DataFrame:
    """Downloads per month (first day of the month) and type."""
    m = df.groupby([pd.Grouper(key="Date", freq="MS"), "Download Type"])["Counts"].sum().unstack(fill_value=0)
    m = m.reindex(columns=TYPES, fill_value=0)
    m.index.name = "month"
    return m


def daily_by_version(df: pd.DataFrame, pv: pd.DataFrame) -> pd.DataFrame:
    """Downloads per day (all types) of each released version: one column per version, every day of the data,
    0 on days without downloads, empty before the version's first day."""
    rel = pv[pv["released"]]
    d = df[df["App Version"].isin(rel.index)].pivot_table(index="Date", columns="App Version", values="Counts",
                                                           aggfunc="sum", fill_value=0)
    d = d.reindex(index=pd.date_range(df["Date"].min(), df["Date"].max()), columns=rel.index, fill_value=0)
    d = d.astype(float)
    for v in d.columns:
        d.loc[d.index < rel.at[v, "first_day"], v] = float("nan")
    d.index.name = "date"
    return d


def since_first_day(daily: pd.DataFrame, days: int) -> pd.DataFrame:
    """Running total of each version's downloads by day since its first day (day 0), for `days` days:
    one column per version, empty after the data's last day."""
    cols = {v: daily[v].dropna().cumsum().reset_index(drop=True).iloc[:days] for v in daily.columns}
    out = pd.DataFrame(cols).reindex(range(days))
    out.index.name = "day"
    return out


def share(v: float) -> str:
    """A share as 24,6 % (no sign)."""
    return f"{v * 100:.1f}".replace(".", ",") + " %"


# ----------------------------------------------------------------------- poster


def panel_header(title: str, keys: list, note: str, top: float, left: float = PL, width: float = PCW) -> list:
    """Panel title and its legend row; the chart goes 0.85 in below top."""
    return [Text(title, left, top, width, 16, bold=True, font=TITLE_FONT),
            Drawn(left, top + 0.42, width, 0.3, legend_row(keys, note, size=11))]


def keys(types: list[str]) -> list:
    return [("square", COLORS[t], t) for t in types]


def version_bars(versions: pd.DataFrame, types: list[str], slots: int, ymax: float):
    """A chart drawer: one stacked bar per version, labelled with the version, `slots` bar places wide."""
    def draw(ax, w, h):
        style_chart(ax)
        x = range(len(versions))
        bottom = pd.Series(0.0, index=versions.index)
        for t in types:
            ax.bar(x, versions[t], 0.64, bottom=bottom, color=COLORS[t], lw=0.6, edgecolor=BG)
            bottom += versions[t]
        ax.set_xticks(list(x))
        ax.set_xticklabels(versions.index, rotation=90)
        ax.set_xlim(-0.6, slots - 0.4)
        ax.spines["bottom"].set_bounds(-0.6, len(versions) - 0.4)
        ax.set_ylim(0, ymax)
    return draw


def month_axis(ax, year: int) -> None:
    """One calendar year, months as labelled ticks."""
    ax.set_xlim(pd.Timestamp(year, 1, 1) - pd.Timedelta(days=1), pd.Timestamp(year, 12, 31) + pd.Timedelta(days=1))
    ax.xaxis.set_major_locator(mdates.MonthLocator())
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%b"))
    ax.tick_params(axis="x", length=4, color=SLATE)


def version_lines(values: pd.DataFrame, first_days: pd.Series, year: int, earlier: list[str], ymax: float,
                  label: pd.Series | None = None):
    """A chart drawer: one line per version over one calendar year: versions released that year in blue, and
    the `earlier` ones in slate. Each line starts at 0 the day before the version's first day.
    `label`: the versions to name at their peak (True/False per version)."""
    start, end = pd.Timestamp(year, 1, 1), pd.Timestamp(year, 12, 31)
    window = values.loc[start - pd.Timedelta(days=1):end]
    this_year = [v for v in window.columns if first_days[v].year == year]

    def line(v: str) -> pd.Series:
        s = window[v].dropna()
        before = first_days[v] - pd.Timedelta(days=1)
        if before >= window.index[0]:
            s = pd.concat([pd.Series([0.0], index=[before]), s])
        return s

    def draw(ax, w, h):
        style_chart(ax)
        for v in earlier:
            ax.plot(line(v), color=SLATE, lw=1)
        for v in this_year:
            ax.plot(line(v), color=BLUE, lw=1.3)
        month_axis(ax, year)
        ax.set_ylim(0, ymax)
        if label is None:
            return
        named = [v for v in this_year if label[v]]
        peaks = sorted((mdates.date2num(window[v].idxmax()), window[v].max(), v) for v in named)
        days_per_inch = (end - start).days / w
        xs = spread([x for x, _, _ in peaks], 0.2 * days_per_inch, mdates.date2num(start) - 3, mdates.date2num(end))
        drawn = window[this_year + earlier]
        dates = mdates.date2num(drawn.index)
        for (x, y, v), lx in zip(peaks, xs):
            # Above every line within 3 days of the label, so it never sits on a neighbouring spike.
            near = drawn[(dates >= min(x, lx) - 3) & (dates <= max(x, lx) + 3)].max().max()
            ax.annotate(v, (x, y), xytext=(lx, max(y, near) + 0.04 * ymax), textcoords="data", rotation=90,
                        ha="center",
                        va="bottom", fontsize=10, color=MUTED,
                        arrowprops=dict(arrowstyle="-", color=SLATE, lw=0.7, shrinkA=0, shrinkB=1)
                        if abs(lx - x) > 0.5 or near > y else None)  # a leader when the label was moved
    return draw


def aligned_cumulative(cum: pd.DataFrame, release_year: pd.Series, colors: dict):
    """A chart drawer: each version's running total by day since its first day, thin and faded, coloured by
    release year; the median per year thick, labelled with its value on the last day."""
    days = len(cum)
    years = sorted(colors)

    def draw(ax, w, h):
        style_chart(ax)
        for v in cum.columns:
            ax.plot(cum.index, cum[v], color=colors[release_year[v]], lw=0.7, alpha=0.35)
        ends = []
        for y in years:
            m = cum[[v for v in cum.columns if release_year[v] == y]].median(axis=1)
            ax.plot(m.index, m, color=colors[y], lw=2.6, path_effects=HALO)
            ax.plot(days - 1, m.iloc[-1], "o", ms=6.5, color=colors[y], mec=BG, mew=1.6, zorder=4)
            ends.append((m.iloc[-1], y))
        ax.set_ylim(0, None)
        lo, hi = ax.get_ylim()
        ends.sort()
        label_x = days - 1 + max(0.9, days * 0.04)
        for (v, y), pos in zip(ends, spread([v for v, _ in ends], 0.07 * (hi - lo), lo, hi * 0.98)):
            ax.annotate(f"{y}  {num(v)}", (days - 1, v), xytext=(label_x, pos), textcoords="data", va="center",
                        fontsize=LABEL_PT - 1, fontweight="bold", color=NAVY,
                        arrowprops=dict(arrowstyle="-", color=SLATE, lw=0.8, shrinkA=0, shrinkB=5))
        step = 1 if days <= 15 else 5 if days <= 60 else 10
        ax.set_xticks(range(0, days, step))
        ax.set_xlim(-0.5, label_x + days * 0.12)
        ax.spines["bottom"].set_bounds(0, days - 1)
        ax.set_xlabel("Days since the version's first day in the data (day 0)", fontsize=TICK_PT, color=MUTED,
                      labelpad=8)
    return draw


def poster_elements(df: pd.DataFrame, pv: pd.DataFrame, months: pd.DataFrame, daily: pd.DataFrame, label: str,
                    cumulative_days: int, table_versions: int, generated: datetime) -> tuple[list, float]:
    """The poster's elements, and the page height in inches."""
    first, last = df["Date"].min(), df["Date"].max()
    period = f"{first:%-d %b %Y} – {last:%-d %b %Y}"
    rel = pv[pv["released"]]
    years = sorted(rel["first_day"].dt.year.unique())
    by_year = {y: rel[rel["first_day"].dt.year == y] for y in years}
    slots = max(len(v) for v in by_year.values())

    # Header: pill, title, what is counted, and the total per type as a row of figures.
    intro = Text(f"Every download of the app from the App Store, by app version and download type: devices that "
                 f"install the app for the first time, download it again or restore it from a backup, and devices "
                 f"that update to the version, automatically or by hand. All devices, not only those that share "
                 f"data with Apple. {len(rel)} versions released from {rel['first_day'].min():%-d %b %Y} to "
                 f"{rel['first_day'].max():%-d %b %Y}.", PL, 1.8, PCW, 13, spacing=1.4)
    els = [Pill(f"App analytics · {label}", PL, 0.6),
           Text(f"{label}: downloads per app version, by download type", PL, 1.1, PCW, 30, bold=True,
                font=TITLE_FONT),
           intro]
    top = intro.top + intro.height + 0.4
    els.append(Text(f"Downloads by download type, {period}", PL, top, PCW, 12, color=MUTED, bold=True))
    top += 0.4
    totals = df.groupby("Download Type")["Counts"].sum().reindex(TYPES, fill_value=0)
    step = PCW / len(TYPES)
    for i, t in enumerate(TYPES):
        x = PL + i * step
        els += [Box(x, top + 0.04, 0.15, 0.15, COLORS[t], radius=0.02),
                Text(t, x + 0.24, top, step, 12, color=MUTED),
                Text(num(totals[t]), x, top + 0.3, step, 28, bold=True, font=TITLE_FONT),
                Text(f"{share(totals[t] / totals.sum())} of downloads", x, top + 0.82, step, 10.5, color=MUTED)]
    top += 1.45

    # 1. Per month, complete months only.
    full = months[months.index + pd.offsets.MonthEnd(0) <= last]
    half = (PCW - 0.5) / 2
    right = PL + half + 0.5

    def month_lines(types):
        def draw(ax, w, h):
            style_chart(ax)
            for t in types:
                ax.plot(full.index, full[t], color=COLORS[t], lw=2.4)
            ax.set_ylim(0, None)
            calendar_axis(ax)
        return draw

    els += [Text("Updates per month", PL, top, half, 16, bold=True, font=TITLE_FONT),
            Text("Other downloads per month", right, top, half, 16, bold=True, font=TITLE_FONT),
            Drawn(PL, top + 0.42, half, 0.3, legend_row(keys(UPDATES), "", size=11)),
            Drawn(right, top + 0.42, half, 0.3, legend_row(keys(OTHERS), "", size=11)),
            Drawn(PL, top + 0.85, half, 3.0, month_lines(UPDATES), pad=(0.85, 0.4, 0.05, 0.1)),
            Drawn(right, top + 0.85, half, 3.0, month_lines(OTHERS), pad=(0.75, 0.4, 0.05, 0.1))]
    top += 0.85 + 3.0 + 0.45

    # 2. Each version day by day, one row per calendar year.
    first_days = rel["first_day"]
    named = rel["total"] >= LABEL_MIN
    cal_years = list(range(first.year, last.year + 1))
    year_share = daily.groupby(daily.index.year).sum() / daily.sum()
    earlier = {y: [v for v in daily.columns if first_days[v].year < y and year_share.at[y, v] >= EARLIER_MIN_SHARE]
               for y in cal_years}
    ymax = daily.max().max() * 1.35  # room for the version names above the peaks
    els += panel_header("Downloads per day, by app version",
                        [("line", BLUE, "Versions released that year"),
                         ("line", SLATE, "Earlier versions still downloaded that year")],
                        f"All download types together \u00b7 named: versions with {num(LABEL_MIN)}+ downloads", top)
    top += 0.85
    for y in cal_years:
        els += [Text(str(y), PL, top, PCW, 11.5, color=MUTED, bold=True),
                Drawn(PL, top + 0.3, PCW, 2.6, version_lines(daily, first_days, y, earlier[y], ymax, named),
                      pad=(0.85, 0.4, 0.05, 0.1))]
        top += 0.3 + 2.6 + 0.15
    top += 0.3

    # 3. Each version's running total by day since its first day, coloured by release year.
    cum = since_first_day(daily, cumulative_days)
    year_colors = ramp_colors(years)
    short = [v for v in cum.columns if cum[v].isna().any()]
    els += panel_header(f"Cumulative downloads by day since the version's first day, first {cumulative_days} days",
                        [("square", year_colors[y], str(y)) for y in years],
                        "Release year \u00b7 thin lines: each version \u00b7 thick lines: median per release year, "
                        f"labelled with its day-{cumulative_days - 1} value", top)
    els.append(Drawn(PL, top + 0.85, PCW, 4.2, aligned_cumulative(cum, first_days.dt.year, year_colors),
                     pad=(0.85, 0.65, 0.05, 0.1)))
    top += 0.85 + 4.2 + 0.1
    note = Text(f"All download types together. Day 0 is the version's first day with any download. "
                + (f"{len(short)} version{'s' if len(short) != 1 else ''} ({', '.join(short)}) "
                   f"{'have' if len(short) != 1 else 'has'} fewer than {cumulative_days} days of data: "
                   f"{'their lines stop' if len(short) != 1 else 'its line stops'} at {last:%-d %b %Y}, and the "
                   f"median of a day counts the versions with data that day." if short else ""),
                PL, top, PCW, 9.5, color=MUTED, spacing=1.4)
    els.append(note)
    top += note.height + 0.45

    # 4. and 5. Per version, one row of bars per release year, the same scale in every row of a panel.
    for title, types, height in [("Updates per app version", UPDATES, 2.9),
                                 ("Other downloads per app version", OTHERS, 2.5)]:
        ymax = rel[types].sum(axis=1).max() * 1.05
        els += panel_header(title, keys(types), "One bar per version, by release year (its first day of downloads)",
                            top)
        top += 0.85
        for y in years:
            n = len(by_year[y])
            els += [Text(f"Released in {y} · {n} version{'s' if n != 1 else ''}", PL, top, PCW, 11.5,
                         color=MUTED, bold=True),
                    Drawn(PL, top + 0.3, PCW, height, version_bars(by_year[y], types, slots, ymax),
                          pad=(0.85, 0.75, 0.05, 0.1))]
            top += 0.3 + height + 0.15
        top += 0.3

    # 6. The latest versions as a table.
    els.append(Text(f"The latest {table_versions} versions: downloads by download type", PL, top, PCW, 16,
                    bold=True, font=TITLE_FONT))
    top += 0.55
    recent = rel.sort_values("first_day").tail(table_versions)
    cols = [("Version", 1.15, "left"), ("First day", 1.55, "left")]
    num_w = (PCW - 1.15 - 1.55) / (len(TYPES) + 1)
    cols += [(t, num_w, "right") for t in TYPES] + [("Total", num_w, "right")]
    header_lines = {"Auto-update": "Auto-\nupdate", "Manual update": "Manual\nupdate",
                    "First-time download": "First-time\ndownload"}
    line_h = 11 * 1.25 / 72
    x = PL
    for name, w, align in cols:
        text = header_lines.get(name, name)
        n_lines = text.count("\n") + 1
        els.append(Text(text, x, top + (2 - n_lines) * line_h, w, 11, color=MUTED, bold=True, align=align))
        if name in COLORS:  # colour key just left of the header's first line
            first_w = text_width(text.split("\n")[0], 11, bold=True)
            els.append(Box(x + w - first_w - 0.2, top + (2 - n_lines) * line_h + 0.04, 0.12, 0.12, COLORS[name],
                           radius=0.02))
        x += w
    top += 2 * line_h + 0.12
    row_h = 0.3
    for version, r in recent.iterrows():
        els.append(Box(PL, top, PCW, 0.01, GRID, radius=0))
        cells = [version, f"{r['first_day']:%-d %b %Y}"] + [num(r[t]) for t in TYPES] + [num(r["total"])]
        x = PL
        for (name, w, align), cell in zip(cols, cells):
            els.append(Text(cell, x, top + 0.07, w, 11, bold=name in ("Version", "Total"), align=align))
            x += w
        top += row_h
    els.append(Box(PL, top, PCW, 0.01, GRID, radius=0))
    top += 0.15
    note = Text(f"Downloads of a version are counted until {last:%-d %b %Y}: the latest versions are still being "
                f"downloaded. First-time downloads, redownloads and restores go to the version that was the latest "
                f"at the time, so a version that stayed the latest for longer collects more of them.",
                PL, top, PCW, 9.5, color=MUTED, spacing=1.4)
    els.append(note)
    top += note.height + 0.4

    # Footer: source, what was left out, generated date.
    old = pv[~pv["released"]]
    source = Text(f"Source: {SOURCE}, {period}.\n"
                  f"Left out of the per-version charts: the {len(old)} versions already out on {first:%-d %b %Y} "
                  f"({old.index[-1]} and older, {num(old['total'].sum())} downloads), whose counts would start "
                  f"part-way through their life; they are in per_version.csv. Monthly charts: complete months only.",
                  PL, top + 0.2, PCW - 2.2, 9.5, spacing=1.5)
    els += [Box(PL, top, PCW, 0.012, GRID, radius=0), source,
            Text(f"Generated {generated:%-d %b %Y %H:%M}", PW - PL - 2.2, top + 0.2, 2.2, 9.5, color=MUTED,
                 align="right")]
    return els, top + 0.2 + source.height + 0.5


def plot(els: list, height: float, path: Path) -> None:
    with plt.rc_context(RC):
        fig = plt.figure(figsize=(PW, height))
        render_page(fig, els)
        # Same figure twice: PNG for quick viewing, PDF (vector) for print and editing.
        fig.savefig(path.with_suffix(".png"), dpi=160, facecolor=BG)
        fig.savefig(path.with_suffix(".pdf"), facecolor=BG)
        plt.close(fig)


# ------------------------------------------------------------------------- main


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--device", default="all", choices=["all", "iPhone", "iPad"],
                    help="device type to count (default all: iPhone, iPad and the few others together)")
    ap.add_argument("--cumulative-days", type=int, default=30,
                    help="days since a version's first day on the cumulative chart (default 30)")
    ap.add_argument("--table-versions", type=int, default=20,
                    help="how many of the latest versions the table lists (default 20)")
    ap.add_argument("--out", type=Path, default=output_dir("installations"),
                    help="parent of the per-run directories (default output/installations/)")
    args = ap.parse_args()
    if args.table_versions < 1:
        ap.error("--table-versions must be at least 1")
    if args.cumulative_days < 5:
        ap.error("--cumulative-days must be at least 5")

    df = load_downloads(args.device)
    pv = per_version(df)
    months = monthly(df)
    daily = daily_by_version(df, pv)
    label = "App Store" if args.device == "all" else args.device

    started = datetime.now()
    run_dir = make_run_dir(args.out, started, args.device.lower())
    pv.reset_index().to_csv(run_dir / "per_version.csv", index=False, date_format="%Y-%m-%d")
    months.reset_index().to_csv(run_dir / "monthly.csv", index=False, date_format="%Y-%m-%d")
    long = pd.DataFrame({"downloads": daily.stack(), "cumulative": daily.cumsum().stack()}).dropna().astype(int)
    long = long.reset_index().rename(columns={"App Version": "version"})
    long.insert(2, "day", (long["date"] - long["version"].map(pv["first_day"])).dt.days)
    long.to_csv(run_dir / "daily_by_version.csv", index=False, date_format="%Y-%m-%d")
    els, height = poster_elements(df, pv, months, daily, label, args.cumulative_days, args.table_versions, started)
    plot(els, height, run_dir / "installations")  # .png and .pdf

    rel = pv[pv["released"]]
    totals = df.groupby("Download Type")["Counts"].sum().reindex(TYPES, fill_value=0)
    run_info = {
        "run_at": started.isoformat(timespec="seconds"),
        "source": SOURCE,
        "options": {"device": args.device, "cumulative_days": args.cumulative_days,
                    "table_versions": args.table_versions},
        "data": {"first_day": f"{df['Date'].min():%Y-%m-%d}", "last_day": f"{df['Date'].max():%Y-%m-%d}"},
        "versions": {"released": len(rel), "left_out": int((~pv["released"]).sum()),
                     "first": rel.index[0], "last": rel.index[-1]},
        "downloads_by_type": {t: int(v) for t, v in totals.items()},
    }
    (run_dir / "run.json").write_text(json.dumps(run_info, indent=2) + "\n")
    print(f"{label}: {len(rel)} versions released {rel['first_day'].min():%Y-%m-%d} to "
          f"{rel['first_day'].max():%Y-%m-%d}, {num(totals.sum())} downloads")
    print(f"Outputs written to {run_dir}")


if __name__ == "__main__":
    main()
