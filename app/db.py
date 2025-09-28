from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional

import duckdb

from .config import settings


def _ensure_parent_directory(path: Path) -> None:
    if not path.parent.exists():
        path.parent.mkdir(parents=True, exist_ok=True)


def initialize_database() -> None:
    """Create core tables required for lineage storage."""

    _ensure_parent_directory(settings.duckdb_path)
    with connect() as conn:
        conn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {settings.lineage_table} (
                pipeline_name TEXT,
                source_database TEXT,
                source_schema TEXT,
                source_table TEXT,
                source_column TEXT,
                target_database TEXT,
                target_schema TEXT,
                target_table TEXT,
                target_column TEXT,
                transformation TEXT,
                condition TEXT,
                metadata JSON
            )
            """
        )

        conn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {settings.lineage_edges_table} (
                pipeline_name TEXT,
                source_fqn TEXT NOT NULL,
                target_fqn TEXT NOT NULL,
                transformation TEXT,
                condition TEXT,
                metadata JSON
            )
            """
        )

        _ensure_index(
            conn,
            index_name="idx_column_lineage_target",
            table=settings.lineage_table,
            columns="(target_database, target_schema, target_table, target_column)",
        )
        _ensure_index(
            conn,
            index_name="idx_column_lineage_source",
            table=settings.lineage_table,
            columns="(source_database, source_schema, source_table, source_column)",
        )
        _ensure_index(
            conn,
            index_name="idx_column_lineage_edge_target",
            table=settings.lineage_edges_table,
            columns="(target_fqn)",
        )
        _ensure_index(
            conn,
            index_name="idx_column_lineage_edge_source",
            table=settings.lineage_edges_table,
            columns="(source_fqn)",
        )


def _ensure_index(conn: duckdb.DuckDBPyConnection, *, index_name: str, table: str, columns: str) -> None:
    try:
        conn.execute(f"CREATE INDEX {index_name} ON {table} {columns}")
    except duckdb.Error as exc:  # type: ignore[attr-defined]
        # DuckDB raises an error if the index already exists; ignore that specific case.
        if "already exists" not in str(exc):
            raise


@contextmanager
def connect(path: Optional[Path] = None) -> Iterator[duckdb.DuckDBPyConnection]:
    """Context-managed connection to the configured DuckDB database."""

    db_path = path or settings.duckdb_path
    _ensure_parent_directory(db_path)
    conn = duckdb.connect(str(db_path))
    try:
        yield conn
    finally:
        conn.close()
