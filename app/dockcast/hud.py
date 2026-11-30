"""Assemble the Dockcast Tactical HUD into one self-contained HTML document.

Everything the page needs is inlined: fonts, styles, the Preact + htm runtime,
the base map and the forecast payload. The page makes no network requests, so it
works inside Streamlit's sandboxed iframe and offline.
"""

from __future__ import annotations

import base64
import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping

STATIC_DIR = Path(__file__).parent / "static"

FONTS = (
    ("Barlow Condensed", 500, "barlow-condensed-latin-500-normal.woff2"),
    ("Barlow Condensed", 600, "barlow-condensed-latin-600-normal.woff2"),
    ("Barlow Condensed", 700, "barlow-condensed-latin-700-normal.woff2"),
    ("Barlow Condensed", 800, "barlow-condensed-latin-800-normal.woff2"),
    ("Share Tech Mono", 400, "share-tech-mono-latin-400-normal.woff2"),
)

SCRIPTS = ("vendor/htm-preact-standalone.umd.js", "tactical.js")


def script_json(value: Any) -> str:
    """JSON that is safe inside an inline <script>: no '<', '>' or '&' survive."""
    text = json.dumps(value, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    return text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


@lru_cache(maxsize=None)
def _text(name: str) -> str:
    text = (STATIC_DIR / name).read_text(encoding="utf-8")
    if name.endswith(".js") and "</script" in text.lower():
        raise ValueError(f"{name} contains a closing script tag and cannot be inlined")
    return text


@lru_cache(maxsize=1)
def font_css() -> str:
    rules = []
    for family, weight, file in FONTS:
        data = base64.b64encode((STATIC_DIR / "fonts" / file).read_bytes()).decode("ascii")
        rules.append(
            f"@font-face{{font-family:'{family}';font-style:normal;font-weight:{weight};"
            f"font-display:block;src:url(data:font/woff2;base64,{data}) format('woff2')}}"
        )
    return "\n".join(rules)


def build_html(payload: Mapping[str, Any], base_map: Mapping[str, Any] | None) -> str:
    """The HUD page for one forecast payload (see dockcast.data.build_payload)."""
    scripts = "\n".join(f"<script>\n{_text(name)}\n</script>" for name in SCRIPTS)
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dockcast</title>
<style>
{font_css()}
</style>
<style>
{_text("tactical.css")}
</style>
</head>
<body>
<div id="app"></div>
<script>
window.DOCKCAST_DATA = {script_json(payload)};
window.DOCKCAST_MAP = {script_json(base_map)};
</script>
{scripts}
</body>
</html>
"""
