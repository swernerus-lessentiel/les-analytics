"""Presentation slides for the updates-per-release analysis, iPhone and Android.

Runs the same analysis as release_updates.py on both platforms, then draws one
chart per 16:9 slide, in the Data Team presentation style (pale blue background,
section pill, Inter / Inter Tight, blue-to-navy palette, 1'234 and -1,2 % numbers).
Writes, in a new directory per run, OUT/<YYYYmmdd-HHMMSS>_deck_b<BEFORE>_a<AFTER>/:
  slides.pdf    one page per slide, vector
  slides.pptx   the same slides for PowerPoint, Keynote or Google Slides
                (File > Import slides, or upload to Drive): text, pills and boxes
                are editable shapes, charts and legends are transparent images
  charts/       those images

Usage:
  python analysis/release_updates/release_deck.py [--before 5] [--after 10] [--out output/release_updates]
"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import Polygon

from analytics.outputs import make_run_dir, output_dir
from release_updates import JUMP_RATIO, PLATFORMS, Platform, load_active, load_updates, release_table
from analytics.style import (
    BG, BLUE, BODY_FONT, MUTED, NAVY, PALE, PERI, PILL_H, PILL_PT, RC, SLATE, TICK_PT, TITLE_FONT, WHITE,
    Box, Drawn, Pill, Text, calendar_axis, end_label, legend_row, num, pct, ramp_colors, render_page,
    spread, style_chart,
)

# Slide geometry, in inches (16:9, 960 x 540 pt).
W, H = 13.333, 7.5
L = 0.8
CW = W - 2 * L
PILL_TOP = 0.6
TITLE_TOP, TITLE_PT = 1.1, 26
LEGEND_TOP, LEGEND_H = 1.82, 0.32
CHART_TOP, CHART_H = 2.3, 4.15
NOTE_TOP, NOTE_PT = 6.55, 9.5
SOURCE_TOP, SOURCE_PT = 6.95, 9.5


@dataclass
class Slide:
    name: str
    elements: list


def header(pill: str, title: str) -> list:
    return [Pill(pill, L, PILL_TOP), Text(title, L, TITLE_TOP, CW, TITLE_PT, bold=True, font=TITLE_FONT, spacing=1.2)]


def footer(source: str, note: str = "") -> list:
    out = [Text(source, L, SOURCE_TOP, CW, SOURCE_PT)]
    if note:
        out.append(Text(note, L, NOTE_TOP, CW, NOTE_PT, color=MUTED))
    return out


# ----------------------------------------------------------------------- slides


@dataclass
class PlatformData:
    platform: Platform
    u: pd.Series
    active: pd.Series
    sel: pd.DataFrame
    detected: int

    @property
    def label(self) -> str:
        return self.platform.label

    @property
    def period(self) -> str:
        return f"{self.u.index[0]:%-d %b %Y} – {self.u.index[-1]:%-d %b %Y}"

    @property
    def source_name(self) -> str:
        return self.platform.source.split(" (")[0]

    @property
    def active_name(self) -> str:
        return self.platform.active_source.split(" (")[0]

    def medians(self) -> pd.DataFrame:
        g = self.sel.groupby(self.sel["release"].dt.year)["total"]
        return pd.DataFrame({"median": g.median(), "n": g.size()})


def title_slide(data: list[PlatformData], generated: datetime) -> Slide:
    first = min(d.u.index[0] for d in data)
    last = max(d.u.index[-1] for d in data)
    latest = {d.label: d.medians()["median"].iloc[-1] for d in data}
    year = max(d.medians().index[-1] for d in data)

    def panels(ax: plt.Axes, w: float, h: float) -> None:
        ax.set_xlim(0, w)
        ax.set_ylim(0, h)
        ax.axis("off")
        x0, y0 = 7.3, 0.4  # region's top-left corner on the slide

        def poly(pts, color):  # pts as slide (x, y-from-top) inches; thick same-colour edge rounds the corners
            ax.add_patch(Polygon([(x - x0, h - (y - y0)) for x, y in pts], closed=True, fc=color, ec=color,
                                 lw=12, joinstyle="round"))
        poly([(7.6, 1.6), (8.65, 1.76), (8.65, 5.74), (7.6, 5.9)], WHITE)
        poly([(8.98, 1.0), (10.45, 1.26), (10.45, 6.24), (8.98, 6.5)], PALE)
        poly([(10.78, 0.6), (12.7, 0.98), (12.7, 6.5), (10.78, 6.88)], BLUE)

    return Slide("Title", [
        Drawn(7.3, 0.4, 5.75, 6.7, panels),
        Pill("App analytics", L, 1.35),
        Text("App updates\nper release", L, 2.0, 5.9, 44, bold=True, font=TITLE_FONT, spacing=1.12),
        Text(f"L'essentiel app · {' and '.join(d.label for d in data)}\n"
             f"{first:%B %Y} to {last:%B %Y}",
             L, 4.55, 5.9, 14, spacing=1.3),
        Text("L'essentiel", L + 0.08, 6.25, 3, 20, bold=True, font=TITLE_FONT),
        Text(num(sum(latest.values())), 10.98, 4.7, 1.65, 28, color=WHITE, bold=True, font=TITLE_FONT),
        Text(f"Devices updating within 10 days of a release, {year} median, "
             + " + ".join(latest), 11.0, 5.3, 1.6, 10, color=WHITE, spacing=1.3),
    ])


def yearly_slide(d: PlatformData, window: int, colors: dict[int, str]) -> Slide:
    m = d.medians()
    years = list(m.index)
    last, prev, first = years[-1], years[-2], years[0]
    kpis = [
        (num(m.at[last, "median"]), NAVY, f"{last}: median per release",
         f"{m.at[last, 'n']} releases"),
        (pct(m.at[last, "median"] / m.at[prev, "median"] - 1), BLUE, f"{last} vs {prev}",
         f"{prev} median {num(m.at[prev, 'median'])}"),
        (pct(m.at[last, "median"] / m.at[first, "median"] - 1), PERI, f"{last} vs {first}",
         f"{first} median {num(m.at[first, 'median'])}"),
    ]
    els = header(f"{d.label} · By year", f"{d.label}: devices updating within {window} days of a release, by year")
    els.append(Drawn(L, LEGEND_TOP, CW, LEGEND_H, legend_row([], "Median per release, by year of release")))
    for i, (big, color, line1, line2) in enumerate(kpis):
        top = 2.35 + i * 1.38
        els += [Text(big, L, top, 3.6, 34, color=color, bold=True, font=TITLE_FONT),
                Text(line1, L + 0.04, top + 0.62, 3.6, 12),
                Text(line2, L + 0.04, top + 0.84, 3.6, 12, bold=True)]

    def draw(ax: plt.Axes, w: float, h: float) -> None:
        style_chart(ax)
        x = range(len(years))
        ax.bar(x, m["median"], width=0.64, color=[colors[y] for y in years])
        top = m["median"].max()
        for i, y in zip(x, years):
            ax.text(i, m.at[y, "median"] + top * 0.015, num(m.at[y, "median"]), ha="center", va="bottom",
                    fontsize=12, fontweight="bold", color=NAVY)
            ax.text(i, -0.13, f"{m.at[y, 'n']} releases", ha="center", va="top", fontsize=10.5, color=MUTED,
                    transform=ax.get_xaxis_transform())
        ax.set_xticks(list(x), [str(y) for y in years])
        ax.tick_params(axis="x", labelsize=12.5, labelcolor=NAVY, pad=8)
        ax.set_ylim(0, top * 1.12)

    els.append(Drawn(4.9, 2.25, W - L - 4.9, 4.2, draw, pad=(0.85, 0.65, 0.05, 0.1)))
    els += footer(f"Source: {d.source_name}, {d.period}.",
                  f"Median of the devices updating in the {window} days after each release. "
                  f"{len(d.sel)} of {d.detected} detected releases used (isolated releases only, see appendix).")
    return Slide(f"{d.label} by year", els)


def per_release_slide(d: PlatformData, window: int) -> Slide:
    sel, p = d.sel, d.platform
    act = d.active[d.u.index[0] : d.u.index[-1]]
    est = act / p.optin_rate if p.optin_rate else None
    keys = [("dot", BLUE, f"Devices updating within {window} days, per release")]
    if est is not None:
        keys += [("line", NAVY, "Active devices, 30 days, opt-in users"),
                 ("dashed", NAVY, f"Estimate, all users ({p.optin_rate * 100:.0f}\u00a0% opt-in)")]
    else:
        keys.append(("line", NAVY, "Active devices (install base)"))

    def draw(ax: plt.Axes, w: float, h: float) -> None:
        style_chart(ax)
        ax.plot(sel["release"], sel["total"], color=SLATE, lw=1, zorder=1)
        ax.scatter(sel["release"], sel["total"], s=48, color=BLUE, edgecolors=BG, linewidths=1.3, zorder=3)
        ax.plot(act.index, act.values, color=NAVY, lw=2.2, zorder=2)
        end_label(ax, act.index[-1], act.iloc[-1], NAVY, num(act.iloc[-1]))
        top = max(sel["total"].max(), act.max())
        if est is not None:
            ax.plot(est.index, est.values, color=NAVY, lw=2.2, ls=(0, (3, 1.6)), zorder=2)
            end_label(ax, est.index[-1], est.iloc[-1], NAVY, num(est.iloc[-1]))
            top = max(top, est.max())
        for _, row in sel[sel["note"] != ""].iterrows():
            ax.annotate(row["note"], (row["release"], row["total"]), xytext=(14, 2), textcoords="offset points",
                        fontsize=10, color=MUTED, va="center",
                        arrowprops=dict(arrowstyle="-", color=SLATE, lw=0.8, shrinkA=2, shrinkB=5))
        ax.set_ylim(0, top * 1.08)
        calendar_axis(ax)

    els = header(f"{d.label} · Per release", f"{d.label}: devices updating per release, and active devices")
    els += [Drawn(L, LEGEND_TOP, CW, LEGEND_H, legend_row(keys)),
            Drawn(L, CHART_TOP, CW, CHART_H, draw, pad=(0.85, 0.4, 0.8, 0.1))]
    estimate = (f" Active devices count opt-in users only; the estimate divides them by an assumed "
                f"{p.optin_rate * 100:.0f}\u00a0% opt-in rate." if est is not None else "")
    els += footer(f"Source: {d.source_name}, {d.period}. Active devices: {d.active_name}.",
                  f"Each dot is one release: devices updating in the {window} days after it. "
                  f"{len(sel)} of {d.detected} detected releases used.{estimate}")
    return Slide(f"{d.label} per release", els)


def cumulative_slide(d: PlatformData, window: int, colors: dict[int, str]) -> Slide:
    days = [f"d{i}" for i in range(window)]
    cum = d.sel[days].astype(float).cumsum(axis=1)
    years = sorted(d.sel["release"].dt.year.unique())
    med = {y: cum[d.sel["release"].dt.year == y].median().values for y in years}

    def draw(ax: plt.Axes, w: float, h: float) -> None:
        style_chart(ax)
        for y in years:
            ax.plot(range(window), med[y], color=colors[y], lw=3, solid_capstyle="round")
            ax.plot(window - 1, med[y][-1], "o", ms=7, color=colors[y], mec=BG, mew=1.8, zorder=4)
        ax.set_ylim(0, max(v[-1] for v in med.values()) * 1.1)
        lo, hi = ax.get_ylim()
        ends = sorted((v[-1], y) for y, v in med.items())
        label_x = window - 1 + max(0.5, window * 0.05)
        for (v, y), pos in zip(ends, spread([v for v, _ in ends], 0.07 * (hi - lo), lo, hi * 0.98)):
            ax.annotate(f"{y}   {num(v)}", (window - 1, v), xytext=(label_x, pos), textcoords="data",
                        va="center", fontsize=11.5, color=NAVY, fontweight="bold",
                        arrowprops=dict(arrowstyle="-", color=SLATE, lw=0.8, shrinkA=0, shrinkB=6))
        ax.set_xticks(range(0, window, 1 if window <= 14 else 2))
        ax.set_xlim(-0.3, label_x + window * 0.15)
        ax.spines["bottom"].set_bounds(0, window - 1)
        ax.set_xlabel("Days since release", fontsize=TICK_PT, color=MUTED, labelpad=8)

    els = header(f"{d.label} · After a release", f"{d.label}: cumulative devices updating after a release")
    els += [Drawn(L, LEGEND_TOP, CW, LEGEND_H,
                  legend_row([("square", colors[y], str(y)) for y in years], "Median per year, by day since release")),
            Drawn(L, CHART_TOP, CW, CHART_H, draw, pad=(0.85, 0.65, 0.05, 0.1))]
    els += footer(f"Source: {d.source_name}, {d.period}.",
                  f"Day 0 is the first day of the rollout. {len(d.sel)} of {d.detected} detected releases used.")
    return Slide(f"{d.label} after a release", els)


def method_slide(data: list[PlatformData], window: int, before: int) -> Slide:
    items = [
        "Updates are not opt-in: every device with the app installed and automatic updates on downloads "
        "each new version, whether the app is used or not. The devices updating after a release therefore "
        "track the reachable install base.",
        f"A release is a day with at least {JUMP_RATIO:g}x the updates of the lowest of the 3 days before, and "
        "at least " + " or ".join(f"{num(d.platform.jump_min)} more ({d.label})" for d in data)
        + ". A rollout over several days counts as one release, from the first day of the rise.",
        f"Only isolated releases are used: no other release in the {before} days before or the {window} days "
        f"after, and no second rise inside those {window} days ("
        + ", ".join(f"{d.label} {len(d.sel)} of {d.detected}" for d in data) + ").",
        f"The yearly figures are medians, per year of release, of the devices updating in the {window} days "
        "after each release.",
    ]
    els = header("Appendix · Method", "How releases are detected and counted")
    top = 2.0
    for i, s in enumerate(items, 1):
        t = Text(s, L + 0.6, top + 0.06, 6.3, 13, spacing=1.35)
        els += [Text(str(i), L, top, 0.5, 24, color=BLUE, bold=True, font=TITLE_FONT), t]
        top += max(t.height, 0.45) + 0.42

    box_l, box_w = 8.1, W - L - 8.1
    lines = ["Data"]
    for d in data:
        lines.append(f"– {d.label} updates: {d.source_name}, {d.period}")
        lines.append(f"– {d.label} active devices: {d.active_name}"
                     + (f", opt-in users only; estimate for all users at {d.platform.optin_rate * 100:.0f}\u00a0% opt-in"
                        if d.platform.optin_rate else ""))
    texts, y = [], 2.3
    for j, s in enumerate(lines):
        t = Text(s, box_l + 0.3, y, box_w - 0.6, 11.5, bold=j == 0, spacing=1.35)
        texts.append(t)
        y += t.height + (0.12 if j else 0.1)
    els += [Box(box_l, 2.0, box_w, y - 2.0 + 0.2), *texts]
    els += footer("Source: App Store Connect, Google Play Console.")
    return Slide("Method", els)


def calendar_slide(d: PlatformData, window: int) -> Slide:
    day = pd.Timedelta(days=1)

    def draw(ax: plt.Axes, w: float, h: float) -> None:
        style_chart(ax)
        ax.plot(d.u.index, d.u.values, color=SLATE, lw=0.7)
        for r in d.sel["release"]:
            s = d.u[r : r + (window - 1) * day]
            ax.plot(s.index, s.values, color=BLUE, lw=1.2)
        ax.set_ylim(0, None)
        calendar_axis(ax)

    els = header(f"Appendix · {d.label}", f"{d.label}: daily updates")
    els += [Drawn(L, LEGEND_TOP, CW, LEGEND_H,
                  legend_row([("line", SLATE, "Every day"), ("line", BLUE, f"The {window} days after each release used")])),
            Drawn(L, CHART_TOP, CW, CHART_H, draw, pad=(0.85, 0.4, 0.05, 0.1))]
    els += footer(f"Source: {d.source_name}, {d.period}.")
    return Slide(f"{d.label} daily updates", els)


def build_slides(data: list[PlatformData], window: int, before: int, generated: datetime) -> list[Slide]:
    years = sorted({y for d in data for y in d.sel["release"].dt.year.unique()})
    colors = ramp_colors(years)  # same colour per year on every slide
    slides = [title_slide(data, generated)]
    for d in data:
        slides += [yearly_slide(d, window, colors), per_release_slide(d, window), cumulative_slide(d, window, colors)]
    slides.append(method_slide(data, window, before))
    slides += [calendar_slide(d, window) for d in data]
    return slides


# ----------------------------------------------------------------------- output


def write_pdf(slides: list[Slide], path: Path) -> None:
    with plt.rc_context(RC), PdfPages(path) as pdf:
        for s in slides:
            fig = plt.figure(figsize=(W, H))
            render_page(fig, s.elements)
            pdf.savefig(fig, facecolor=BG)
            plt.close(fig)


def write_pptx(slides: list[Slide], path: Path, img_dir: Path) -> None:
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
    from pptx.util import Inches, Pt

    def rgb(c: str) -> RGBColor:
        return RGBColor.from_string(c.lstrip("#"))

    def rounded(slide, left, top, width, height, color, radius):
        shape = MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE
        sh = slide.shapes.add_shape(shape, Inches(left), Inches(top), Inches(width), Inches(height))
        if radius:
            sh.adjustments[0] = radius / min(width, height)
        sh.fill.solid()
        sh.fill.fore_color.rgb = rgb(color)
        sh.line.fill.background()
        sh.shadow.inherit = False
        return sh

    def style_run(run, size, color, bold, font):
        run.font.size, run.font.bold, run.font.name = Pt(size), bold, font
        run.font.color.rgb = rgb(color)

    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(W), Inches(H)
    img_dir.mkdir(exist_ok=True)
    with plt.rc_context(RC):
        for n, s in enumerate(slides, 1):
            slide = prs.slides.add_slide(prs.slide_layouts[6])
            slide.background.fill.solid()
            slide.background.fill.fore_color.rgb = rgb(BG)
            for i, e in enumerate(s.elements):
                if isinstance(e, Drawn):
                    fig = plt.figure(figsize=(e.width, e.height))
                    fig.patch.set_alpha(0)
                    e.draw_into(fig, 0, 0)
                    png = img_dir / f"slide{n:02d}_{i:02d}.png"
                    fig.savefig(png, dpi=220, transparent=True)
                    plt.close(fig)
                    slide.shapes.add_picture(str(png), Inches(e.left), Inches(e.top), Inches(e.width),
                                             Inches(e.height))
                elif isinstance(e, Box):
                    rounded(slide, e.left, e.top, e.width, e.height, e.color, e.radius)
                elif isinstance(e, Pill):
                    tf = rounded(slide, e.left, e.top, e.width, PILL_H, BLUE, 0.07).text_frame
                    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
                    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
                    tf.paragraphs[0].alignment = PP_ALIGN.CENTER
                    style_run(tf.paragraphs[0].add_run(), PILL_PT, WHITE, True, BODY_FONT)
                    tf.paragraphs[0].runs[0].text = e.text.upper()
                elif isinstance(e, Text):
                    tf = slide.shapes.add_textbox(Inches(e.left), Inches(e.top), Inches(e.width),
                                                  Inches(e.height + 0.05)).text_frame
                    tf.word_wrap = True
                    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
                    for j, para_text in enumerate(e.text.split("\n")):
                        para = tf.paragraphs[0] if j == 0 else tf.add_paragraph()
                        para.line_spacing = e.spacing
                        run = para.add_run()
                        run.text = para_text
                        style_run(run, e.size, e.color, e.bold, e.font)
    prs.save(path)


# ----------------------------------------------------------------------- main


def load(platform: Platform, window: int, before: int) -> PlatformData:
    u, events = load_updates(platform)
    r = release_table(u, window, before, platform, events)
    return PlatformData(platform, u, load_active(platform), r[r["selected"]].reset_index(drop=True), len(r))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--before", type=int, default=5,
                    help="days before a release with no other release (default 5)")
    ap.add_argument("--after", type=int, default=10,
                    help="days after a release with no other release; also the days followed (default 10)")
    ap.add_argument("--out", type=Path, default=output_dir("release_updates"),
                    help="parent of the per-run directories (default output/release_updates/)")
    args = ap.parse_args()
    window, before = args.after, args.before
    if window < 5:
        ap.error("--after must be at least 5")
    if before < 0:
        ap.error("--before must be 0 or more")

    started = datetime.now()
    data = [load(PLATFORMS[key], window, before) for key in ("iphone", "android")]
    slides = build_slides(data, window, before, started)
    run_dir = make_run_dir(args.out, started, f"deck_b{before}_a{window}")
    write_pdf(slides, run_dir / "slides.pdf")
    write_pptx(slides, run_dir / "slides.pptx", run_dir / "charts")
    (run_dir / "run.json").write_text(json.dumps({
        "run_at": started.isoformat(timespec="seconds"),
        "options": {"before": before, "after": window},
        "slides": [s.name for s in slides],
        **{d.platform.key: {"releases_detected": d.detected, "releases_selected": len(d.sel),
                            "last_day": f"{d.u.index[-1]:%Y-%m-%d}"} for d in data},
    }, indent=2) + "\n")
    print(f"{len(slides)} slides written to {run_dir}")


if __name__ == "__main__":
    main()
