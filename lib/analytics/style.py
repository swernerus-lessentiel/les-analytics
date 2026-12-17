"""Data Team presentation style, for decks and posters made with matplotlib.

The look of the Data Team Google Slides decks (e.g. "Traffic October to early
December 2026 vs January–September"): pale blue page, a blue pill above each
title, Inter Tight titles and Inter text, a slate-to-navy blue palette, numbers
as 1'234 and -1,2 %. See docs/style-guide.md for the rules.

A page is a list of elements placed in inches from its top-left corner: Text,
Pill, Box (rounded rectangle) and Drawn (a region drawn by matplotlib, such as
a chart or a legend row). render_page() draws them into a matplotlib figure
(for PDF and PNG); release_deck.py also writes them to PPTX as editable shapes.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import matplotlib.dates as mdates
from matplotlib import font_manager
from matplotlib.axes import Axes
from matplotlib.figure import Figure
from matplotlib.patches import FancyBboxPatch, Rectangle
from matplotlib.textpath import TextToPath
from matplotlib.ticker import FuncFormatter

# ------------------------------------------------------------------------ fonts

# Inter and Inter Tight (SIL Open Font License, lib/analytics/fonts/OFL.txt), loaded from
# the repository: nothing to install for PDF and PNG. Google Slides has both fonts.
for _f in (Path(__file__).resolve().parent / "fonts").glob("*.ttf"):
    font_manager.fontManager.addfont(str(_f))
BODY_FONT, TITLE_FONT = "Inter", "Inter Tight"

# ----------------------------------------------------------------------- colours

BG = "#edf4ff"  # page background
NAVY = "#07184d"  # text; the latest period
BLUE = "#2659ff"  # pills, the highlighted series
PERI = "#7ea1ff"  # periwinkle
SLATE = "#a8b6d3"  # baseline, the oldest period, background series
PALE = "#c9d9ff"
MUTED = "#5a6b99"  # secondary text, notes, tick labels
GRID = "#c9d3e8"
WHITE = "#ffffff"
RAMP = [SLATE, PERI, BLUE, "#1739a6", NAVY]  # ordered periods, oldest to newest

# Brand accents (docs/style-guide.md, "Corporate brand colours"), only for telling apart items
# that have no order, such as websites on one chart. CATEGORY is ordered so that neighbours differ most.
COOL_BLUE = "#00d0ff"
PURPLE = "#7133ff"
PINK = "#db009d"
CATEGORY = [BLUE, PINK, COOL_BLUE, PURPLE, PERI, SLATE]  # no NAVY: it marks the total
DOTTED = (0, (0.1, 2.2))  # with round caps and lw >= 1.8: a row of dots

# ------------------------------------------------------------------------ sizes

PILL_H, PILL_PT = 0.36, 10.5  # inches, points
LEGEND_PT = 12
TICK_PT = 11
LABEL_PT = 11.5  # direct labels on charts (end of line, top of bar)

# ------------------------------------------------------------------- formatting


def num(v: float) -> str:
    """1'234'567"""
    return f"{round(v):,}".replace(",", "'")


def pct(v: float) -> str:
    """A ratio as -12,3 % or +4,5 % (no-break space before %, so the two never wrap apart)."""
    return f"{v * 100:+.1f}".replace(".", ",") + "\u00a0%"


def ramp_colors(keys: list) -> dict:
    """Ordered keys (e.g. years, oldest first) to RAMP colours, spread evenly, newest in navy."""
    if len(keys) == 1:
        return {keys[0]: NAVY}
    last = len(RAMP) - 1
    return {key: RAMP[round(i * last / (len(keys) - 1))] for i, key in enumerate(keys)}


def category_styles(keys: list) -> dict:
    """Unordered keys (e.g. website names) to (colour, linestyle): CATEGORY solid, then CATEGORY dotted
    (12 distinct styles; past 12 they repeat).

    Pass every key the output can show, in a fixed order, so that an item keeps its style on every chart.
    """
    n = len(CATEGORY)
    return {key: (CATEGORY[i % n], "-" if (i // n) % 2 == 0 else DOTTED) for i, key in enumerate(keys)}


_t2p = TextToPath()


def text_width(s: str, size: float, bold: bool = False, font: str = BODY_FONT) -> float:
    """Width of one line of text, in inches."""
    prop = font_manager.FontProperties(family=font, weight="bold" if bold else "normal", size=size)
    return _t2p.get_text_width_height_descent(s, prop, ismath=False)[0] / 72


# --------------------------------------------------------------------- elements


@dataclass
class Text:
    text: str
    left: float
    top: float
    width: float
    size: float
    color: str = NAVY
    bold: bool = False
    font: str = BODY_FONT
    spacing: float = 1.25  # line height, in multiples of the font size
    align: str = "left"  # or "right"

    def lines(self) -> list[str]:
        """Greedy word wrap to the box width; explicit newlines are kept."""
        out = []
        for para in self.text.split("\n"):
            line = ""
            for word in para.split(" "):
                trial = f"{line} {word}" if line else word
                if line and text_width(trial, self.size, self.bold, self.font) > self.width:
                    out.append(line)
                    line = word
                else:
                    line = trial
            out.append(line)
        return out

    @property
    def height(self) -> float:
        return len(self.lines()) * self.size * self.spacing / 72


@dataclass
class Pill:
    """Section label: white bold capitals on a blue rounded rectangle."""
    text: str
    left: float
    top: float

    @property
    def width(self) -> float:
        return text_width(self.text.upper(), PILL_PT, bold=True) + 0.44


@dataclass
class Box:
    left: float
    top: float
    width: float
    height: float
    color: str = WHITE
    radius: float = 0.08  # corner radius in inches; 0 for a plain rectangle or a rule


@dataclass
class Drawn:
    """A region drawn by matplotlib: draw(ax, width, height) with the axes' size in inches.

    pad = (left, bottom, right, top) inches between the region and the axes, for tick labels.
    """
    left: float
    top: float
    width: float
    height: float
    draw: Callable[[Axes, float, float], None]
    pad: tuple[float, float, float, float] = (0, 0, 0, 0)

    def axes_rect(self, fig_w: float, fig_h: float, left: float, top: float) -> list[float]:
        """Axes position as figure fractions, with the region placed at (left, top) in a fig_w x fig_h figure."""
        pl, pb, pr, pt = self.pad
        return [(left + pl) / fig_w, (fig_h - top - self.height + pb) / fig_h,
                (self.width - pl - pr) / fig_w, (self.height - pb - pt) / fig_h]

    def draw_into(self, fig: Figure, left: float, top: float) -> None:
        fw, fh = fig.get_size_inches()
        ax = fig.add_axes(self.axes_rect(fw, fh, left, top))
        ax.set_facecolor("none")
        self.draw(ax, self.width - self.pad[0] - self.pad[2], self.height - self.pad[1] - self.pad[3])


# ------------------------------------------------------------------ chart parts


def style_chart(ax: Axes) -> None:
    """Horizontal grid, bottom axis only, muted tick labels, 1'234 numbers on y."""
    ax.set_facecolor("none")
    ax.spines[["top", "right", "left"]].set_visible(False)
    ax.spines["bottom"].set_color(SLATE)
    ax.grid(axis="y", color=GRID, lw=0.8)
    ax.set_axisbelow(True)
    ax.tick_params(axis="both", colors=MUTED, labelsize=TICK_PT, length=0, pad=6)
    ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: num(v)))


def calendar_axis(ax: Axes) -> None:
    """Years as labelled ticks with a grid line, months as small ticks."""
    ax.xaxis.set_major_locator(mdates.YearLocator())
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%Y"))
    ax.xaxis.set_minor_locator(mdates.MonthLocator())
    ax.tick_params(axis="x", which="major", length=6, color=SLATE)
    ax.tick_params(axis="x", which="minor", length=3, color=SLATE)
    ax.grid(axis="x", which="major", color=GRID, lw=0.8)


def legend_row(items: list[tuple[str, str, str]], note: str = "",
               size: float = LEGEND_PT) -> Callable[[Axes, float, float], None]:
    """A row of (kind, colour, label) keys then a muted bold note; kind is square, line, dashed or dot."""
    def draw(ax: Axes, w: float, h: float) -> None:
        ax.set_xlim(0, w)
        ax.set_ylim(0, h)
        ax.axis("off")
        x, y = 0.0, h / 2
        for kind, color, label in items:
            if kind == "square":
                ax.add_patch(Rectangle((x, y - 0.065), 0.13, 0.13, color=color, lw=0))
                x += 0.13
            else:
                ls = (0, (3, 1.6)) if kind == "dashed" else "-"
                ax.plot([x, x + 0.32], [y, y], color=color, lw=2.2, ls=ls, solid_capstyle="round")
                if kind == "dot":
                    ax.plot(x + 0.16, y, "o", ms=7, color=color, mec=BG, mew=1.2)
                x += 0.32
            ax.text(x + 0.08, y, label, fontsize=size, color=NAVY, va="center", family=BODY_FONT)
            x += 0.08 + text_width(label, size) + 0.3
        if note:
            ax.text(x + 0.05 if items else 0, y, note, fontsize=size, color=MUTED, va="center", fontweight="bold")
    return draw


def end_label(ax: Axes, x, y: float, color: str, text: str) -> None:
    """Dot at the end of a line, with its value to the right."""
    ax.plot(x, y, "o", ms=7, color=color, mec=BG, mew=1.8, zorder=4, clip_on=False)
    ax.annotate(text, (x, y), xytext=(9, 0), textcoords="offset points", va="center",
                fontsize=LABEL_PT, fontweight="bold", color=NAVY, annotation_clip=False)


def spread(values: list[float], gap: float, lo: float, hi: float) -> list[float]:
    """Label positions near `values` (sorted ascending), at least `gap` apart, kept within [lo, hi]."""
    pos: list[float] = []
    for v in values:
        pos.append(v if not pos else max(v, pos[-1] + gap))
    overflow = pos[-1] - hi if pos else 0
    if overflow > 0:  # push the stack back down, keeping the gaps
        pos = [p - overflow for p in pos]
        for i in range(len(pos) - 2, -1, -1):
            pos[i] = min(pos[i], pos[i + 1] - gap)
    return [max(p, lo) for p in pos]


# ----------------------------------------------------------------------- render

RC = {
    "font.family": "sans-serif", "font.sans-serif": [BODY_FONT, "DejaVu Sans"], "font.size": TICK_PT,
    "text.color": NAVY, "lines.solid_capstyle": "round", "lines.solid_joinstyle": "round",
    "pdf.fonttype": 42,  # TrueType: text stays selectable and editable
}


def render_page(fig: Figure, elements: list) -> None:
    """Draw elements into fig, whose size in inches is the page size. Use inside plt.rc_context(RC)."""
    w, h = fig.get_size_inches()
    fig.set_facecolor(BG)
    inch = fig.dpi_scale_trans  # x, y in inches from the bottom-left corner
    for e in elements:
        if isinstance(e, Drawn):
            e.draw_into(fig, e.left, e.top)
        elif isinstance(e, Box):
            style = f"round,pad=0,rounding_size={e.radius}" if e.radius else "square,pad=0"
            fig.patches.append(FancyBboxPatch((e.left, h - e.top - e.height), e.width, e.height, boxstyle=style,
                                              fc=e.color, lw=0, transform=inch, figure=fig))
        elif isinstance(e, Pill):
            fig.patches.append(FancyBboxPatch((e.left, h - e.top - PILL_H), e.width, PILL_H,
                                              boxstyle="round,pad=0,rounding_size=0.07", fc=BLUE, lw=0,
                                              transform=inch, figure=fig))
            # Capitals only: centre the cap height, not the line box (which includes the descender).
            cap = _t2p.get_text_width_height_descent("H", font_manager.FontProperties(
                family=BODY_FONT, weight="bold", size=PILL_PT), ismath=False)[1] / 72
            fig.text(e.left + e.width / 2, h - e.top - PILL_H / 2 - cap / 2, e.text.upper(), transform=inch,
                     ha="center", va="baseline", fontsize=PILL_PT, fontweight="bold", color=WHITE,
                     family=BODY_FONT)
        elif isinstance(e, Text):
            x = e.left + e.width if e.align == "right" else e.left
            fig.text(x, h - e.top, "\n".join(e.lines()), transform=inch, va="top", ha=e.align,
                     multialignment=e.align, fontsize=e.size, color=e.color, family=e.font,
                     fontweight="bold" if e.bold else "normal", linespacing=e.spacing)
