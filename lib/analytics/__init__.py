"""Shared code of the analyses in analysis/, installed editable in .venv (pip install -e lib/).

    analytics.paths           ROOT, DATA, EXPORTS, OUTPUT
    analytics.outputs         make_run_dir: a new directory per run under output/<analysis>/
    analytics.style           the presentation style (docs/style-guide.md)
    analytics.sources.asc     App Store Connect API reports, data/appstore-connect/ (sync/appstore-connect)
    analytics.sources.gemius  Gemius audience data, data/gemius/ (sync/gemius)

Import from scripts and notebooks alike, wherever they run from:

    from analytics.paths import EXPORTS
    from analytics.outputs import make_run_dir, output_dir
    from analytics.sources import asc, gemius
    from analytics.style import NAVY, num, pct, render_page
"""
