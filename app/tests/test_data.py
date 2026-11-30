import math
from datetime import datetime, timezone

import pytest

from dockcast import data


def record(station, horizon, prob, *, at_risk=False, bikes=None, free=None, made, target, **extra):
    row = {
        "horizon_minutes": horizon,
        "station_id": station,
        "station_name": f"Station {station}",
        "latitude": 42.3601,
        "longitude": -71.0589,
        "capacity": 19,
        "prob_has_bike": prob,
        "at_risk": at_risk,
        "at_risk_threshold": {60: 0.28, 180: 0.24, 360: 0.23, 1440: 0.36}[horizon],
        "bikes_available_at_forecast": bikes,
        "docks_available_at_forecast": free,
        "forecast_made_at_local": made,
        "forecast_for_local": target,
        "published_at_utc": datetime(2026, 11, 17, 14, 2, tzinfo=timezone.utc),
    }
    row.update(extra)
    return row


def latest_records():
    target = datetime(2026, 11, 9, 18, 50, 12)
    made = {60: datetime(2026, 11, 9, 17, 50, 9), 180: datetime(2026, 11, 9, 15, 50), 360: datetime(2026, 11, 9, 12, 50), 1440: datetime(2026, 11, 8, 18, 50)}
    return [
        record("a", 60, 0.731, bikes=1, free=17, made=made[60], target=target),
        record("a", 180, 0.69, at_risk=True, bikes=4, free=14, made=made[180], target=target),
        record("a", 360, 0.68, at_risk=True, bikes=6, free=12, made=made[360], target=target),
        record("a", 1440, 0.444, at_risk=True, bikes=9, free=9, made=made[1440], target=target),
        record("b", 60, 0.98, bikes=12, free=6, made=made[60], target=target),
        record("b", 1440, 0.97, bikes=3, free=15, made=made[1440], target=target),
    ]


def test_build_payload_pivots_horizons_into_one_row_per_station():
    payload = data.build_payload(latest_records(), locate_city=lambda name, lat, lon: "Boston")
    assert payload["fields"] == data.FIELDS
    rows = {row[0]: dict(zip(payload["fields"], row)) for row in payload["rows"]}
    a, b = rows["Station a"], rows["Station b"]
    assert (a["p60"], a["p180"], a["p360"], a["p1440"]) == (73, 69, 68, 44)
    assert a["flags"] == 2 | 4 | 8
    # Counts come from the 1 h forecast, which is the HUD's "now".
    assert (a["bikes"], a["free"], a["docks"]) == (1, 17, 19)
    assert (b["p180"], b["p360"], b["flags"]) == (None, None, 0)
    assert a["city"] == "Boston"


def test_build_payload_times_thresholds_and_meta():
    payload = data.build_payload(latest_records(), table="proj.ds.view")
    assert payload["made"] == "2026-11-09T17:50"
    assert payload["target"] == "2026-11-09T18:50"
    meta = payload["meta"]
    assert meta["thresholds"] == {"60": 0.28, "180": 0.24, "360": 0.23, "1440": 0.36}
    assert meta["published_at_utc"].startswith("2026-11-17T14:02")
    assert (meta["source"], meta["table"], meta["stations"]) == ("bigquery", "proj.ds.view", 2)


def test_build_payload_drops_bad_values():
    target = datetime(2026, 11, 9, 18, 50)
    rows = [
        record("nan", 60, math.nan, bikes=-1, free=None, made=None, target=target),
        record("nowhere", 60, 0.5, made=None, target=target, latitude=None),
    ]
    payload = data.build_payload(rows)
    assert [row[0] for row in payload["rows"]] == ["Station nan"]
    nan_row = dict(zip(payload["fields"], payload["rows"][0]))
    assert nan_row["p60"] is None and nan_row["bikes"] is None and nan_row["free"] is None
    assert payload["made"] == "2026-11-09T17:50"  # falls back to target minus one hour


def test_city_lookup_prefers_known_names_then_the_map():
    city = data.city_lookup()
    assert city("Davis Square", 0.0, 0.0) == "Somerville"
    assert city("New station", 42.3736, -71.1190) == "Cambridge"  # Harvard Square
    assert city("New station", 42.3555, -71.0605) == "Boston"  # Downtown Crossing
    assert city("New station", 41.0, -70.0) == ""


def test_sample_payload_matches_the_hud_layout():
    payload = data.load_sample_payload()
    assert payload["meta"]["source"] == "sample"
    assert payload["made"] == "2026-11-09T17:50" and payload["target"] == "2026-11-09T18:50"
    fields = payload["fields"]
    assert fields == data.FIELDS[: len(fields)]
    assert len(payload["rows"]) == 583
    assert all(len(row) == len(fields) for row in payload["rows"])


def test_query_latest_reads_only_the_latest_forecasts(monkeypatch):
    bigquery = pytest.importorskip("google.cloud.bigquery")
    calls = {}

    class FakeJob:
        def result(self):
            return [{"horizon_minutes": 60, "station_id": "a"}]

    class FakeClient:
        def __init__(self, project=None, credentials=None):
            calls["project"], calls["credentials"] = project, credentials

        def query(self, sql, job_config=None):
            calls["sql"], calls["config"] = sql, job_config
            return FakeJob()

    monkeypatch.setattr(bigquery, "Client", FakeClient)
    monkeypatch.delenv("GCP_PROJECT_ID", raising=False)
    rows = data.query_latest("proj.ml_models.station_forecasts")
    assert rows == [{"horizon_minutes": 60, "station_id": "a"}]
    assert calls["project"] == "proj"
    assert calls["credentials"] is None  # Application Default Credentials unless a service account is passed
    assert "from `proj.ml_models.station_forecasts`" in calls["sql"]
    assert "where is_latest_forecast" in calls["sql"]
    assert calls["config"].maximum_bytes_billed == data.MAX_BYTES_BILLED


def test_adc_available_checks_files_not_the_metadata_server(monkeypatch, tmp_path):
    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS", raising=False)
    monkeypatch.setenv("CLOUDSDK_CONFIG", str(tmp_path))
    assert data.adc_available() is False
    (tmp_path / "application_default_credentials.json").write_text("{}")
    assert data.adc_available() is True
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", "/some/key.json")
    monkeypatch.setenv("CLOUDSDK_CONFIG", str(tmp_path / "missing"))
    assert data.adc_available() is True
