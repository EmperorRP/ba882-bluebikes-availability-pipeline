from datetime import datetime
from pathlib import Path

import pytest
import streamlit as st
from streamlit.testing.v1 import AppTest

from dockcast import data

APP = str(Path(__file__).resolve().parents[1] / "streamlit_app.py")


@pytest.fixture(autouse=True)
def fresh_cache(monkeypatch):
    monkeypatch.delenv("DOCKCAST_STALE_HOURS", raising=False)
    monkeypatch.setattr(data, "adc_available", lambda: True)  # tests fake the BigQuery client
    st.cache_data.clear()
    st.cache_resource.clear()
    yield
    st.cache_data.clear()
    st.cache_resource.clear()


def run(monkeypatch, source):
    monkeypatch.setenv("DOCKCAST_SOURCE", source)
    at = AppTest.from_file(APP, default_timeout=60).run()
    assert not at.exception
    return at


def hud_page(at):
    frames = at.get("iframe")
    assert len(frames) == 1
    return frames[0].proto.srcdoc


def fail(*args, **kwargs):
    raise RuntimeError("Your default credentials were not found.")


def test_sample_mode_shows_the_hud_without_warnings(monkeypatch):
    monkeypatch.setattr(data, "query_latest", fail)
    at = run(monkeypatch, "sample")
    assert not at.warning and not at.error
    assert "Tremont St at Hamilton Pl" in hud_page(at)
    assert "offline copy" in at.caption[0].value


def test_auto_mode_falls_back_to_the_offline_copy(monkeypatch):
    monkeypatch.setattr(data, "query_latest", fail)
    at = run(monkeypatch, "auto")
    assert "Could not read BigQuery" in at.warning[0].value
    assert "default credentials" in at.warning[0].value
    assert "Tremont St at Hamilton Pl" in hud_page(at)


def test_bigquery_mode_stops_with_an_error(monkeypatch):
    monkeypatch.setattr(data, "query_latest", fail)
    at = run(monkeypatch, "bigquery")
    assert "Could not read BigQuery" in at.error[0].value
    assert not at.get("iframe")


def test_bigquery_rows_reach_the_hud(monkeypatch):
    target = datetime(2026, 11, 9, 18, 50)
    rows = [
        {
            "horizon_minutes": 60, "station_id": "x", "station_name": "Kendall T", "latitude": 42.36243,
            "longitude": -71.08495, "capacity": 23, "prob_has_bike": 0.85, "at_risk": False,
            "at_risk_threshold": 0.28, "bikes_available_at_forecast": 2, "docks_available_at_forecast": 21,
            "forecast_made_at_local": datetime(2026, 11, 9, 17, 50), "forecast_for_local": target,
            "published_at_utc": "2026-11-17T14:02:00+00:00",
        }
    ]
    monkeypatch.setattr(data, "query_latest", lambda *a, **k: rows)
    at = run(monkeypatch, "auto")
    assert not at.warning
    page = hud_page(at)
    assert '"Kendall T"' in page and '"Cambridge"' in page
    assert "BigQuery" in at.caption[0].value and "1 station" in at.caption[0].value


def test_stale_forecasts_get_a_warning(monkeypatch):
    rows = [
        {
            "horizon_minutes": 60, "station_id": "x", "station_name": "Kendall T", "latitude": 42.36243,
            "longitude": -71.08495, "capacity": 23, "prob_has_bike": 0.85, "at_risk": False,
            "at_risk_threshold": 0.28, "bikes_available_at_forecast": 2, "docks_available_at_forecast": 21,
            "forecast_made_at_local": datetime(2026, 11, 9, 17, 50), "forecast_for_local": datetime(2026, 11, 9, 18, 50),
            "published_at_utc": "2026-11-17T14:02:00+00:00",
        }
    ]
    monkeypatch.setattr(data, "query_latest", lambda *a, **k: rows)
    monkeypatch.setenv("DOCKCAST_STALE_HOURS", "24")
    at = run(monkeypatch, "auto")
    assert "were published" in at.warning[0].value
    assert hud_page(at)


def test_hosted_secrets_become_the_bigquery_credentials(monkeypatch):
    from google.oauth2 import service_account

    seen = {}

    def fake_query(table=None, project=None, credentials=None):
        seen["credentials"] = credentials
        return []

    monkeypatch.setattr(data, "query_latest", fake_query)
    monkeypatch.setattr(service_account.Credentials, "from_service_account_info", lambda info: ("sa", info["client_email"]))
    monkeypatch.setenv("DOCKCAST_SOURCE", "auto")
    at = AppTest.from_file(APP, default_timeout=60)
    at.secrets["gcp_service_account"] = {"type": "service_account", "client_email": "dockcast-reader@example.iam.gserviceaccount.com"}
    at.run()
    assert not at.exception
    assert seen["credentials"] == ("sa", "dockcast-reader@example.iam.gserviceaccount.com")
    # An empty result is reported, and the offline copy is shown instead.
    assert "no rows with is_latest_forecast" in at.warning[0].value


def test_missing_credentials_fail_fast_without_calling_bigquery(monkeypatch):
    monkeypatch.setattr(data, "adc_available", lambda: False)
    monkeypatch.setattr(data, "query_latest", fail)
    at = run(monkeypatch, "auto")
    assert "no BigQuery credentials" in at.warning[0].value
    assert "Tremont St at Hamilton Pl" in hud_page(at)
