# Column Lineage Service

Python service that ingests column-level lineage metadata stored in parquet files, persists it in DuckDB, and exposes APIs for upstream/downstream impact analysis.

## Features
- Parquet ingestion with automatic column mapping and normalization
- DuckDB storage with pre-computed edge table and indexes for quick traversal
- Upstream/downstream lineage traversal with cycle prevention
- Impact summaries (affected tables/columns/pipelines)
- Cycle detection and shortest-path queries for debugging complex pipelines
- FastAPI service surface for UI or automation integrations

## Getting Started
1. **Install dependencies** (Python 3.11+ recommended):
   ```bash
   pip install -r requirements.txt
   ```
2. **Run the API service**:
   ```bash
   python -m app.main
   ```
3. **Ingest lineage metadata** by calling the `/ingest` endpoint with the absolute path to your parquet file:
   ```bash
   curl -X POST "http://localhost:8000/ingest" \
        -H "Content-Type: application/json" \
        -d '{
              "parquet_path": "C:/data/lineage_snapshot.parquet",
              "mode": "append"
            }'
   ```
4. **Query lineage** via API routes such as `/lineage/upstream`, `/lineage/downstream`, `/lineage/impact`, `/lineage/cycles`, and `/lineage/shortest-path`.

### Parquet Schema Expectations
The ingestion pipeline expects the following columns (case/spacing agnostic):
- `source_db` / `source_database`
- `source_table`
- `source_column`
- `target_db` / `target_database`
- `target_table`
- `target_column`

Optional columns: `pipeline_name`, `source_schema`, `target_schema`, `transformation`, `condition`, `metadata` (JSON). Missing optional fields are stored as `NULL`. Required columns must be present and populated, otherwise the load is rejected.

### Ingestion Modes
- `append` *(default)*: Adds new rows alongside existing data
- `replace`: Clears all stored lineage before loading
- `pipeline`: Replaces rows for the pipeline(s) present in the incoming snapshot (requires `pipeline_name` either in the payload or data)

### Architecture Notes
- Lineage is persisted in `data/lineage.duckdb`
- Core table: `column_lineage`
- Pre-computed edges table: `column_lineage_edges` with functional indexes on source/target for quick lookups
- Traversal paths are evaluated breadth-first with depth limits (defaults to 10 hops, configurable via `LINEAGE_DEFAULT_MAX_DEPTH`)
- Cycle detection runs DFS and ensures repeated edges do not create infinite loops

### Environment Variables
- `LINEAGE_DB_PATH`: Override default DuckDB file location
- `LINEAGE_DEFAULT_MAX_DEPTH`: Adjust default traversal depth
- `LINEAGE_INGEST_BATCH_SIZE`: Reserved for future batching logic

## Testing
Add unit tests under `tests/` and run with your preferred test runner (e.g. `pytest`).

## API Reference (abridged)
- `GET /health`
- `POST /ingest`
- `GET /lineage/upstream`
- `GET /lineage/downstream`
- `GET /lineage/impact`
- `GET /lineage/cycles`
- `POST /lineage/shortest-path`
