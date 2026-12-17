# Data Team presentation style

How our decks, posters and charts look, so that every new one matches. The visual reference is the Data Team deck _Traffic October to early December 2026 vs January–September · L'essentiel FR_ (PDF in the repository root). The code that applies this guide is [`lib/analytics/style.py`](../lib/analytics/style.py) (`analytics.style`): use it rather than copying values.

Examples built with it:

- [`analysis/release_updates/release_deck.py`](../analysis/release_updates/release_deck.py): a 16:9 deck, as PDF and PPTX
- [`analysis/release_updates/release_updates.py`](../analysis/release_updates/release_updates.py): a one-page poster, as PNG and PDF

## Principles

- **One message per slide, one chart per slide.** A poster can hold several charts, each with its own title and legend row.
- **Plain, legible, no decoration inside charts.** Show the median or the total, not every series. Individual series may appear thin and faded behind the median.
- **Titles say what is shown, not what to conclude.** Say "iPhone: devices updating per release, and active devices", not "iPhone reach halved in 2025". The presenter tells the story. A deck may use headline titles with numbers instead, as the reference deck does, but use the same kind of title throughout one deck.
- **Every chart has a source line.** Add a note line for caveats.
- **No team names on the output.** Don't write "Data Team" or any other team or author name on slides or posters: not in pills, subtitles or footers.

## Colours

| Name | Hex | Use |
| --- | --- | --- |
| `BG` | `#edf4ff` | Page background, on every slide and poster. Also the halo around lines and the edge around dots |
| `NAVY` | `#07184d` | All main text. The latest period. A reference line (e.g. active devices) |
| `BLUE` | `#2659ff` | Pills. The highlighted series. Numbers in numbered lists |
| `PERI` | `#7ea1ff` | Periwinkle: an earlier period, a secondary series |
| `SLATE` | `#a8b6d3` | The oldest period or baseline. Background series (e.g. "every day"). Axis line |
| `PALE` | `#c9d9ff` | Decorative panels only (title slide) |
| `MUTED` | `#5a6b99` | Secondary text: notes, legend notes, tick labels, captions |
| `GRID` | `#c9d3e8` | Grid lines, divider lines |
| `WHITE` | `#ffffff` | Text on blue. Boxes ("How to read", "Data") |

Use one hue family only: slate to blue to navy, with no orange, green or red. Ordered periods (years, months) follow `RAMP` from oldest to newest: `SLATE`, `PERI`, `BLUE`, `#1739a6`, `NAVY`. Use `ramp_colors(keys)` to spread them, so that the latest period is always navy. Within one deck or poster, a period keeps the same colour on every chart.

Two series that must stay apart but are both "current" are told apart by line style (solid or dashed), not by a new hue. Dashed means an estimate.

The one exception: a chart where many unordered items (websites, apps) must each be told apart, such as every website against the market. There, use `category_styles(keys)`. It gives each item a colour from `CATEGORY` (`BLUE`, `PINK`, `COOL_BLUE`, `PURPLE`, `PERI`, `SLATE`, using the brand accents below), solid for the first six items and dotted (`DOTTED`) for the next six. `NAVY` stays for the total, drawn thicker. Pass the keys in a fixed order (e.g. by name) so that an item keeps its style on every chart of one output. Name each line at its end, after a short key in its colour and line style, with text in `NAVY`; the legend row then only lists the total. Past 12 items, the styles repeat: split the chart instead.

### Corporate brand colours

The L'essentiel brand palette, from the brand sheets [01 Main Colors.png](01%20Main%20Colors.png) and [02 Accents and Supporting Colors.png](02%20Accents%20and%20Supporting%20Colors.png). The palette above is built on the main brand colours. `PERI`, `SLATE`, `PALE`, `MUTED` and `GRID` are lighter or greyer tints of them for charts and text, not brand colours themselves.

**Main colours**

| Brand name | Hex | RGB | CMYK | RAL | Pantone | In `analytics.style` |
| --- | --- | --- | --- | --- | --- | --- |
| Blue | `#2659FF` | 38, 89, 255 | 90, 47, 0, 0 | 5005 | 285C | `BLUE` |
| Mid Blue | `#0D2880` | 13, 40, 128 | 99, 87, 0, 25 | 5013 | 7687 | not used |
| Dark Blue | `#07184D` | 7, 24, 77 | 100, 78, 0, 66 | 5022 | 2768 | `NAVY` |
| Cool Grey | `#EDF4FF` | 237, 244, 255 | 11, 3, 0, 0 | 9003 | 642C | `BG` |

**Breaking news**

| Brand name | Hex | RGB | Pantone |
| --- | --- | --- | --- |
| Red | `#CA0016` | 202, 0, 22 | 3546C |

**Accents**

| Brand name | Hex | RGB | Pantone |
| --- | --- | --- | --- |
| Cool Blue | `#00D0FF` | 0, 208, 255 | 311C |
| Purple | `#7133FF` | 113, 55, 255 | 2726C |
| Pink | `#DB009D` | 219, 0, 157 | 246C |

**Supporting colours** (the brand has not released these yet, so don't use them)

| Brand name | Hex | RGB | Pantone |
| --- | --- | --- | --- |
| Coral | `#F4A4A1` | 244, 164, 161 | 3519C |
| Gold | `#8D7135` | 141, 113, 53 | 7558C |
| Green | `#008566` | 0, 133, 102 | 569C |
| Yellow | `#FFD23E` | 255, 210, 62 | 122C |
| Mauve | `#B685EA` | 182, 133, 234 | 2655C |
| Orange | `#FFA136` | 255, 161, 54 | 1375C |

The Red is for breaking news, and the supporting colours are not part of our chart palette. The accents (Cool Blue, Purple, Pink) are used only to tell unordered items apart (`CATEGORY`, see above). Everything else uses the blue family.

## Fonts

| Use | Font |
| --- | --- |
| Titles, big figures, numbers in numbered lists | **Inter Tight Bold** |
| Everything else | **Inter** Regular, and Bold for emphasis |

The fonts are in [`lib/analytics/fonts/`](../lib/analytics/fonts) (SIL Open Font License), and `style.py` loads them for PDF and PNG output, so nothing needs installing. Google Slides has both fonts. To see them in PowerPoint or Keynote, install the `.ttf` files.

## Numbers and dates

| What | Write | Function |
| --- | --- | --- |
| Counts | `178'732` (apostrophe thousands separator, full value, no "k") | `num()` |
| Changes | `-18,0 %`, `+7,8 %` (decimal comma, explicit sign, one decimal, no-break space before %) | `pct()` |
| Shares | `24,6 %` |  |
| Periods | `1 Dec 2021 – 5 Dec 2026` (en dash with spaces), `December 2026` on title slides |  |
| Day 0 | the first day of a rollout. Say so in a note when a chart uses days since an event |  |

## Slide layout (16:9)

A slide is 13.333 × 7.5 in (960 × 540 pt). All positions below are measured from the top-left corner, in inches, with points in brackets for building slides by hand.

| Element | Left | Top | Size and style |
| --- | --- | --- | --- |
| Margin | 0.8 (58 pt) |  | the same on the right |
| Pill | 0.8 | 0.6 (43 pt) | height 0.36 in (26 pt), corner radius 0.07 in, `BLUE`; text Inter Bold 10.5 pt white CAPITALS, 0.22 in padding each side |
| Title | 0.8 | 1.1 (79 pt) | Inter Tight Bold 26 pt `NAVY`, one line (two at most) |
| Legend row | 0.8 | 1.82 (131 pt) | 12 pt: keys and labels in `NAVY`, then a note in bold `MUTED` |
| Chart area | 0.8 | 2.3 (166 pt) | full width, 4.15 in (299 pt) high |
| Note | 0.8 | 6.55 (472 pt) | Inter 9.5 pt `MUTED`: caveats, how many items were used |
| Source | 0.8 | 6.95 (500 pt) | Inter 9.5 pt `NAVY`: `Source: <tool> "<metric>", <period>.` |

Pill text is `SECTION · TOPIC`, with a middle dot, e.g. `IPHONE · BY YEAR` or `APPENDIX · METHOD`. Slides have no page numbers or logos, except the wordmark on the title slide.

### Slide types

- **Title slide:**
  - left: pill `<AREA>`, e.g. `APP ANALYTICS` (top 1.35); title in Inter Tight Bold 44 pt over two lines (top 2.0); subtitle lines in 14 pt (top 4.55): subject and period; the wordmark _L'essentiel_ in Inter Tight Bold 20 pt (top 6.25).
  - right: three slanted panels (white, `PALE`, `BLUE`). The blue one holds one key figure (Inter Tight Bold 28 pt, white) with a 10 pt white caption.
- **Key figures and chart:**
  - left column, 3.6 in wide: up to three figures, each a number in Inter Tight Bold 34 pt, a 12 pt caption and a 12 pt bold detail line, stacked 1.38 in apart, coloured `NAVY`, `BLUE`, `PERI` from the most to the least important.
  - right, from 4.9 in: the chart.
- **Full-width chart:** pill, title, legend row, chart, note, source.
- **Method or summary:**
  - left: numbered items, numbers in Inter Tight Bold 24 pt `BLUE`, text in 13 pt, 6.3 in wide.
  - right: a white box (corner radius 0.08 in) titled _Data_ or _How to read_, with `–` bullet lines in 11.5 pt.
- **Appendix:** the same layouts, with an `APPENDIX · …` pill. Put the method and the raw daily data here.

## Poster layout

A poster is one tall page, 13.333 in wide (as wide as a slide, so type reads the same), as high as its content needs. It uses the same margins, colours and fonts as a slide.

- **Header:**
  - pill `<AREA> · <SUBJECT>`, e.g. `APP ANALYTICS · IPHONE`, then a title in Inter Tight Bold 30 pt;
  - an intro paragraph in Inter 13 pt (what is measured and what was kept);
  - a row of key figures: a muted bold label, then for each period a colour square, the period, the value in Inter Tight Bold 28 pt and a 10.5 pt muted caption.
- **Panels:** a title in Inter Tight Bold 16 pt, a legend row in 11 pt 0.42 in below it, and the chart 0.85 in below the title. Leave 0.45 in between panels. Side-by-side panels have a 0.5 in gutter and may share one legend row.
- **Footer:**
  - a `GRID` divider line, then source lines in 9.5 pt `NAVY`;
  - right-aligned in 9.5 pt `MUTED`: `Generated <date time>`.

## Charts

`style_chart(ax)` and `calendar_axis(ax)` apply these rules:

- Transparent background, so the page colour shows through. No frame: only a bottom axis line in `SLATE`.
- Horizontal grid lines only, in `GRID` at 0.8 pt. On time axes, add a vertical grid line at each year.
- Tick labels in Inter 11 pt `MUTED`, with no tick marks on the value axis. Value ticks are written in full, as `50'000`.
- Time axes: the year as a labelled tick, months as small unlabelled ticks.
- Axis titles only when the unit isn't obvious (e.g. "Days since release"), in 11 pt `MUTED`.

| Mark | Style |
| --- | --- |
| Main lines | 2.2–3 pt, round caps. A median over faded series gets a 5.5 pt halo in `BG` |
| Individual series behind a median | 0.7 pt, 35 % opacity, in their period's colour |
| Dots | about 7 pt, with a 1.3 pt edge in `BG` |
| Bars | 0.64 wide, no outline, value on top in Inter Bold 12 pt `NAVY` |
| Direct labels | the value at the end of a line, in Inter Bold 11.5 pt `NAVY`, with a dot on the end point. Use `end_label()`, and `spread()` to keep stacked labels apart |
| Annotations | 10 pt `MUTED` with a thin `SLATE` leader line, only for anomalies a viewer would ask about |
| Legend | never inside the chart: use the legend row above it (`legend_row()`), with keys `square` (bars, periods), `line`, `dashed` (estimates) and `dot` (points) |

Prefer labelling values directly on the chart over making the viewer read them off an axis.

## Outputs

| Output | Use | How |
| --- | --- | --- |
| PDF | sharing and printing | vector, fonts embedded (`pdf.fonttype` 42, set in `RC`) |
| PPTX | Google Slides, PowerPoint, Keynote | text, pills and boxes as editable shapes; charts and legend rows as transparent PNG at 220 dpi |
| PNG | posters, for quick viewing | 160 dpi, `BG` background |

To get a deck into Google Slides, upload the PPTX to Drive, or use _File > Import slides_ in an existing deck. Every run writes to its own directory under `output/<analysis>/` (`analytics.outputs`), with a `run.json` recording the options.

## Building a new deck or poster

Put the script in its own directory under `analysis/` (see [`analysis/README.md`](../analysis/README.md)), import the style with `from analytics.style import ...`, and lay out each page as a list of elements placed in inches from its top-left corner, and draw them with `render_page`. Each chart is a `Drawn` region whose `draw(ax, width, height)` function receives axes already placed inside its padding:

```python
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from analytics.style import BG, BLUE, RC, TITLE_FONT, Drawn, Pill, Text, legend_row, render_page, style_chart

def chart(ax, w, h):
    style_chart(ax)
    ax.bar(["2025", "2026"], [117668, 96450], color=BLUE)

page = [
    Pill("iPhone · By year", 0.8, 0.6),
    Text("iPhone: devices updating per release, by year", 0.8, 1.1, 11.73, 26, bold=True, font=TITLE_FONT),
    Drawn(0.8, 1.82, 11.73, 0.32, legend_row([], "Median per release")),
    Drawn(0.8, 2.3, 11.73, 4.15, chart, pad=(0.85, 0.4, 0.05, 0.1)),  # pad: room for tick labels
    Text('Source: App Store Connect "Updates", 1 Dec 2021 – 5 Dec 2026.', 0.8, 6.95, 11.73, 9.5),
]
with plt.rc_context(RC):
    fig = plt.figure(figsize=(13.333, 7.5))
    render_page(fig, page)
    fig.savefig("slide.pdf", facecolor=BG)
```

For a deck, reuse the helpers in `release_deck.py` (`header`, `footer`, `write_pdf`, `write_pptx`), or move them into `analytics/style.py` once a second deck needs them. Change the style in `lib/analytics/style.py` and in this guide together.

## Checklist

- [ ] Pale blue background, a pill and a navy Inter Tight title on every slide or panel
- [ ] One chart per slide; no legend box inside a chart
- [ ] Colours only from the palette; periods from slate (oldest) to navy (latest), the same on every chart; accents only for unordered items (`category_styles`)
- [ ] Numbers as `1'234` and `-1,2 %`; dates with an en dash
- [ ] A source line on every slide; caveats in the note line
- [ ] No "Data Team" or other team or author name anywhere on the output
- [ ] Text at least 9.5 pt (notes), 11 pt (charts), 26 pt (slide titles)
- [ ] Titles all describe the chart, or all state findings, but don't mix the two in one deck
- [ ] Checked by eye: render the PDF pages and look for overlaps and wrapped labels before sharing
