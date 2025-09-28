from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, Optional

from .utils import compose_fqn, normalize_identifier


@dataclass
class ColumnLineageRecord:
    pipeline_name: Optional[str]
    source_database: Optional[str]
    source_schema: Optional[str]
    source_table: str
    source_column: str
    target_database: Optional[str]
    target_schema: Optional[str]
    target_table: str
    target_column: str
    transformation: Optional[str] = None
    condition: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = field(default=None)

    @property
    def source_fqn(self) -> str:
        return compose_fqn(self.source_database, self.source_schema, self.source_table, self.source_column)

    @property
    def target_fqn(self) -> str:
        return compose_fqn(self.target_database, self.target_schema, self.target_table, self.target_column)

    def normalized(self) -> "ColumnLineageRecord":
        """Return a copy with identifiers normalized for storage consistency."""

        return ColumnLineageRecord(
            pipeline_name=normalize_identifier(self.pipeline_name),
            source_database=normalize_identifier(self.source_database),
            source_schema=normalize_identifier(self.source_schema),
            source_table=normalize_identifier(self.source_table) or self.source_table,
            source_column=normalize_identifier(self.source_column) or self.source_column,
            target_database=normalize_identifier(self.target_database),
            target_schema=normalize_identifier(self.target_schema),
            target_table=normalize_identifier(self.target_table) or self.target_table,
            target_column=normalize_identifier(self.target_column) or self.target_column,
            transformation=self.transformation.strip() if self.transformation else None,
            condition=self.condition.strip() if self.condition else None,
            metadata=self.metadata,
        )


@dataclass
class LineageEdge:
    pipeline_name: Optional[str]
    source_fqn: str
    target_fqn: str
    transformation: Optional[str]
    condition: Optional[str]
    metadata: Optional[Dict[str, Any]] = field(default=None)
