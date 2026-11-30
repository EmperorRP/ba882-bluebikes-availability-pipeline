# App (APP-01): Dockcast

APP-01 builds station selection, observed bike/dock availability, forecasts, and visible freshness indicators, with loading, error, and stale-data states.

Dockcast is a local Streamlit app that shows the latest published forecasts on a tactical map of Boston. It wraps the Claude Design artboard "D · Tactical HUD", ported to Preact + htm, and reads its data from BigQuery.

## Run locally

```bash
cd app
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
gcloud auth application-default login   # once per machine
streamlit run streamlit_app.py
```

The account needs `roles/bigquery.dataViewer` on `ml_models` and `roles/bigquery.jobUser` on the project (see the [serving contract](../docs/ml/forecast-serving-contract.md)).

Without Google Cloud access, use the offline copy:

```bash
DOCKCAST_SOURCE=sample streamlit run streamlit_app.py
```

Locally it uses your own Google Cloud sign-in. A hosted copy can run on Streamlit Community Cloud for free (see [Deploy](#deploy-streamlit-community-cloud)); nothing runs on new paid infrastructure, in line with the [operating policy](../docs/pipeline/operating-policy.md).

## Data

The app runs one query:

```sql
select horizon_minutes, station_id, station_name, latitude, longitude, capacity, prob_has_bike,
       at_risk, at_risk_threshold, bikes_available_at_forecast, docks_available_at_forecast,
       forecast_made_at_local, forecast_for_local, published_at_utc
from `ba882-bluebikes-pipeline.ml_models.station_forecasts`
where is_latest_forecast
```

`dockcast/data.py` pivots the rows (station × horizon) into one row per station:

| HUD field | Source |
|---|---|
| chance of a bike at 1, 3, 6, 24 h | `prob_has_bike` per horizon, as a whole percent |
| likely empty (red hex) | `at_risk` per horizon (`prob_no_bike >= at_risk_threshold`) |
| bikes docked, free docks, docks in total | `bikes_available_at_forecast`, `docks_available_at_forecast`, `capacity` from the 1 h row |
| "now" / forecast time | `forecast_made_at_local` / `forecast_for_local` of the 1 h rows |
| city | the city recorded for the station in the offline copy; for stations not in it, the municipality on the base map |

Every horizon's latest forecast targets the same time (Nov 9, 6:50 PM Boston time), so the HUD presents the last collection window as "now": counts from 5:50 PM, forecasts for 6:50 PM made 1, 3, 6 or 24 hours earlier. The presentation explains that collection stopped on Nov 9.

Cost: an uncached run reads on the order of 170 MB (the selected columns over about 1.05M rows). Streamlit caches the result for 10 minutes and BigQuery serves repeats within 24 hours from its result cache. `maximum_bytes_billed` (1 GiB) fails the job instead of scanning far more if the view grows; it does not cap the bill.

`sample_data/latest_forecasts.json` is a copy of the same latest forecasts for offline use. Refresh it from BigQuery with `python -m dockcast.data` (run in `app/`).

## Deploy (Streamlit Community Cloud)

Hosting is free, so this adds no paid infrastructure; BigQuery reads are billed to the team project exactly as local runs are. Community Cloud needs admin rights on the repository, so deploy from a fork you own (for example `xiding-code/ba882-bluebikes-availability-pipeline`). It reads only the root `.streamlit/config.toml`, which is why the repository root has a copy of `app/.streamlit/config.toml`.

1. A read-only service account. Someone with IAM rights on the project runs this once:

   ```bash
   P=ba882-bluebikes-pipeline
   SA=dockcast-reader@$P.iam.gserviceaccount.com
   gcloud iam service-accounts create dockcast-reader --project $P --display-name "Dockcast read-only"
   gcloud projects add-iam-policy-binding $P --member serviceAccount:$SA --role roles/bigquery.jobUser
   bq add-iam-policy-binding -d --member serviceAccount:$SA --role roles/bigquery.dataViewer $P:ml_models
   gcloud iam service-accounts keys create service-account-dockcast.json --iam-account $SA
   ```

2. Turn the key into the secrets block (on a Mac this copies it to the clipboard):

   ```bash
   python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("[gcp_service_account]"); [print(f"{k} = {json.dumps(v)}") for k,v in d.items()]' service-account-dockcast.json | pbcopy
   ```

3. On https://share.streamlit.io, create an app from your fork: the branch, main file `app/streamlit_app.py`, and under Advanced settings Python 3.12 or 3.13 and the secrets you copied. Deploy.

4. Delete `service-account-dockcast.json` once the secrets are saved. The key never goes into the repository (`.gitignore` covers `service-account*.json`).

The app reads `[gcp_service_account]` from Streamlit secrets when present and falls back to Application Default Credentials otherwise.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `DOCKCAST_SOURCE` | `auto` | `auto`: BigQuery, falling back to the offline copy with a warning. `bigquery`: BigQuery only, stop on error. `sample`: offline copy only. |
| `DOCKCAST_BQ_TABLE` | `ba882-bluebikes-pipeline.ml_models.station_forecasts` | View to read. |
| `GCP_PROJECT_ID` | project of the view | Project that runs the query job. |
| `DOCKCAST_STALE_HOURS` | unset | Warn when `published_at_utc` is older than this many hours. |

## States

- Loading: a spinner while BigQuery is read, then the HUD boot sequence while the map starts.
- Error: in `auto` mode a warning names the BigQuery error and the HUD shows the offline copy; in `bigquery` mode the app stops with the error and how to sign in.
- Freshness: the footer shows the source, the "now" and forecast times, the publish time and the station count. `DOCKCAST_STALE_HOURS` adds a stale-data warning.

## Layout

```
.streamlit/config.toml      theme for Streamlit Community Cloud (same as app/.streamlit/)
app/
  streamlit_app.py          page, data source, states
  dockcast/data.py          BigQuery query, pivot to the HUD payload, offline copy
  dockcast/hud.py           one self-contained HTML page (no network requests)
  dockcast/static/          tactical.js (HUD), tactical.css, base map, fonts, vendored Preact + htm
  sample_data/              offline copy of the latest forecasts
  tests/                    pytest: pivot, HTML escaping, app states, hosted credentials
```

## Tests

```bash
pip install -r requirements-dev.txt
pytest
```

Tested with Python 3.13 and Streamlit 1.67. The HUD was also checked in headless Chrome at 1920×1080, 1440×900 and 1280×720: boot, station focus, route plotting, horizon switches, and panel fit on short windows.

## Third-party assets

- Preact and htm, from the htm 3.1.1 standalone build (`dockcast/static/vendor/`; MIT and Apache-2.0, licenses alongside).
- Barlow Condensed and Share Tech Mono, latin subset from `@fontsource` 5.3.0 (`dockcast/static/fonts/`; SIL Open Font License 1.1).
- Base map: Boston neighborhoods (City of Boston via click_that_hood), Cambridge boundary and water bodies (Cambridge GIS), 2010 Census ZCTAs (OpenDataDE).
