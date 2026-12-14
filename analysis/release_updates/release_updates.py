"""Updates per app release, as a proxy for the install base.

The update metrics are not opt-in: every device that has the app installed and
auto-updates enabled downloads each new version, whether or not the app is
used. Following how many devices update after each release, over time,
therefore tracks the size of the reachable install base.

Two platforms are supported (--platform):
  iphone   App Store "Updates", from the App Store Connect exports in data/exports/app-store/
  android  Google Play "Device updates", from data/exports/google-play/android_device_updates.csv

What this script does:
  1. Loads the platform's daily updates.
  2. Detects release days from jumps in daily updates (same method on both
     platforms, with a lower minimum jump on Android, which has fewer users).
  3. Keeps releases "isolated" from their neighbours: no other release in the
     BEFORE days before (default 5) nor in the AFTER days after (default 10),
     and drops windows that still contain a second jump.
  4. Writes the per-release AFTER-day series as CSV, plus a poster in the Data Team
     style (style.py) as PNG and PDF, in a new directory per run: OUT/<YYYYmmdd-HHMMSS>_<PLATFORM>_b<BEFORE>_a<AFTER>/, with a
     run.json recording the options and the results summary.

Usage:
  python analysis/release_updates/release_updates.py [--platform iphone|android] [--before 5] [--after 10] [--out output/release_updates]
"""

from __future__ import annotations

import argparse
import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.patheffects as pe
import matplotlib.pyplot as plt
import pandas as pd

from analytics.outputs import make_run_dir, output_dir
from analytics.paths import EXPORTS
from analytics.style import (
    BG, BLUE, GRID, LABEL_PT, MUTED, NAVY, RC, SLATE, TICK_PT, TITLE_FONT, Box, Drawn, Pill, Text,
    calendar_axis, end_label, legend_row, num, ramp_colors, render_page, spread, style_chart,
)

APP_STORE = EXPORTS / "app-store"  # App Store Connect dashboard exports
GOOGLE_PLAY = EXPORTS / "google-play"  # Google Play Console exports

# Release detection parameters shared by both platforms (see detect_releases).
JUMP_RATIO = 2.0  # day's updates >= 2x the minimum of the previous 3 days...
MERGE_DAYS = 3  # jumps within 3 days of a release's first jump are one release
RAMP_RATIO = 1.25  # walk day 0 back while the previous day still rose by 25%+
RAMP_LOOKBACK = 4  # ...by at most this many days
SECOND_JUMP_RATIO = 1.5  # a later day >= 1.5x the day before it, inside a window...

# Android only: Play Console rollout events listed for each release, from this
# many days before day 0 to the end of its window.
ROLLOUT_NOTES_LOOKBACK = 7


@dataclass(frozen=True)
class Platform:
    key: str
    label: str
    source: str
    jump_min: int  # minimum increase for a jump (on top of JUMP_RATIO)
    active_label: str  # the daily active-devices metric drawn with the release totals
    active_source: str
    second_jump_min: int  # minimum increase for a second jump inside a window
    anomalies: dict[str, str] = field(default_factory=dict)  # annotated on the figure, not excluded
    # Assumed share of devices that opted in to share usage data. When set, the active-devices
    # metric only counts opted-in devices, and the figure also draws it divided by this rate.
    optin_rate: float | None = None


PLATFORMS = {
    "iphone": Platform(
        key="iphone",
        label="iPhone",
        source='App Store Connect "Updates" (data/exports/app-store/l’essentiel-updates-*.csv)',
        active_label="Active devices, last 30 days (opt-in users only)",
        active_source='App Store Connect "Active Last 30 Days" (data/exports/app-store/l’essentiel-active_last_30_days-*.csv)',
        jump_min=2500,
        second_jump_min=3000,
        anomalies={
            "2022-08-24": "after May 2022 data outage",
            "2023-04-23": "likely 2 releases in window",
        },
        optin_rate=0.40,
    ),
    "android": Platform(
        key="android",
        label="Android",
        source='Google Play Console "Device updates" (data/exports/google-play/android_device_updates.csv)',
        active_label="Active devices (Play Console install base)",
        active_source='Google Play Console "Install base" (data/exports/google-play/android_install_base.csv)',
        jump_min=1500,
        second_jump_min=1500,
    ),
}


# --------------------------------------------------------------------------- data


def load_metrics(data_dir: Path = APP_STORE) -> pd.DataFrame:
    """App Store Connect exports: one column per metric, indexed by day."""
    frames = []
    for f in sorted(data_dir.glob("*.csv")):
        m = re.search(r"essentiel-(.+)-\d{8}-\d{8}\.csv$", f.name)
        if not m:
            continue
        x = pd.read_csv(f, skiprows=4)
        x.columns = ["date", m.group(1)]
        x["date"] = pd.to_datetime(x["date"], format="%m/%d/%y")
        frames.append(x.set_index("date"))
    # The exports are all zero before Dec 2021: App Store data only starts there.
    return pd.concat(frames, axis=1)["2021-12-01":]


ROLLOUT_EVENT = re.compile(
    r"(Started|Increased|Halted) rollout of (?:\d+ \()?(?P<version>\d+(?:\.\d+)*)\)?(?: (?:at|to) (?P<pct>\d+)%)?"
)


def load_android(path: Path = GOOGLE_PLAY / "android_device_updates.csv") -> tuple[pd.Series, pd.DataFrame]:
    """Google Play Console export: daily device updates, and the rollout events from its Notes column."""
    x = pd.read_csv(path, thousands=",")
    x.columns = ["date", "updates", "notes"]
    x["date"] = pd.to_datetime(x["date"], format="%b %d, %Y")
    u = x.set_index("date")["updates"].astype(float).sort_index()
    missing = pd.date_range(u.index[0], u.index[-1]).difference(u.index)
    if len(missing):
        raise ValueError(f"{path.name}: {len(missing)} missing days, first {missing[0]:%Y-%m-%d}")

    events = []
    for d, notes in x.dropna(subset=["notes"])[["date", "notes"]].itertuples(index=False):
        for m in ROLLOUT_EVENT.finditer(notes):
            events.append({
                "date": d,
                "action": m.group(1).lower(),
                "version": m.group("version"),
                "pct": int(m.group("pct")) if m.group("pct") else None,
            })
    return u, pd.DataFrame(events, columns=["date", "action", "version", "pct"])


def load_active(platform: Platform) -> pd.Series:
    """Daily active devices: iPhone "Active Last 30 Days" (opt-in only), Android Play Console "Install base"."""
    if platform.key == "android":
        x = pd.read_csv(GOOGLE_PLAY / "android_install_base.csv", thousands=",")
        x.columns = ["date", "active", "notes"]
        x["date"] = pd.to_datetime(x["date"], format="%b %d, %Y")
        return x.set_index("date")["active"].astype(float).sort_index()
    return load_metrics()["active_last_30_days"].astype(float)


def load_updates(platform: Platform) -> tuple[pd.Series, pd.DataFrame | None]:
    """Daily updates for the platform, and its rollout events if it has any."""
    if platform.key == "android":
        return load_android()
    return load_metrics()["updates"], None


# ------------------------------------------------------------------- releases


def detect_releases(u: pd.Series, jump_min: int) -> list[pd.Timestamp]:
    """Release days, from jumps in daily updates.

    A jump is a day with at least JUMP_RATIO times, and jump_min more than,
    the minimum of the previous 3 days. Releases often ramp up over 3-4 days
    (iPhone since 2025, e.g. 4k, 6k, 15k, 30k; Android staged rollouts), which
    would read as several jumps: jumps within MERGE_DAYS of a release's first
    jump are merged, and day 0 is moved back to the start of the ramp.
    """
    one = pd.Timedelta(days=1)
    base = u.shift(1).rolling(3).min()
    jumps = u[(u >= JUMP_RATIO * base) & ((u - base) >= jump_min)].index

    groups: list[list[pd.Timestamp]] = []
    for d in jumps:
        if groups and (d - groups[-1][0]).days <= MERGE_DAYS:
            groups[-1].append(d)
        else:
            groups.append([d])

    starts = []
    for g in groups:
        d = g[0]
        while (
            (g[0] - d).days < RAMP_LOOKBACK
            and d - 2 * one in u.index
            and u[d - one] > 0
            and u[d - one] >= RAMP_RATIO * u[d - 2 * one]
        ):
            d -= one
        starts.append(d)
    return starts


def has_second_jump(u: pd.Series, d: pd.Timestamp, window: int, min_increase: int) -> bool:
    """True if the window starting at d contains a later jump (day 4 onwards)."""
    day = pd.Timedelta(days=1)
    for i in range(4, window):
        cur, prev = u.get(d + i * day), u.get(d + (i - 1) * day)
        if cur is None or prev is None:
            break
        if cur >= SECOND_JUMP_RATIO * prev and cur - prev >= min_increase:
            return True
    return False


def rollout_notes(events: pd.DataFrame, d: pd.Timestamp, window: int) -> str:
    """Play Console rollout events from ROLLOUT_NOTES_LOOKBACK days before d to the end of its window."""
    start = d - pd.Timedelta(days=ROLLOUT_NOTES_LOOKBACK)
    end = d + pd.Timedelta(days=window - 1)
    e = events[(events["date"] >= start) & (events["date"] <= end)]
    return "; ".join(
        f"{row.date:%Y-%m-%d} {row.action} {row.version}" + (f" {int(row.pct)}%" if pd.notna(row.pct) else "")
        for row in e.itertuples()
    )


def release_table(
    u: pd.Series, window: int, before: int, platform: Platform, events: pd.DataFrame | None = None
) -> pd.DataFrame:
    """All detected releases, followed for `window` days.

    A release is selected when no other release falls within `before` days
    before it nor `window` days after it, its window is complete, and the
    window holds no second jump.
    """
    starts = detect_releases(u, platform.jump_min)
    day = pd.Timedelta(days=1)
    r = pd.DataFrame({"release": starts})
    r["gap_prev"] = (r["release"] - r["release"].shift(1)).dt.days
    r["gap_next"] = (r["release"].shift(-1) - r["release"]).dt.days
    r["peak_day"] = [(u[d : d + 6 * day].idxmax() - d).days for d in starts]
    r["complete"] = [d + (window - 1) * day <= u.index[-1] for d in starts]
    # The first release has no known predecessor: use the time since data start.
    since_start = (r["release"] - u.index[0]).dt.days
    r["isolated_before"] = r["gap_prev"].fillna(since_start) >= before
    r["isolated_after"] = r["gap_next"].fillna(0) >= window
    r["jump_in_window"] = [has_second_jump(u, d, window, platform.second_jump_min) for d in starts]
    r["selected"] = r["isolated_before"] & r["isolated_after"] & r["complete"] & ~r["jump_in_window"]
    for i in range(window):
        r[f"d{i}"] = pd.array([u.get(d + i * day) for d in starts], dtype="Int64")
    r[["gap_prev", "gap_next"]] = r[["gap_prev", "gap_next"]].astype("Int64")
    days = [f"d{i}" for i in range(window)]
    half = window // 2
    r["first_half"] = r[days[:half]].sum(axis=1)
    r["second_half"] = r[days[half:]].sum(axis=1)
    r["total"] = r[days].sum(axis=1)
    r["note"] = [platform.anomalies.get(f"{d:%Y-%m-%d}", "") for d in starts]
    if events is not None:
        r["rollout_notes"] = [rollout_notes(events, d, window) for d in starts]
    return r


# ----------------------------------------------------------------------- poster

# One tall page in the Data Team style (style.py), as wide as a slide so type sizes read the same.
PW, PL = 13.333, 0.8
PCW = PW - 2 * PL
HALO = [pe.Stroke(linewidth=5.5, foreground=BG), pe.Normal()]  # page-coloured halo around median lines


def panel_header(title: str, keys: list, note: str, top: float, left: float = PL, width: float = PCW) -> list:
    """Panel title and its legend row; the chart goes 0.85 in below top."""
    return [Text(title, left, top, width, 16, bold=True, font=TITLE_FONT),
            Drawn(left, top + 0.42, width, 0.3, legend_row(keys, note, size=11))]


def poster_elements(u: pd.Series, active: pd.Series, sel: pd.DataFrame, detected: int, window: int, before: int,
                    platform: Platform, generated: datetime) -> tuple[list, float]:
    """The poster's elements, and the page height in inches."""
    day = pd.Timedelta(days=1)
    days = [f"d{i}" for i in range(window)]
    years = sorted(sel["release"].dt.year.unique())
    colors = ramp_colors(years)
    by_year = {y: sel[sel["release"].dt.year == y] for y in years}
    day_ticks = range(0, window, 1 if window <= 14 else 2)
    year_keys = [("square", colors[y], str(y)) for y in years]

    # Header: pill, title, what was kept, and the median per year as a row of figures.
    intro = Text(f"Devices updating in the first {window} days after a release, a proxy for the installed base. "
                 f"{len(sel)} of {detected} detected releases kept: no other release {before} days before or "
                 f"{window} days after, and no second jump inside the window.", PL, 1.8, PCW, 13, spacing=1.4)
    els = [Pill(f"App analytics \u00b7 {platform.label}", PL, 0.6),
           Text(f"{platform.label} \u00b7 Updates per release", PL, 1.1, PCW, 30, bold=True, font=TITLE_FONT),
           intro]
    top = intro.top + intro.height + 0.4
    els.append(Text(f"Median {window}-day total per release", PL, top, PCW, 12, color=MUTED, bold=True))
    top += 0.4
    g = sel.groupby(sel["release"].dt.year)["total"]
    med, count = g.median(), g.size()
    step = min(2.35, PCW / max(len(med), 1))
    for i, (y, v) in enumerate(med.items()):
        x = PL + i * step
        els += [Box(x, top + 0.04, 0.15, 0.15, colors[y], radius=0.02),
                Text(str(y), x + 0.24, top, step, 12, color=MUTED),
                Text(num(v), x, top + 0.3, step, 28, bold=True, font=TITLE_FONT),
                Text(f"{count[y]} release{'s' if count[y] != 1 else ''}", x, top + 0.82, step, 10.5, color=MUTED)]
    top += 1.45

    # 1. Calendar view: every day in slate, the windows kept in blue.
    def calendar(ax, w, h):
        style_chart(ax)
        ax.plot(u.index, u.values, color=SLATE, lw=0.7)
        for d in sel["release"]:
            s = u[d : d + (window - 1) * day]
            ax.plot(s.index, s.values, color=BLUE, lw=1.2)
        ax.set_ylim(0, None)
        calendar_axis(ax)

    els += panel_header("Daily updates", [("line", SLATE, "Every day"),
                                          ("line", BLUE, f"The {window}-day window of each kept release")], "", top)
    els.append(Drawn(PL, top + 0.85, PCW, 3.2, calendar, pad=(0.85, 0.4, 0.05, 0.1)))
    top += 0.85 + 3.2 + 0.45

    # 2. and 3. Aligned on release day: daily, then cumulative with the medians labelled.
    half = (PCW - 0.5) / 2
    right = PL + half + 0.5

    def daily(ax, w, h):
        style_chart(ax)
        for _, row in sel.iterrows():
            ax.plot(range(window), row[days].astype(float).values, color=colors[row["release"].year],
                    lw=0.7, alpha=0.35)
        for y in years:
            ax.plot(range(window), by_year[y][days].astype(float).median().values, color=colors[y], lw=2.6,
                    path_effects=HALO)
        ax.set_xticks(day_ticks)
        ax.set_xlim(-0.3, window - 0.7)
        ax.set_ylim(0, None)
        ax.set_xlabel("Days since release (day 0 = start of rollout)", fontsize=TICK_PT, color=MUTED, labelpad=8)

    def cumulative(ax, w, h):
        style_chart(ax)
        cum = sel[days].astype(float).cumsum(axis=1)
        for i, row in sel.iterrows():
            ax.plot(range(window), cum.loc[i].values, color=colors[row["release"].year], lw=0.7, alpha=0.35)
        ends = []
        for y in years:
            m = cum.loc[by_year[y].index].median().values
            ax.plot(range(window), m, color=colors[y], lw=2.6, path_effects=HALO)
            ax.plot(window - 1, m[-1], "o", ms=6.5, color=colors[y], mec=BG, mew=1.6, zorder=4)
            ends.append((m[-1], y))
        ax.set_ylim(0, None)
        lo, hi = ax.get_ylim()
        ends.sort()
        label_x = window - 1 + max(0.9, window * 0.08)
        for (v, y), pos in zip(ends, spread([v for v, _ in ends], 0.065 * (hi - lo), lo, hi * 0.98)):
            ax.annotate(f"{y}  {num(v)}", (window - 1, v), xytext=(label_x, pos), textcoords="data",
                        va="center", fontsize=LABEL_PT - 1, fontweight="bold", color=NAVY,
                        arrowprops=dict(arrowstyle="-", color=SLATE, lw=0.8, shrinkA=0, shrinkB=5))
        ax.set_xticks(day_ticks)
        ax.set_xlim(-0.3, label_x + window * 0.27)
        ax.spines["bottom"].set_bounds(0, window - 1)
        ax.set_xlabel("Days since release", fontsize=TICK_PT, color=MUTED, labelpad=8)

    # One legend row for both panels: the year colours are shared.
    els += [Text("Daily updates by day since release", PL, top, half, 16, bold=True, font=TITLE_FONT),
            Text("Cumulative updates by day since release", right, top, half, 16, bold=True, font=TITLE_FONT),
            Drawn(PL, top + 0.42, PCW, 0.3, legend_row(
                year_keys, f"Thin lines: each release \u00b7 thick lines: median per year, "
                           f"labelled with its {window}-day total", size=11))]
    els += [Drawn(PL, top + 0.85, half, 3.7, daily, pad=(0.85, 0.65, 0.05, 0.1)),
            Drawn(right, top + 0.85, half, 3.7, cumulative, pad=(0.85, 0.65, 0.05, 0.1))]
    top += 0.85 + 3.7 + 0.45

    # 4. Total per release over time, coloured by year, and the active devices (same unit, one axis).
    act = active[u.index[0] : u.index[-1]]
    est = act / platform.optin_rate if platform.optin_rate else None

    def totals(ax, w, h):
        style_chart(ax)
        ax.plot(act.index, act.values, color=NAVY, lw=2.2, zorder=2)
        end_label(ax, act.index[-1], act.iloc[-1], NAVY, num(act.iloc[-1]))
        if est is not None:
            ax.plot(est.index, est.values, color=NAVY, lw=2.2, ls=(0, (3, 1.6)), zorder=2)
            end_label(ax, est.index[-1], est.iloc[-1], NAVY, num(est.iloc[-1]))
        ax.plot(sel["release"], sel["total"], color=SLATE, lw=1, zorder=1)
        ax.scatter(sel["release"], sel["total"], c=[colors[d.year] for d in sel["release"]], s=46,
                   edgecolors=BG, linewidths=1.3, zorder=3)
        for _, row in sel[sel["note"] != ""].iterrows():
            ax.annotate(row["note"], (row["release"], row["total"]), xytext=(14, 4), textcoords="offset points",
                        fontsize=10, color=MUTED, va="center",
                        arrowprops=dict(arrowstyle="-", color=SLATE, lw=0.8, shrinkA=2, shrinkB=5))
        ax.set_ylim(0, None)
        ax.set_xlim(u.index[0] - 30 * day, u.index[-1] + 30 * day)
        calendar_axis(ax)

    keys = [("dot", BLUE, f"Devices updating in the first {window} days, per kept release (coloured by year)")]
    if est is not None:
        keys += [("line", NAVY, "Active devices, 30 days, opt-in users"),
                 ("dashed", NAVY, f"Estimate, all users ({platform.optin_rate * 100:.0f}\u00a0% opt-in)")]
    else:
        keys.append(("line", NAVY, platform.active_label))
    els += panel_header(f"{window}-day update total per release, and active devices", keys, "", top)
    els.append(Drawn(PL, top + 0.85, PCW, 3.4, totals, pad=(0.85, 0.4, 0.8, 0.1)))
    top += 0.85 + 3.4 + 0.4

    # Footer: sources and method, generated date.
    source = Text(f"Updates: {platform.source}, {u.index[0]:%-d %b %Y} \u2013 {u.index[-1]:%-d %b %Y}.\n"
                  f"Active devices: {platform.active_source}"
                  + (f"; the estimate divides it by an assumed {platform.optin_rate * 100:.0f}\u00a0% opt-in rate."
                     if platform.optin_rate else ".") + "\n"
                  f"A release is a day with updates at least {JUMP_RATIO:g}x the low of the previous 3 days and "
                  f"{num(platform.jump_min)} higher; day 0 is the start of the rollout.",
                  PL, top + 0.2, PCW - 2.2, 9.5, spacing=1.5)
    els += [Box(PL, top, PCW, 0.012, GRID, radius=0), source,
            Text(f"Generated {generated:%-d %b %Y %H:%M}", PW - PL - 2.2, top + 0.2, 2.2, 9.5, color=MUTED,
                 align="right")]
    return els, top + 0.2 + source.height + 0.5


def plot(u: pd.Series, active: pd.Series, sel: pd.DataFrame, detected: int, window: int, before: int,
         platform: Platform, generated: datetime, path: Path) -> None:
    els, height = poster_elements(u, active, sel, detected, window, before, platform, generated)
    with plt.rc_context(RC):
        fig = plt.figure(figsize=(PW, height))
        render_page(fig, els)
        # Same figure twice: PNG for quick viewing, PDF (vector) for print and editing.
        fig.savefig(path.with_suffix(".png"), dpi=160, facecolor=BG)
        fig.savefig(path.with_suffix(".pdf"), facecolor=BG)
        plt.close(fig)


# ----------------------------------------------------------------------- main


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--platform", choices=sorted(PLATFORMS), default="iphone",
                    help="which app's data to analyse (default iphone)")
    ap.add_argument("--before", type=int, default=5,
                    help="days before a release with no other release (default 5)")
    ap.add_argument("--after", type=int, default=10,
                    help="days after a release with no other release; also the days followed (default 10)")
    ap.add_argument("--out", type=Path, default=output_dir("release_updates"),
                    help="parent of the per-run directories (default output/release_updates/)")
    args = ap.parse_args()
    platform = PLATFORMS[args.platform]
    window, before = args.after, args.before
    if window < 5:
        ap.error("--after must be at least 5")
    if before < 0:
        ap.error("--before must be 0 or more")

    u, events = load_updates(platform)
    started = datetime.now()
    run_dir = make_run_dir(args.out, started, f"{platform.key}_b{before}_a{window}")

    r = release_table(u, window, before, platform, events)
    sel = r[r["selected"]].reset_index(drop=True)

    days = [f"d{i}" for i in range(window)]
    r.drop(columns=days).to_csv(run_dir / "releases_all.csv", index=False, date_format="%Y-%m-%d")
    sel.to_csv(run_dir / "releases_selected.csv", index=False, date_format="%Y-%m-%d")
    long = sel.melt(id_vars="release", value_vars=days, var_name="day", value_name="updates")
    long["day"] = long["day"].str[1:].astype(int)
    long["date"] = long["release"] + pd.to_timedelta(long["day"], unit="D")
    long.sort_values(["release", "day"]).to_csv(
        run_dir / "release_windows_long.csv", index=False, date_format="%Y-%m-%d"
    )
    active = load_active(platform)
    plot(u, active, sel, len(r), window, before, platform, started, run_dir / "release_updates")  # .png and .pdf

    print(
        f"{platform.label}: {len(r)} releases detected, {len(sel)} selected "
        f"(no release {before}d before nor {window}d after, clean window)"
    )
    summary = sel.groupby(sel["release"].dt.year).agg(
        releases=("total", "size"),
        median_total=("total", "median"),
        median_first_half=("first_half", "median"),
        median_second_half=("second_half", "median"),
    )
    summary = summary.round(0).astype(int)
    print(summary.to_string())

    run_info = {
        "run_at": started.isoformat(timespec="seconds"),
        "platform": platform.key,
        "source": platform.source,
        "active_source": platform.active_source,
        "active_last": {"day": f"{active.index[-1]:%Y-%m-%d}", "devices": int(active.iloc[-1])},
        "optin_rate_assumed": platform.optin_rate,
        "options": {"before": before, "after": window},
        "detection": {
            "jump_ratio": JUMP_RATIO, "jump_min": platform.jump_min, "merge_days": MERGE_DAYS,
            "ramp_ratio": RAMP_RATIO, "ramp_lookback": RAMP_LOOKBACK,
            "second_jump_ratio": SECOND_JUMP_RATIO, "second_jump_min": platform.second_jump_min,
        },
        "data": {"first_day": f"{u.index[0]:%Y-%m-%d}", "last_day": f"{u.index[-1]:%Y-%m-%d}"},
        "releases_detected": len(r),
        "releases_selected": len(sel),
        "by_year": {str(y): {k: int(v) for k, v in row.items()} for y, row in summary.iterrows()},
    }
    (run_dir / "run.json").write_text(json.dumps(run_info, indent=2) + "\n")
    print(f"Outputs written to {run_dir}")


if __name__ == "__main__":
    main()
