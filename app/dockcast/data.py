"""Load the latest published forecasts and shape them for the Dockcast HUD.

The HUD reads one compact payload: one row per station with the chance of a bike
at each horizon, the counts seen when the 1 h forecast was made, and the model's
at-risk flags. Column meanings follow docs/ml/forecast-serving-contract.md.

Run ``python -m dockcast.data`` from ``app/`` to refresh the offline copy in
``sample_data/`` from BigQuery.
"""

from __future__ import annotations

import json
import math
import os
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping

HORIZONS = (60, 180, 360, 1440)
FLAG_BITS = {60: 1, 180: 2, 360: 4, 1440: 8}
FIELDS = ["name", "lat", "lon", "docks", "city", "p60", "p180", "p360", "p1440", "bikes", "flags", "free"]

DEFAULT_TABLE = "ba882-bluebikes-pipeline.ml_models.station_forecasts"
# The query reads the columns below across the whole view (about 1.05M rows), on the
# order of 170 MB per uncached run; repeats within 24 h are served from BigQuery's result
# cache. The cap fails the job instead of scanning far more if the view ever grows.
MAX_BYTES_BILLED = 1024**3

STATIC_DIR = Path(__file__).parent / "static"
SAMPLE_PATH = Path(__file__).resolve().parents[1] / "sample_data" / "latest_forecasts.json"

LATEST_SQL = """
select
  horizon_minutes,
  station_id,
  station_name,
  latitude,
  longitude,
  capacity,
  prob_has_bike,
  at_risk,
  at_risk_threshold,
  bikes_available_at_forecast,
  docks_available_at_forecast,
  forecast_made_at_local,
  forecast_for_local,
  published_at_utc
from `{table}`
where is_latest_forecast
"""


def adc_available() -> bool:
    """True when Application Default Credentials exist without asking a metadata server.

    google.auth.default() falls back to the Compute Engine metadata server, which on
    hosts outside Google Cloud (such as Streamlit Community Cloud) takes minutes to
    time out. Checking the key file and the gcloud login file first fails fast instead.
    """
    if os.environ.get("GOOGLE_APPLICATION_CREDENTIALS"):
        return True
    config = os.environ.get("CLOUDSDK_CONFIG")
    if not config:
        base = os.environ.get("APPDATA") if os.name == "nt" else os.path.join(os.path.expanduser("~"), ".config")
        config = os.path.join(base or "", "gcloud")
    return os.path.isfile(os.path.join(config, "application_default_credentials.json"))


def table_name() -> str:
    """The forecast view to read; override with DOCKCAST_BQ_TABLE."""
    return os.environ.get("DOCKCAST_BQ_TABLE", DEFAULT_TABLE)


def query_latest(
    table: str | None = None, project: str | None = None, credentials: Any = None
) -> list[dict[str, Any]]:
    """Return the latest forecast row per station and horizon from BigQuery.

    Uses ``credentials`` when given (a hosted app's service account), otherwise
    Application Default Credentials. Readers need roles/bigquery.dataViewer on
    ml_models and roles/bigquery.jobUser on the project (see the serving contract).
    """
    from google.cloud import bigquery  # imported here so sample mode and tests need no GCP client

    table = table or table_name()
    project = project or os.environ.get("GCP_PROJECT_ID") or table.split(".")[0]
    client = bigquery.Client(project=project, credentials=credentials)
    config = bigquery.QueryJobConfig(maximum_bytes_billed=MAX_BYTES_BILLED)
    result = client.query(LATEST_SQL.format(table=table), job_config=config).result()
    return [dict(row.items()) for row in result]


def _minute(value: Any) -> str | None:
    """Format a DATETIME/TIMESTAMP (or ISO string) as YYYY-MM-DDTHH:MM."""
    if value is None:
        return None
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value.strftime("%Y-%m-%dT%H:%M")


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    return value if isinstance(value, str) else value.isoformat()


def _number(value: Any) -> float | None:
    """A finite float, or None for missing, NaN and infinite values."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _count(value: Any) -> int | None:
    number = _number(value)
    return int(number) if number is not None and number >= 0 else None


def load_base_map() -> dict[str, Any]:
    return json.loads((STATIC_DIR / "boston_map.json").read_text(encoding="utf-8"))


def _inside(lon: float, lat: float, ring: list[float]) -> bool:
    """Ray-casting point-in-polygon on a flat [lon, lat, lon, lat, ...] ring."""
    hit = False
    n = len(ring) // 2
    j = n - 1
    for i in range(n):
        xi, yi, xj, yj = ring[2 * i], ring[2 * i + 1], ring[2 * j], ring[2 * j + 1]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


class CityLocator:
    """Name the municipality of a point from the bundled base map.

    Boston neighborhoods and the Cambridge boundary are polygons, so those two are
    exact. Other towns only have a label point, so a point outside both polygons
    takes the nearest town label within ``max_km``; otherwise the city stays blank.
    """

    def __init__(self, base_map: Mapping[str, Any], max_km: float = 2.5):
        self.max_km = max_km
        self.polygons: list[tuple[str, list[list[float]]]] = []
        for part in base_map.get("land", []):
            city = {"b": "Boston", "c": "Cambridge"}.get(part.get("k"))
            if city:
                for polygon in part.get("r", []):
                    self.polygons.append((city, polygon))
        self.labels = [
            (label["t"], label["la"], label["lo"])
            for label in base_map.get("labels", [])
            if label.get("k") == "city"
        ]

    def __call__(self, lat: float, lon: float) -> str:
        for city, polygon in self.polygons:
            if polygon and _inside(lon, lat, polygon[0]) and not any(_inside(lon, lat, hole) for hole in polygon[1:]):
                return city
        best, best_km = "", self.max_km
        for name, la, lo in self.labels:
            km = math.hypot((lat - la) * 111.32, (lon - lo) * 111.32 * math.cos(math.radians(lat)))
            if km < best_km:
                best, best_km = name, km
        return best


def known_cities(path: Path = SAMPLE_PATH) -> dict[str, str]:
    """Station name -> city as recorded in the offline copy."""
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        name, city = payload["fields"].index("name"), payload["fields"].index("city")
        return {row[name]: row[city] for row in payload["rows"] if row[city]}
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        return {}


def city_lookup(base_map: Mapping[str, Any] | None = None) -> Callable[[str, float, float], str]:
    """City by station name where known, else by location on the base map."""
    cities = known_cities()
    locator = CityLocator(base_map if base_map is not None else load_base_map())
    return lambda name, lat, lon: cities.get(name) or locator(lat, lon)


def build_payload(
    records: Iterable[Mapping[str, Any]],
    locate_city: Callable[[str, float, float], str] | None = None,
    table: str = DEFAULT_TABLE,
    source: str = "bigquery",
) -> dict[str, Any]:
    """Pivot the long forecast rows (station x horizon) into the HUD payload.

    ``made`` and ``target`` describe the 1 h forecasts: when they were made (the
    HUD's "now", whose counts it shows) and the time they forecast. The latest
    forecasts of every horizon target that same time (serving contract).
    """
    stations: dict[str, dict[str, Any]] = {}
    thresholds: dict[int, float] = {}
    made: dict[int, str] = {}
    target: dict[int, str] = {}
    published = None

    for rec in records:
        horizon = int(rec["horizon_minutes"])
        if horizon not in FLAG_BITS:
            continue
        sid = str(rec["station_id"])
        st = stations.setdefault(
            sid,
            {"name": None, "lat": None, "lon": None, "docks": None, "p": {}, "bikes": None, "free": None, "flags": 0},
        )
        if st["name"] is None and rec.get("station_name"):
            st["name"] = str(rec["station_name"])
        for key, col in (("lat", "latitude"), ("lon", "longitude")):
            if st[key] is None:
                st[key] = _number(rec.get(col))
        capacity = _count(rec.get("capacity"))
        if capacity is not None and (st["docks"] is None or horizon == 60):
            st["docks"] = capacity  # capacity at forecast time; the 1 h row matches the counts below
        prob = _number(rec.get("prob_has_bike"))
        if prob is not None:
            st["p"][horizon] = int(round(prob * 100))
        if rec.get("at_risk"):
            st["flags"] |= FLAG_BITS[horizon]
        threshold = _number(rec.get("at_risk_threshold"))
        if threshold is not None:
            thresholds[horizon] = round(threshold, 4)
        if horizon == 60:
            # The HUD's "now" is the moment the 1 h forecast was made.
            st["bikes"] = _count(rec.get("bikes_available_at_forecast"))
            st["free"] = _count(rec.get("docks_available_at_forecast"))
        for times, col in ((made, "forecast_made_at_local"), (target, "forecast_for_local")):
            value = _minute(rec.get(col))
            if value and (horizon not in times or value > times[horizon]):
                times[horizon] = value
        pub = _iso(rec.get("published_at_utc"))
        if pub and (published is None or pub > published):
            published = pub

    target_at = target.get(60) or max(target.values(), default=None)
    made_at = made.get(60)
    if made_at is None and target_at is not None:
        made_at = (datetime.fromisoformat(target_at) - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M")

    rows = []
    for st in stations.values():
        if st["name"] is None or st["lat"] is None or st["lon"] is None:
            continue
        lat, lon = st["lat"], st["lon"]
        city = locate_city(st["name"], lat, lon) if locate_city else ""
        rows.append(
            [
                st["name"],
                round(lat, 5),
                round(lon, 5),
                st["docks"] if st["docks"] is not None else 0,
                city or "",
                *[st["p"].get(h) for h in HORIZONS],
                st["bikes"],
                st["flags"],
                st["free"],
            ]
        )
    rows.sort(key=lambda r: r[0].lower())

    return {
        "made": made_at,
        "target": target_at,
        "fields": FIELDS,
        "rows": rows,
        "meta": {
            "source": source,
            "table": table,
            "published_at_utc": published,
            "thresholds": {str(h): thresholds[h] for h in HORIZONS if h in thresholds},
            "stations": len(rows),
        },
    }


def load_bigquery_payload(
    table: str | None = None, project: str | None = None, credentials: Any = None
) -> dict[str, Any]:
    table = table or table_name()
    return build_payload(query_latest(table, project, credentials), locate_city=city_lookup(), table=table)


def load_sample_payload(path: Path = SAMPLE_PATH) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload.setdefault("meta", {})["source"] = "sample"
    return payload


def export_sample(path: Path = SAMPLE_PATH) -> Path:
    """Save the latest BigQuery forecasts as the offline copy."""
    payload = load_bigquery_payload()
    payload["meta"]["source"] = "sample"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return path


if __name__ == "__main__":
    out = export_sample()
    print(f"Wrote {out}")
