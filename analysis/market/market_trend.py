"""Each website and each app against the rest of the market: how much of its trend is its own.

Nodes of type "domain" (websites) are compared with the other domains, nodes of type
"application" (mobile apps) with the other applications. A node's market, the rest of
the market, is the total of the other nodes of its type, never including the node itself. Its change splits into the market's change
and its own part, the change relative to the market (its share of the market):

    1 + node change = (1 + market change) x (1 + own part)

Options:
  --metric  audience: unique_browsers for websites, unique_apps for apps; visits (default: both)
  --basis   avg_daily: Gemius' average daily value in each month; month: the monthly value,
            e.g. the month's unique browsers (default: both)
  --start   first month analysed (default 2024-04). In March 2024 Gemius moved much of the
            L'essentiel and RTL audience from their websites to their apps (websites -40 %,
            apps x2 to x7 in one month), and the apps were not all measured before.

What this script does:
  1. Reads the Gemius monthly table, the daily table and the media tree from data/gemius/.
  2. Leaves out node-months with a gap: any day with a 0 or no row in the daily table (Gemius
     counts such days as 0 in its daily average), plus the months given with --exclude. A
     node-month left out is gone from the node's own series and from the rest of the market.
  3. Per type, month by month: the whole market, chain-linked the same way, for its own chart
     (without the nodes of --overview-exclude, default Eldoradio and Eldoradio App, whose
     extreme swings flatten the other lines; they stay in every other chart and figure).
     Per node, month by month: the node's index and its market's index (--index-base month = 100,
     default 2025-01, or the node's first month with data after it;
     the market is chain-linked from month to month over the other nodes with data in both
     months), and the change from the same month a year earlier: node, market, own part.
  4. Per node, two summary windows against a year earlier: the year to date and the last
     --recent months (default 3), over the months the node has data for in both years.
  5. Writes CSVs, and a poster per metric and basis (PNG and PDF) in the Data Team style, in
     a new directory under output/market/, with a run.json recording the options.

Usage:
  .venv/bin/python analysis/market/market_trend.py [--metric audience visits] [--basis avg_daily month]
      [--types domain application] [--start 2024-04] [--index-base 2025-01] [--recent 3] [--exclude "Eldoradio App:2025-01:2025-03"] [--out output/market]
"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.patheffects as pe
import matplotlib.pyplot as plt
import matplotlib.transforms as mtransforms
import numpy as np
import pandas as pd
from matplotlib.ticker import FixedLocator, FuncFormatter, MaxNLocator, NullFormatter, NullLocator

from analytics.outputs import make_run_dir, output_dir
from analytics.sources import gemius
from analytics.style import (
    BG, BLUE, GRID, LABEL_PT, MUTED, NAVY, RC, SLATE, TICK_PT, TITLE_FONT, Box, Drawn, Pill, Text,
    calendar_axis, category_styles, legend_row, num, pct, render_page, spread, style_chart,
)

@dataclass(frozen=True)
class NodeType:
    key: str  # Gemius node type
    plural: str  # "Websites"
    one: str  # "website"
    many: str  # "websites"
    audience: str  # the audience metric Gemius fills for this type


TYPES = {
    "domain": NodeType("domain", "Websites", "website", "websites", "unique_browsers"),
    "application": NodeType("application", "Apps", "app", "apps", "unique_apps"),
}
METRICS = ["audience", "visits"]
BASES = ["avg_daily", "month"]
BASIS_LABEL = {"avg_daily": "daily average per month", "month": "monthly value"}


def column(t: NodeType, metric: str, basis: str) -> str:
    """The month.csv column, e.g. unique_browsers_avg_daily."""
    base = t.audience if metric == "audience" else "visits"
    return f"{base}_avg_daily" if basis == "avg_daily" else base


def metric_label(t: NodeType, metric: str) -> str:
    return {"unique_browsers": "Unique browsers", "unique_apps": "Unique apps"}[t.audience] \
        if metric == "audience" else "Visits"


def display(name: str) -> str:
    return name.replace("_", " ")


# --------------------------------------------------------------------------- data


def load_nodes() -> pd.DataFrame:
    """Websites and apps of the media tree (as of the last sync): node_id, type."""
    trees = gemius.trees()
    n = pd.DataFrame(trees["mediaTree"]["nodes"])
    n = n[n["nodeTypeId"].isin(TYPES)]
    return n.rename(columns={"id": "node_id", "nodeTypeId": "type"})[["node_id", "type"]]


def load_tables(nodes: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """month.csv and day.csv, for the websites and apps only, with their type and a month column."""
    month = gemius.load_table("month").merge(nodes, on="node_id")
    day = gemius.load_table("day").merge(nodes, on="node_id")
    month["month"] = pd.to_datetime(month["period"])
    day["month"] = pd.to_datetime(day["period"]).dt.to_period("M").dt.to_timestamp()
    return month, day


def gaps(month: pd.DataFrame, day: pd.DataFrame, manual: list[tuple[str, pd.Timestamp, pd.Timestamp]]
         ) -> pd.DataFrame:
    """Node-months left out: node_id, node_name, month, reason."""
    day = day.copy()
    day["audience"] = np.where(day["type"] == "domain", day["unique_browsers"], day["unique_apps"])
    day["empty"] = (day["audience"] == 0) | (day["visits"] == 0)
    g = day.groupby(["node_id", "month"]).agg(rows=("period", "nunique"), empty=("empty", "sum"))
    m = month[["node_id", "node_name", "month"]].merge(g, left_on=["node_id", "month"], right_index=True, how="left")
    m[["rows", "empty"]] = m[["rows", "empty"]].fillna(0).astype(int)
    m["missing"] = m["month"].dt.days_in_month - m["rows"]
    out = []
    for r in m.itertuples():
        reasons = []
        if r.empty:
            reasons.append(f"{r.empty} day{'s' if r.empty > 1 else ''} with no data")
        if r.missing:
            reasons.append(f"{r.missing} day{'s' if r.missing > 1 else ''} missing from the daily table")
        for name, lo, hi in manual:
            if name == r.node_name and lo <= r.month <= hi:
                reasons.append("excluded with --exclude")
        if reasons:
            out.append({"node_id": r.node_id, "node_name": r.node_name, "month": r.month,
                        "reason": "; ".join(reasons)})
    return pd.DataFrame(out, columns=["node_id", "node_name", "month", "reason"])


def wide(month: pd.DataFrame, t: NodeType, col: str, left_out: pd.DataFrame, start: pd.Timestamp) -> pd.DataFrame:
    """Months from `start` x node_id, NaN where the node-month is left out or 0."""
    x = month[month["type"] == t.key]
    v = x.pivot(index="month", columns="node_id", values=col).astype(float)
    v = v.reindex(pd.date_range(max(start, v.index.min()), v.index.max(), freq="MS"))
    for r in left_out[left_out["node_id"].isin(v.columns)].itertuples():
        v.loc[r.month, r.node_id] = np.nan
    return v.where(v > 0)


# ------------------------------------------------------------------- analysis


def chain(v: pd.DataFrame) -> tuple[pd.Series, pd.Series]:
    """Chain-linked index of the nodes' total: each month's change over the nodes with data in both months.

    Returns the month-to-month ratio (1 in the first month) and the index (1 in the first month)."""
    both = v.notna() & v.shift(1).notna()
    step = v.where(both).sum(axis=1, min_count=1) / v.shift(1).where(both).sum(axis=1, min_count=1)
    step.iloc[0] = 1.0
    return step, step.fillna(1.0).cumprod()


def total(v: pd.DataFrame, index_base: pd.Timestamp) -> pd.DataFrame:
    """The whole market of a type (every node), month by month; index_base = 100."""
    step, idx = chain(v)
    out = pd.DataFrame(index=v.index)
    out["value"] = v.sum(axis=1, min_count=1)  # every node with data that month
    out["nodes"] = v.notna().sum(axis=1)
    out["step"] = step
    out["index"] = (idx / idx[index_base] * 100).where(out.index >= index_base)
    return out


def monthly(v: pd.DataFrame, node: int, index_base: pd.Timestamp) -> pd.DataFrame:
    """One node against the rest of the market, month by month."""
    s, rest = v[node], v.drop(columns=node)
    _, market = chain(rest)
    base = s[s.index >= index_base].first_valid_index()
    out = pd.DataFrame(index=v.index)
    out["value"] = s
    out["market_value"] = rest.sum(axis=1, min_count=1)  # every other node with data that month
    out["others"] = rest.notna().sum(axis=1)
    # Both indexes are 100 in the base month (the node's first month with data from --index-base on).
    if base is None:
        out["node_index"] = out["market_index"] = np.nan
    else:
        out["node_index"] = (s / s[base] * 100).where(out.index >= base)
        out["market_index"] = (market / market[base] * 100).where(out.index >= base)
    out["relative_index"] = out["node_index"] / out["market_index"] * 100
    # Against the same month a year earlier: the other nodes with data in both months.
    yoy = rest.notna() & rest.shift(12).notna()
    out["node_yoy"] = s / s.shift(12) - 1
    out["market_yoy"] = rest.where(yoy).sum(axis=1, min_count=1) / rest.shift(12).where(yoy).sum(
        axis=1, min_count=1) - 1
    out.loc[out["node_yoy"].isna(), "market_yoy"] = np.nan  # same months on both sides
    out["own_yoy"] = (1 + out["node_yoy"]) / (1 + out["market_yoy"]) - 1
    out["yoy_others"] = yoy.sum(axis=1).where(out["node_yoy"].notna())
    return out


@dataclass(frozen=True)
class Window:
    key: str
    label: str  # "Jan–Nov 2026 vs Jan–Nov 2025"
    months: list[pd.Timestamp]


def windows(last: pd.Timestamp, first: pd.Timestamp, recent: int) -> list[Window]:
    """Year to date and the last `recent` months, each against the same months a year earlier."""
    def make(key: str, start: pd.Timestamp) -> Window:
        start = max(start, first + pd.DateOffset(months=12))
        months = list(pd.date_range(start, last, freq="MS"))
        a, b = months[0], months[-1]
        span = f"{a:%b}" if a == b else f"{a:%b}–{b:%b}"
        return Window(key, f"{span} {b.year} vs {span} {b.year - 1}", months)
    return [make("year_to_date", pd.Timestamp(last.year, 1, 1)),
            make(f"last_{recent}_months", last - pd.DateOffset(months=recent - 1))]


def summarise(v: pd.DataFrame, node: int, w: Window) -> dict:
    """Change over the window against a year earlier, on the months the node has data for in both years."""
    s, rest = v[node], v.drop(columns=node)
    months = [m for m in w.months if pd.notna(s.get(m)) and pd.notna(s.get(m - pd.DateOffset(months=12)))]
    if not months:
        return {"months_used": 0, "node_change": np.nan, "market_change": np.nan, "own_part": np.nan}
    prev = [m - pd.DateOffset(months=12) for m in months]
    now_p, prev_p = rest.loc[months].to_numpy(), rest.loc[prev].to_numpy()
    both = ~np.isnan(now_p) & ~np.isnan(prev_p)
    node_c = s.loc[months].sum() / s.loc[prev].sum() - 1
    market_c = now_p[both].sum() / prev_p[both].sum() - 1
    return {"months_used": len(months), "node_change": node_c, "market_change": market_c,
            "own_part": (1 + node_c) / (1 + market_c) - 1}


# ----------------------------------------------------------------------- poster

PW, PL = 13.333, 0.8
PCW = PW - 2 * PL
HALO = [pe.Stroke(linewidth=5.5, foreground=BG), pe.Normal()]  # page-coloured halo around the total


def pct_tick(v: float, _=None) -> str:
    return "0 %" if round(v * 100) == 0 else f"{v * 100:+.0f} %"


def panel_header(title: str, keys: list, note: str, top: float, left: float = PL, width: float = PCW) -> list:
    """Panel title and its legend row; the chart goes 0.85 in below top."""
    return [Text(title, left, top, width, 16, bold=True, font=TITLE_FONT),
            Drawn(left, top + 0.42, width, 0.3, legend_row(keys, note, size=11))]


def dumbbell(rows: pd.DataFrame, names: bool, lim: tuple[float, float]):
    """One row per node: market change (slate dot) to node change (blue dot); own part labelled on the right."""
    def draw(ax, w, h):
        style_chart(ax)
        ax.grid(axis="y", visible=False)
        ax.grid(axis="x", color=GRID, lw=0.8)
        ax.spines["bottom"].set_visible(False)
        n = len(rows)
        ys = np.arange(n)
        ax.axvline(0, color=SLATE, lw=1, zorder=1)
        right = mtransforms.blended_transform_factory(ax.transAxes, ax.transData)
        for y, r in zip(ys, rows.itertuples()):
            if np.isnan(r.node_change):
                ax.text(1.03, y, "no data", transform=right, va="center", fontsize=TICK_PT, color=MUTED)
                continue
            ax.plot([r.market_change, r.node_change], [y, y], color=SLATE, lw=2.2, zorder=2)
            ax.plot(r.market_change, y, "o", ms=8, color=SLATE, mec=BG, mew=1.3, zorder=3)
            ax.plot(r.node_change, y, "o", ms=8, color=BLUE, mec=BG, mew=1.3, zorder=4)
            ax.text(1.03, y, pct(r.own_part), transform=right, va="center", fontsize=LABEL_PT,
                    fontweight="bold", color=NAVY)
        ax.text(1.03, -0.85, "Own part", transform=right, va="center", fontsize=TICK_PT, color=MUTED)
        ax.set_ylim(n - 0.5, -1.2)
        ax.set_yticks(ys)
        ax.set_yticklabels([display(x) for x in rows["node_name"]] if names else [], color=NAVY)
        ax.set_xlim(*lim)
        ax.xaxis.set_major_locator(MaxNLocator(nbins=5))
        ax.xaxis.set_major_formatter(FuncFormatter(pct_tick))
    return draw


def small_multiple(m: pd.DataFrame):
    """Node index and its market's index, the base month = 100; the latest values labelled."""
    m = m[m.index >= m["market_index"].first_valid_index()] if m["market_index"].notna().any() else m
    def draw(ax, w, h):
        style_chart(ax)
        ax.plot(m.index, m["market_index"], color=SLATE, lw=2.2, zorder=2)
        ax.plot(m.index, m["node_index"], color=BLUE, lw=2.4, zorder=3)
        calendar_axis(ax)
        ax.yaxis.set_major_locator(MaxNLocator(nbins=4))
        lo, hi = ax.get_ylim()
        last = m.index[-1]
        ends = []
        for col, color in (("market_index", SLATE), ("node_index", BLUE)):
            v = m[col].iloc[-1]
            if pd.notna(v):  # only series that reach the latest month
                ax.plot(last, v, "o", ms=6, color=color, mec=BG, mew=1.4, zorder=4, clip_on=False)
                ends.append(v)
        ends.sort()
        for val, pos in zip(ends, spread(ends, 0.13 * (hi - lo), lo, hi)):
            ax.annotate(num(val), (last, val), xytext=(last + pd.Timedelta(days=25), pos), textcoords="data",
                        va="center", fontsize=TICK_PT, fontweight="bold", color=NAVY, annotation_clip=False)
        ax.set_ylim(lo, hi)
        ax.set_xlim(m.index[0] - pd.Timedelta(days=10), last + pd.Timedelta(days=10))
    return draw


LOG_TICKS = [5, 10, 25, 50, 75, 100, 150, 200, 300, 500, 1000, 2000]


def overview(t: NodeType, tot: pd.DataFrame, nodes_m: dict[int, pd.DataFrame], names: dict[int, str],
             total_label: str, styles: dict[int, tuple[str, object]]):
    """The whole market (navy) and each node in its own colour and line style (styles), index on a log
    scale, every line named at its end after a key in its style."""
    def draw(ax, w, h):
        style_chart(ax)
        ax.set_yscale("log")
        series = []
        for k, m in nodes_m.items():
            s = m["node_index"].dropna()
            color, ls = styles[k]
            ax.plot(m.index, m["node_index"], color=color, ls=ls, lw=1.8, dash_capstyle="round", zorder=2)
            if len(s):
                series.append((s.iloc[-1], s.index[-1], display(names[k]), color, ls))
        s = tot["index"].dropna()
        ax.plot(s.index, s.values, color=NAVY, lw=3, zorder=3, path_effects=HALO)
        series.append((s.iloc[-1], s.index[-1], total_label, NAVY, "-"))
        calendar_axis(ax)
        vals = [x for col in [tot["index"]] + [m["node_index"] for m in nodes_m.values()] for x in col.dropna()]
        lo, hi = min(vals) / 1.08, max(vals) * 1.08
        ax.set_ylim(lo, hi)
        ax.yaxis.set_major_locator(FixedLocator([v for v in LOG_TICKS if lo <= v <= hi]))
        ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: num(v)))  # set_yscale reset it
        ax.yaxis.set_minor_locator(NullLocator())
        ax.yaxis.set_minor_formatter(NullFormatter())
        last = s.index.max()
        x0, x1 = tot.index[tot["index"].notna()][0] - pd.Timedelta(days=10), last + pd.Timedelta(days=10)
        ax.set_xlim(x0, x1)
        # Labels in a column right of the lines, spread apart in log space, each after a key in its line's
        # colour and style, with a leader in that colour from the line's end.
        day_in = (x1 - x0).days / w  # days per inch
        series.sort(key=lambda r: r[0])
        llo, lhi = np.log10(lo), np.log10(hi)
        pos = spread([np.log10(v) for v, *_ in series], 0.052 * (lhi - llo), llo, lhi)
        knee, tail = (last + pd.Timedelta(days=d) for d in (0.35 * day_in, 0.6 * day_in))
        key0, key1, label_x = (tail + pd.Timedelta(days=d * day_in) for d in (0.08, 0.4, 0.48))
        for (v, x, name, color, ls), p in zip(series, pos):
            # Leader: a slope from the line's end to the label's height, then level up to the key.
            ax.plot([x, knee, tail], [v, 10 ** p, 10 ** p], color=color, lw=0.7, alpha=0.6, zorder=1,
                    clip_on=False)
            ax.plot(x, v, "o", ms=6, color=color, mec=BG, mew=1.4, zorder=4, clip_on=False)
            ax.plot([key0, key1], [10 ** p, 10 ** p], color=color, ls=ls, lw=3 if color == NAVY else 2.2,
                    solid_capstyle="round", dash_capstyle="round", clip_on=False)
            when = "" if x == last else f" ({x:%b %Y})"  # a series that stops before the latest month
            ax.text(label_x, 10 ** p, f"{name}  {num(v)}{when}", va="center", fontsize=LABEL_PT - 1.5,
                    fontweight="bold", color=NAVY, clip_on=False)
    return draw


def section(t: NodeType, metric: str, nodes_m: dict[int, pd.DataFrame], summary: pd.DataFrame,
            wins: list[Window], names: dict[int, str], index_base: pd.Timestamp, tot: pd.DataFrame,
            left_off: list[int], top: float) -> tuple[list, float]:
    """A type's part of the poster: the whole market, summary dumbbells, then one small chart per node."""
    n = len(nodes_m)
    els = [Pill(f"{t.plural} · {n} nodes", PL, top)]
    top += 0.6

    # The whole market and each node, on one chart, without the nodes of --overview-exclude.
    without = " and ".join(display(names[k]) for k in left_off)
    total_label = f"All {t.many}" + (f" but {without}" if without else "")
    els += panel_header(f"{metric_label(t, metric)} by month: all {t.many} and each {t.one}, "
                        f"index {index_base:%b %Y} = 100",
                        [("line", NAVY, f"{total_label} (total)")],
                        "Log scale: the same height is the same % change"
                        + (f" \u00b7 {without}: in the charts below only" if without else ""), top)
    chart_h = 4.6
    shown = {k: m for k, m in nodes_m.items() if k not in left_off}
    # Styles by name over the nodes shown, which are the same on every poster of a run.
    styles = category_styles(sorted(shown, key=lambda k: display(names[k]).lower()))
    els.append(Drawn(PL, top + 0.85, PCW, chart_h, overview(t, tot, shown, names, total_label, styles),
                     pad=(0.6, 0.4, 2.6, 0.1)))
    top += 0.85 + chart_h + 0.5

    # Summary: both windows side by side, rows sorted by the year-to-date own part.
    s = summary[summary["window"] == wins[0].key].sort_values("own_part", ascending=False, na_position="last")
    order = list(s["node_id"])
    vals = summary[["node_change", "market_change"]].to_numpy(dtype=float)
    vals = vals[~np.isnan(vals)]
    span = max(abs(vals.min()), abs(vals.max()), 0.05) if len(vals) else 0.1
    lim = (min(vals.min(), 0) - 0.08 * span, max(vals.max(), 0) + 0.08 * span) if len(vals) else (-0.1, 0.1)
    names_w, gutter = 1.75, 0.5
    half = (PCW - names_w - gutter) / 2
    rows_h = 0.34 * n + 0.75
    els += panel_header(f"{metric_label(t, metric)}: change against the same months a year earlier",
                        [("dot", SLATE, f"Other {t.many} (market)"), ("dot", BLUE, f"The {t.one}")],
                        "Own part: the change relative to the market", top)
    for i, w in enumerate(wins):
        left = PL + (0 if i == 0 else names_w + half + gutter)
        width = half + (names_w if i == 0 else 0)
        rows = summary[summary["window"] == w.key].set_index("node_id").loc[order].reset_index()
        els.append(Text(w.label, left + (names_w if i == 0 else 0), top + 0.9, half, 13, bold=True,
                        font=TITLE_FONT))
        els.append(Drawn(left, top + 1.25, width, rows_h, dumbbell(rows, i == 0, lim),
                         pad=(names_w if i == 0 else 0, 0.4, 0.95, 0)))
    top += 1.25 + rows_h + 0.5

    # Small multiples, largest nodes first.
    size = {k: m["value"].mean() for k, m in nodes_m.items()}
    late = [display(names[k]) for k, m in nodes_m.items()
            if m["market_index"].first_valid_index() != index_base]
    els += panel_header(f"{metric_label(t, metric)} by month, index {index_base:%b %Y} = 100",
                        [("line", BLUE, f"The {t.one}"), ("line", SLATE, f"Other {t.many} (market)")],
                        "Gaps: months left out (see below)"
                        + (f" · {', '.join(late)}: first month with data = 100" if late else ""), top)
    top += 0.85
    cols, gap_x, title_h, chart_h = 4, 0.35, 0.32, 1.9
    cw = (PCW - (cols - 1) * gap_x) / cols
    for i, k in enumerate(sorted(nodes_m, key=size.get, reverse=True)):
        r, c = divmod(i, cols)
        x, y = PL + c * (cw + gap_x), top + r * (title_h + chart_h + 0.3)
        els.append(Text(display(names[k]), x, y, cw, 13, bold=True, font=TITLE_FONT))
        els.append(Drawn(x, y + title_h, cw, chart_h, small_multiple(nodes_m[k]), pad=(0.5, 0.35, 0.55, 0.08)))
    rows_n = -(-n // cols)
    return els, top + rows_n * (title_h + chart_h + 0.3) + 0.3


def poster(metric: str, basis: str, results: dict, wins: list[Window], index_base: pd.Timestamp,
           left_out: pd.DataFrame,
           last: pd.Timestamp, generated: datetime, path: Path) -> None:
    types = [TYPES[k] for k in results]
    audience = " and ".join(f"{metric_label(t, metric).lower()} for {t.many}" for t in types)
    what = "Audience" if metric == "audience" else "Visits"
    title = Text(f"{what} ({BASIS_LABEL[basis]}): each {' and '.join(t.one for t in types)} against "
                 "the rest of the market", PL, 1.1, PCW, 26, bold=True, font=TITLE_FONT)
    intro = Text(
        ("Audience is " + audience + ". " if metric == "audience" else "")
        + "Each node is compared with the rest of the market: the total of the other nodes of its type, never including itself. "
        "The own part is the node's change relative to that market, i.e. the change in its share: "
        "1 + node change = (1 + market change) × (1 + own part). Months with a gap in a node's daily data "
        "are left out, for the node and for the rest of the market. The market's month-to-month change only "
        "counts the other nodes with data in both months.", PL, title.top + title.height + 0.25, PCW, 13,
        spacing=1.4)
    els = [Pill(f"Market · {what} · {BASIS_LABEL[basis]}", PL, 0.6), title, intro]
    top = intro.top + intro.height + 0.5
    for t in types:
        r = results[t.key]
        part, top = section(t, metric, r["monthly"], r["summary"], wins, r["names"], index_base, r["total"],
                            r["left_off"], top)
        els += part
        top += 0.2

    lo = left_out.sort_values(["node_name", "month"])
    runs = []
    for name, g in lo.groupby("node_name", sort=False):
        ms = list(g["month"])
        start = prev = ms[0]
        for m in ms[1:] + [None]:
            if m is not None and m == prev + pd.DateOffset(months=1):
                prev = m
                continue
            runs.append(f"{display(name)} {start:%b %Y}" + (f"–{prev:%b %Y}" if prev != start else ""))
            if m is not None:
                start = prev = m
    cols = ", ".join(column(t, metric, basis) for t in types)
    source = Text(f'Source: Gemius Audience, E API trendStats ({cols}), media tree of the last sync, '
                  f"{min(r['first'] for r in results.values()):%b %Y} – {last:%b %Y}, all platforms.\n"
                  "Left out (a day with no data or missing in the month): "
                  + ("; ".join(runs) if runs else "none") + ".",
                  PL, top + 0.2, PCW - 2.4, 9.5, spacing=1.5)
    els += [Box(PL, top, PCW, 0.012, GRID, radius=0), source,
            Text(f"Generated {generated:%-d %b %Y %H:%M}", PW - PL - 2.2, top + 0.2, 2.2, 9.5, color=MUTED,
                 align="right")]
    height = top + 0.2 + source.height + 0.5
    with plt.rc_context(RC):
        fig = plt.figure(figsize=(PW, height))
        render_page(fig, els)
        fig.savefig(path.with_suffix(".png"), dpi=160, facecolor=BG)
        fig.savefig(path.with_suffix(".pdf"), facecolor=BG)
        plt.close(fig)


# ----------------------------------------------------------------------- main


def parse_exclude(s: str) -> tuple[str, pd.Timestamp, pd.Timestamp]:
    """NODE:FROM:TO with months as YYYY-MM, e.g. "Eldoradio App:2025-01:2025-03"."""
    try:
        name, lo, hi = s.rsplit(":", 2)
        return name, pd.Timestamp(lo + "-01"), pd.Timestamp(hi + "-01")
    except ValueError:
        raise argparse.ArgumentTypeError(f"expected NODE:YYYY-MM:YYYY-MM, got {s!r}") from None


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--metric", nargs="+", choices=METRICS, default=METRICS,
                    help="audience (unique browsers / unique apps) and/or visits (default both)")
    ap.add_argument("--basis", nargs="+", choices=BASES, default=BASES,
                    help="avg_daily (daily average per month) and/or month (monthly value) (default both)")
    ap.add_argument("--types", nargs="+", choices=list(TYPES), default=list(TYPES),
                    help="node types to analyse (default domain application)")
    ap.add_argument("--start", default="2024-04",
                    help="first month analysed, YYYY-MM (default 2024-04, after Gemius moved audience from "
                         "websites to apps in March 2024)")
    ap.add_argument("--overview-exclude", nargs="*", default=["Eldoradio", "Eldoradio App"], metavar="NODE",
                    help="nodes left off the whole-market charts and their total (they stay everywhere else); "
                         "default: Eldoradio Eldoradio App; give the option with no name to keep them all")
    ap.add_argument("--index-base", default="2025-01",
                    help="month where the indexes are 100, YYYY-MM (default 2025-01); a node with no data "
                         "that month starts at its first month with data after it")
    ap.add_argument("--recent", type=int, default=3, help="months in the recent summary window (default 3)")
    ap.add_argument("--exclude", type=parse_exclude, action="append", default=[],
                    help='leave out a node\'s months, NODE:FROM:TO, e.g. "Eldoradio App:2025-01:2025-03" '
                         "(node name as in the tables; repeatable)")
    ap.add_argument("--out", type=Path, default=output_dir("market"),
                    help="parent of the per-run directories (default output/market/)")
    args = ap.parse_args()
    if args.recent < 1:
        ap.error("--recent must be 1 or more")
    try:
        start = pd.Timestamp(args.start + "-01")
    except ValueError:
        ap.error(f"--start: expected YYYY-MM, got {args.start!r}")
    try:
        index_base = pd.Timestamp(args.index_base + "-01")
    except ValueError:
        ap.error(f"--index-base: expected YYYY-MM, got {args.index_base!r}")

    nodes = load_nodes()
    month, day = load_tables(nodes)
    known = set(month["node_name"])
    for name in args.overview_exclude:
        if name not in known:
            ap.error(f"--overview-exclude: no website or app named {name!r} (known: {', '.join(sorted(known))})")
    for name, _, _ in args.exclude:
        if name not in known:
            ap.error(f"--exclude: no website or app named {name!r} (known: {', '.join(sorted(known))})")
    month = month[month["month"] >= start]
    left_out = gaps(month, day, args.exclude)
    first, last = month["month"].min(), month["month"].max()
    if pd.isna(first):
        ap.error(f"--start: no monthly data from {args.start}")
    if not first <= index_base <= last:
        ap.error(f"--index-base: must be between {first:%Y-%m} and {last:%Y-%m}")
    wins = windows(last, first, args.recent)

    started = datetime.now()
    run_dir = make_run_dir(args.out, started, "market_trend")
    all_monthly, all_summary, all_total = [], [], []
    for metric in args.metric:
        for basis in args.basis:
            results = {}
            for key in args.types:
                t = TYPES[key]
                col = column(t, metric, basis)
                v = wide(month, t, col, left_out, start)
                names = month[month["type"] == key].sort_values("month").groupby("node_id")["node_name"].last().to_dict()
                per_node, rows = {}, []
                for node in v.columns:
                    m = monthly(v, node, index_base)
                    per_node[node] = m
                    all_monthly.append(m.rename_axis("month").reset_index().assign(
                        type=key, metric=metric, basis=basis, column=col, node_id=node, node_name=names[node]))
                    for w in wins:
                        rows.append({"type": key, "metric": metric, "basis": basis, "column": col,
                                     "node_id": node, "node_name": names[node], "window": w.key,
                                     "window_label": w.label, **summarise(v, node, w)})
                summary = pd.DataFrame(rows)
                all_summary.append(summary)
                left_off = [k for k in v.columns if names[k] in args.overview_exclude]
                tot = total(v.drop(columns=left_off), index_base)
                all_total.append(tot.rename_axis("month").reset_index().assign(
                    type=key, metric=metric, basis=basis, column=col))
                results[key] = {"monthly": per_node, "summary": summary, "names": names, "first": v.index[0],
                                "total": tot, "left_off": left_off}
            poster(metric, basis, results, wins, index_base, left_out[left_out["node_id"].isin(
                nodes[nodes["type"].isin(args.types)]["node_id"])], last, started,
                run_dir / f"market_trend_{metric}_{basis}")

    def tidy(df: pd.DataFrame) -> pd.DataFrame:
        """Counts as whole numbers when they are (monthly values), averages to 2 decimals, ratios to 6."""
        df = df.copy()
        for c in df.select_dtypes("float").columns:
            if c in ("value", "market_value") and (df[c].dropna() % 1 == 0).all():
                df[c] = df[c].astype("Int64")
            else:
                df[c] = df[c].round(2 if c in ("value", "market_value") or c.endswith("index") else 6)
        return df

    lead = ["type", "metric", "basis", "column", "node_id", "node_name"]
    mon = pd.concat(all_monthly)
    tidy(mon[lead + [c for c in mon.columns if c not in lead]]).to_csv(
        run_dir / "monthly.csv", index=False, date_format="%Y-%m")
    tot = pd.concat(all_total)
    tidy(tot[["type", "metric", "basis", "column", "month", "value", "nodes", "step", "index"]]).to_csv(
        run_dir / "market_total.csv", index=False, date_format="%Y-%m")
    summ = pd.concat(all_summary)
    tidy(summ).to_csv(run_dir / "summary.csv", index=False)
    left_out.to_csv(run_dir / "left_out.csv", index=False, date_format="%Y-%m")

    for (key, metric, basis), g in summ.groupby(["type", "metric", "basis"], sort=False):
        print(f"\n{TYPES[key].plural} · {metric} · {basis}")
        tab = g.pivot(index="node_name", columns="window", values=["node_change", "market_change", "own_part"])
        tab = tab.reindex(columns=[w.key for w in wins], level=1)
        print(tab.sort_values(("own_part", wins[0].key), ascending=False).map(
            lambda x: "" if pd.isna(x) else pct(x).replace(" ", " ")).to_string())

    run_info = {
        "run_at": started.isoformat(timespec="seconds"),
        "options": {"metric": args.metric, "basis": args.basis, "types": args.types, "start": args.start,
                    "index_base": args.index_base, "overview_exclude": args.overview_exclude,
                    "recent": args.recent,
                    "exclude": [f"{n}:{a:%Y-%m}:{b:%Y-%m}" for n, a, b in args.exclude]},
        "data": {"first_month": f"{first:%Y-%m}", "last_month": f"{last:%Y-%m}",
                 "nodes": {k: int((nodes["type"] == k).sum()) for k in args.types}},
        "windows": {w.key: w.label for w in wins},
        "left_out": len(left_out),
    }
    (run_dir / "run.json").write_text(json.dumps(run_info, indent=2, ensure_ascii=False) + "\n")
    print(f"\nOutputs written to {run_dir}")


if __name__ == "__main__":
    main()
