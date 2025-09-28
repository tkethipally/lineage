from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    """Application configuration with environment overrides."""

    duckdb_path: Path = Path(os.getenv("LINEAGE_DB_PATH", "data/lineage.duckdb")).expanduser()
    default_max_depth: int = int(os.getenv("LINEAGE_DEFAULT_MAX_DEPTH", "10"))
    ingestion_batch_size: int = int(os.getenv("LINEAGE_INGEST_BATCH_SIZE", "5000"))
    lineage_edges_table: str = os.getenv("LINEAGE_EDGES_TABLE", "column_lineage_edges")
    lineage_table: str = os.getenv("LINEAGE_TABLE", "column_lineage")


settings = Settings()
