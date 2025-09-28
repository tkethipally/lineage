from __future__ import annotations

from pathlib import Path
from typing import List, Optional, Literal

from pydantic import BaseModel, Field


class NodeRef(BaseModel):
    database: Optional[str] = Field(default=None, description="Source database/catalog")
    schema: Optional[str] = Field(default=None, description="Schema identifier")
    table: str = Field(description="Table identifier")
    column: str = Field(description="Column identifier")


class IngestRequest(BaseModel):
    parquet_path: Path
    mode: str = Field(default="append", pattern="^(append|replace|pipeline)$")
    pipeline_name: Optional[str] = None


class LineageEdgeResponse(BaseModel):
    depth: int
    pipeline_name: Optional[str]
    source: NodeRef
    target: NodeRef
    transformation: Optional[str]
    condition: Optional[str]
    path: List[NodeRef]


class ImpactSummaryResponse(BaseModel):
    pipelines: int
    tables: int
    columns: int


class ShortestPathRequest(BaseModel):
    source: NodeRef
    target: NodeRef
    max_depth: Optional[int] = Field(default=None, ge=1, le=50)


class ShortestPathResponse(BaseModel):
    path: Optional[List[NodeRef]]


class ColumnSuggestion(BaseModel):
    fqn: str
    database: Optional[str]
    schema: Optional[str]
    table: str
    column: Optional[str] = None
    kind: Literal['column', 'table']




class TableColumnsResponse(BaseModel):
    columns: List[str]
