from __future__ import annotations

from pathlib import Path
from typing import Dict, Iterable, List, Optional

import duckdb

from .config import settings
from .db import connect, initialize_database
from .utils import normalize_identifier


COLUMN_ALIASES: Dict[str, str] = {
    "pipeline": "pipeline_name",
    "pipeline_name": "pipeline_name",
    "pipeline_id": "pipeline_name",
    "source_db": "source_database",
    "source_database": "source_database",
    "source_catalog": "source_database",
    "source_schema": "source_schema",
    "source_schema_name": "source_schema",
    "source_table": "source_table",
    "source_table_name": "source_table",
    "source_column": "source_column",
    "source_column_name": "source_column",
    "target_db": "target_database",
    "target_database": "target_database",
    "target_catalog": "target_database",
    "target_schema": "target_schema",
    "target_schema_name": "target_schema",
    "target_table": "target_table",
    "target_table_name": "target_table",
    "target_column": "target_column",
    "target_column_name": "target_column",
    "transformation": "transformation",
    "transformation_sql": "transformation",
    "logic": "transformation",
    "join_condition": "condition",
    "filter_condition": "condition",
    "join_or_filter_conditions": "condition",
    "condition": "condition",
    "metadata": "metadata",
}

STORAGE_COLUMNS: List[str] = [
    "pipeline_name",
    "source_database",
    "source_schema",
    "source_table",
    "source_column",
    "target_database",
    "target_schema",
    "target_table",
    "target_column",
    "transformation",
    "condition",
    "metadata",
]

REQUIRED_COLUMNS = {"source_table", "source_column", "target_table", "target_column"}


class LineageIngestionService:
    def __init__(self) -> None:
        initialize_database()

    def ingest_parquet(
        self,
        parquet_path: Path,
        *,
        mode: str = "append",
        pipeline_name: Optional[str] = None,
    ) -> int:
        """Load column lineage metadata from a parquet file into DuckDB."""

        parquet_path = parquet_path.expanduser().resolve()
        if not parquet_path.exists():
            raise FileNotFoundError(parquet_path)

        normalized_pipeline = normalize_identifier(pipeline_name) if pipeline_name else None

        with connect() as conn:
            conn.execute("BEGIN")
            try:
                self._prepare_staging(conn, parquet_path)
                self._apply_mode(conn, mode, normalized_pipeline)

                inserted = self._persist_staging(conn)
                conn.execute("COMMIT")
                return inserted
            except Exception:
                conn.execute("ROLLBACK")
                raise

    def _prepare_staging(self, conn: duckdb.DuckDBPyConnection, parquet_path: Path) -> None:
        raw_columns = self._read_columns(conn, parquet_path)
        column_mapping = self._build_column_mapping(raw_columns)

        select_clause = ",\n            ".join(self._build_select_expressions(column_mapping))

        conn.execute("DROP TABLE IF EXISTS staging_lineage")
        conn.execute(
            f"""
            CREATE TEMP TABLE staging_lineage AS
            SELECT
                {select_clause}
            FROM read_parquet(?)
            """,
            [str(parquet_path)],
        )

        missing_required = conn.execute(
            """
            SELECT COUNT(*)
            FROM staging_lineage
            WHERE source_table IS NULL
               OR source_column IS NULL
               OR target_table IS NULL
               OR target_column IS NULL
            """
        ).fetchone()[0]
        if missing_required:
            raise ValueError("Source/target table and column values are required in the parquet file")

    def _persist_staging(self, conn: duckdb.DuckDBPyConnection) -> int:
        row_count = conn.execute(
            "SELECT COUNT(*) FROM staging_lineage"
        ).fetchone()[0]

        conn.execute(
            f"INSERT INTO {settings.lineage_table} SELECT * FROM staging_lineage"
        )

        conn.execute(
            f"""
            INSERT INTO {settings.lineage_edges_table} (pipeline_name, source_fqn, target_fqn, transformation, condition, metadata)
            SELECT DISTINCT
                pipeline_name,
                coalesce(source_database, '*') || '.' || coalesce(source_schema, '*') || '.' || coalesce(source_table, '*') || '.' || coalesce(source_column, '*') AS source_fqn,
                coalesce(target_database, '*') || '.' || coalesce(target_schema, '*') || '.' || coalesce(target_table, '*') || '.' || coalesce(target_column, '*') AS target_fqn,
                transformation,
                condition,
                metadata
            FROM staging_lineage
            """
        )

        conn.execute("DROP TABLE IF EXISTS staging_lineage")
        return int(row_count or 0)

    def _apply_mode(
        self,
        conn: duckdb.DuckDBPyConnection,
        mode: str,
        normalized_pipeline: Optional[str],
    ) -> None:
        clean_mode = mode.lower()
        if clean_mode not in {"append", "replace", "pipeline"}:
            raise ValueError(f"Unsupported ingestion mode: {mode}")

        if clean_mode == "replace":
            conn.execute(f"DELETE FROM {settings.lineage_table}")
            conn.execute(f"DELETE FROM {settings.lineage_edges_table}")
            return

        if clean_mode == "pipeline":
            pipelines = set()
            if normalized_pipeline:
                pipelines.add(normalized_pipeline)
            rows = conn.execute(
                "SELECT DISTINCT pipeline_name FROM staging_lineage WHERE pipeline_name IS NOT NULL"
            ).fetchall()
            pipelines.update(row[0] for row in rows if row[0])
            if not pipelines:
                raise ValueError("Pipeline mode requires pipeline identifiers in the data or arguments")

            for pipeline in pipelines:
                conn.execute(
                    f"DELETE FROM {settings.lineage_table} WHERE pipeline_name = ?",
                    [pipeline],
                )
                conn.execute(
                    f"DELETE FROM {settings.lineage_edges_table} WHERE pipeline_name = ?",
                    [pipeline],
                )

    def _build_column_mapping(self, raw_columns: Iterable[str]) -> Dict[str, str]:
        mapping: Dict[str, str] = {}
        for raw in raw_columns:
            normalized = self._normalize_column_name(raw)
            if normalized in COLUMN_ALIASES:
                canonical = COLUMN_ALIASES[normalized]
                mapping.setdefault(raw, canonical)

        missing = REQUIRED_COLUMNS - set(mapping.values())
        if missing:
            raise ValueError(
                "Parquet file missing required lineage columns: " + ", ".join(sorted(missing))
            )
        return mapping

    def _build_select_expressions(self, column_mapping: Dict[str, str]) -> List[str]:
        expressions: List[str] = []
        reverse_mapping = {canonical: raw for raw, canonical in column_mapping.items()}

        for column in STORAGE_COLUMNS:
            raw_name = reverse_mapping.get(column)
            if raw_name:
                quoted = self._quote_identifier(raw_name)
                if column in {"transformation", "condition"}:
                    expr = f"NULLIF(TRIM(CAST({quoted} AS VARCHAR)), '') AS {column}"
                elif column == "metadata":
                    expr = f"TRY_CAST({quoted} AS JSON) AS metadata"
                else:
                    expr = f"LOWER(NULLIF(TRIM(CAST({quoted} AS VARCHAR)), '')) AS {column}"
            else:
                expr = f"NULL AS {column}"
            expressions.append(expr)

        return expressions

    def _read_columns(self, conn: duckdb.DuckDBPyConnection, parquet_path: Path) -> Iterable[str]:
        cursor = conn.execute("SELECT * FROM read_parquet(?) LIMIT 0", [str(parquet_path)])
        description = cursor.description or []
        return [column[0] for column in description]

    def _normalize_column_name(self, name: str) -> str:
        return (
            name.strip()
            .lower()
            .replace(" ", "_")
            .replace("-", "_")
            .replace("/", "_")
        )

    def _quote_identifier(self, name: str) -> str:
        escaped = name.replace('"', '""')
        return f'"{escaped}"'

