"""Dockcast: Bluebikes availability forecasts on a tactical map (APP-01).

Run from app/:  streamlit run streamlit_app.py

DOCKCAST_SOURCE picks the data:
    auto      BigQuery; if it cannot be read, the offline copy with a warning (default)
    bigquery  BigQuery only; stop with an error if it cannot be read
    sample    the offline copy in app/sample_data/ (no Google Cloud access needed)

BigQuery credentials: a [gcp_service_account] section in Streamlit secrets when hosted
(Streamlit Community Cloud), otherwise Application Default Credentials (gcloud login).
"""

from __future__ import annotations

import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import streamlit as st

sys.path.insert(0, str(Path(__file__).resolve().parent))

from dockcast import data, hud  # noqa: E402

SOURCES = ("auto", "bigquery", "sample")
CACHE_SECONDS = 600
HUD_HEIGHT = 860  # used only if the page style below cannot size the frame to the window
MAP_CREDIT = "map: City of Boston, Cambridge GIS, US Census"

st.set_page_config(page_title="Dockcast", page_icon="🚲", layout="wide", initial_sidebar_state="collapsed")


def secret_credentials() -> Any:
    """Service-account credentials from Streamlit secrets, or None to use ADC.

    Not cached, so secrets added to a running app take effect on the next rerun.
    """
    try:
        info = dict(st.secrets["gcp_service_account"])
    except Exception:  # no secrets file or no such section
        return None
    from google.oauth2 import service_account

    return service_account.Credentials.from_service_account_info(info)


@st.cache_data(ttl=CACHE_SECONDS, show_spinner=False)
def bigquery_payload(table: str) -> dict[str, Any]:
    credentials = secret_credentials()
    if credentials is None and not data.adc_available():
        raise RuntimeError(
            "no BigQuery credentials: add [gcp_service_account] to the app's secrets, "
            "or sign in with gcloud auth application-default login"
        )
    payload = data.load_bigquery_payload(table, credentials=credentials)
    if not payload["rows"]:
        raise ValueError(f"no rows with is_latest_forecast in {table}")
    return payload


@st.cache_data(show_spinner=False)
def sample_payload() -> dict[str, Any]:
    return data.load_sample_payload()


@st.cache_data(show_spinner=False)
def base_map() -> dict[str, Any]:
    return data.load_base_map()


def short_error(exc: Exception) -> str:
    lines = str(exc).strip().splitlines()
    text = f"{type(exc).__name__}: {lines[0]}" if lines else type(exc).__name__
    return text if len(text) <= 120 else text[:117].rstrip() + "..."


def load(source: str) -> tuple[dict[str, Any] | None, str | None]:
    """Return (payload, problem); problem says why BigQuery could not be read."""
    if source == "sample":
        return sample_payload(), None
    table = data.table_name()
    try:
        with st.spinner(f"Reading the latest forecasts from {table}..."):
            return bigquery_payload(table), None
    except Exception as exc:  # credentials, permissions, network or an empty table
        problem = short_error(exc)
    return (None if source == "bigquery" else sample_payload()), problem


def boston_time(stamp: str | None) -> str:
    if not stamp:
        return "unknown"
    t = datetime.fromisoformat(stamp)
    return f"{t:%b} {t.day}, {t.hour % 12 or 12}:{t:%M} {'AM' if t.hour < 12 else 'PM'}"


def hours_since(stamp: str | None) -> float | None:
    if not stamp:
        return None
    published = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    if published.tzinfo is None:
        published = published.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - published).total_seconds() / 3600


def stale_hours() -> float | None:
    try:
        return float(os.environ["DOCKCAST_STALE_HOURS"])
    except (KeyError, ValueError):
        return None


def page_style(offset_rem: float) -> None:
    """Let the HUD fill the window: no Streamlit header or padding around the frame."""
    st.html(
        f"""<style>
header[data-testid="stHeader"] {{ display: none; }}
[data-testid="stMainBlockContainer"] {{ padding: 0 0.75rem !important; max-width: 100% !important; }}
[data-testid="stMainBlockContainer"] [data-testid="stVerticalBlock"] {{ gap: 0.4rem; }}
[data-testid="stElementContainer"]:has(> iframe[data-testid="stIFrame"]) {{
  height: calc(100vh - {offset_rem}rem) !important; flex: 0 0 calc(100vh - {offset_rem}rem) !important;
}}
iframe[data-testid="stIFrame"] {{ display: block; height: calc(100vh - {offset_rem}rem) !important; }}
[data-testid="stMainBlockContainer"] [data-testid="stCaptionContainer"] p {{
  margin: 0; font-size: 0.75rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}}
</style>"""
    )


def show_hud(page: str) -> None:
    if hasattr(st, "iframe"):
        st.iframe(page, height=HUD_HEIGHT, alt="Dockcast bike availability forecast map")
    else:  # Streamlit releases before st.iframe
        import streamlit.components.v1 as components

        components.html(page, height=HUD_HEIGHT)


def footer(payload: dict[str, Any], geo: dict[str, Any]) -> None:
    meta = payload.get("meta", {})
    if meta.get("source") == "bigquery":
        origin = "BigQuery " + str(meta.get("table", data.table_name())).split(".", 1)[-1]
    else:
        origin = "offline copy in app/sample_data"
    count = meta.get("stations", len(payload.get("rows", [])))
    parts = [
        origin,
        f"now {boston_time(payload.get('made'))}",
        f"forecast for {boston_time(payload.get('target'))} Boston time",
        f"{count} station{'' if count == 1 else 's'}",
    ]
    if meta.get("published_at_utc"):
        parts.append(f"published {meta['published_at_utc'][:16].replace('T', ' ')} UTC")
    parts.append(MAP_CREDIT)
    left, right = st.columns([14, 1], vertical_alignment="center")
    left.caption(" · ".join(parts), help=f"Base map: {geo.get('source', 'bundled with the app')}.")
    if right.button("Reload", type="tertiary", help="Read the forecasts again"):
        st.cache_data.clear()
        st.rerun()


def main() -> None:
    source = os.environ.get("DOCKCAST_SOURCE", "auto").strip().lower()
    if source not in SOURCES:
        st.error(f"DOCKCAST_SOURCE must be one of {', '.join(SOURCES)}; got {source!r}.")
        st.stop()

    payload, problem = load(source)
    if payload is None:
        st.error(
            f"Could not read BigQuery ({problem}). Sign in with "
            "`gcloud auth application-default login`, or run with DOCKCAST_SOURCE=sample."
        )
        st.stop()

    notices = []
    if problem:
        notices.append(f"Could not read BigQuery ({problem}). Showing the offline copy in app/sample_data/.")
    stale_after = stale_hours()
    age = hours_since(payload.get("meta", {}).get("published_at_utc"))
    if stale_after is not None and age is not None and age > stale_after:
        notices.append(f"These forecasts were published {age:.0f} hours ago.")

    page_style(offset_rem=3.0 + 5.4 * len(notices))
    for notice in notices:
        st.warning(notice, icon=":material/warning:")
    geo = base_map()
    show_hud(hud.build_html(payload, geo))
    footer(payload, geo)


main()
