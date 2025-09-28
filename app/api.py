from __future__ import annotations

from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .ingestion import LineageIngestionService
from .lineage import LineageService, LineageTraversalEdge
from .schemas import (
    ColumnSuggestion,
    ImpactSummaryResponse,
    IngestRequest,
    LineageEdgeResponse,
    NodeRef,
    ShortestPathRequest,
    ShortestPathResponse,
    TableColumnsResponse,
)
from .utils import parse_fqn

app = FastAPI(title="Column Lineage Service", version="0.1.0")
ingestion_service = LineageIngestionService()
lineage_service = LineageService()

app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_credentials=True,
    allow_methods=['*'],
    allow_headers=['*'],
)

_frontend_path = Path(__file__).resolve().parent.parent / 'frontend'
if _frontend_path.exists():
    app.mount('/explorer', StaticFiles(directory=str(_frontend_path), html=True), name='explorer')


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/ingest")
def ingest_lineage(payload: IngestRequest) -> dict[str, int]:
    try:
        rows = ingestion_service.ingest_parquet(
            payload.parquet_path,
            mode=payload.mode,
            pipeline_name=payload.pipeline_name,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"rows_ingested": rows}


@app.get("/lineage/upstream", response_model=List[LineageEdgeResponse])
def upstream_lineage(
    database: Optional[str] = Query(default=None),
    schema: Optional[str] = Query(default=None),
    table: str = Query(...),
    column: str = Query(...),
    max_depth: Optional[int] = Query(default=None, ge=1, le=50),
) -> List[LineageEdgeResponse]:
    edges = lineage_service.get_upstream(
        database=database,
        schema=schema,
        table=table,
        column=column,
        max_depth=max_depth,
    )
    return [_to_response(edge) for edge in edges]


@app.get("/lineage/downstream", response_model=List[LineageEdgeResponse])
def downstream_lineage(
    database: Optional[str] = Query(default=None),
    schema: Optional[str] = Query(default=None),
    table: str = Query(...),
    column: str = Query(...),
    max_depth: Optional[int] = Query(default=None, ge=1, le=50),
) -> List[LineageEdgeResponse]:
    edges = lineage_service.get_downstream(
        database=database,
        schema=schema,
        table=table,
        column=column,
        max_depth=max_depth,
    )
    return [_to_response(edge) for edge in edges]


@app.get("/lineage/impact", response_model=ImpactSummaryResponse)
def impact_summary(
    direction: str = Query(..., pattern="^(upstream|downstream)$"),
    database: Optional[str] = Query(default=None),
    schema: Optional[str] = Query(default=None),
    table: str = Query(...),
    column: str = Query(...),
    max_depth: Optional[int] = Query(default=None, ge=1, le=50),
) -> ImpactSummaryResponse:
    summary = lineage_service.impact_summary(
        direction=direction,
        database=database,
        schema=schema,
        table=table,
        column=column,
        max_depth=max_depth,
    )
    return ImpactSummaryResponse(**summary)


@app.get("/lineage/cycles", response_model=List[List[NodeRef]])
def cycles() -> List[List[NodeRef]]:
    raw_cycles = lineage_service.detect_cycles()
    return [[_to_node(fqn) for fqn in cycle] for cycle in raw_cycles]


@app.post("/lineage/shortest-path", response_model=ShortestPathResponse)
def shortest_path(payload: ShortestPathRequest) -> ShortestPathResponse:
    path = lineage_service.shortest_path(
        source=payload.source.model_dump(),
        target=payload.target.model_dump(),
        max_depth=payload.max_depth,
    )
    if path is None:
        return ShortestPathResponse(path=None)
    return ShortestPathResponse(path=[_to_node(fqn) for fqn in path])


@app.get("/catalog/suggest", response_model=List[ColumnSuggestion])
def suggest_columns(
    query: str = Query(..., min_length=1, max_length=120),
    limit: int = Query(15, ge=1, le=50),
) -> List[ColumnSuggestion]:
    results = lineage_service.search_columns(query=query, limit=limit)
    suggestions: List[ColumnSuggestion] = []
    for item in results:
        suggestions.append(
            ColumnSuggestion(
                fqn=item['fqn'],
                database=item.get('database'),
                schema=item.get('schema'),
                table=item['table'],
                column=item.get('column'),
                kind=item.get('kind', 'column'),
            )
        )
    return suggestions

@app.get("/catalog/table-columns", response_model=TableColumnsResponse)
def table_columns(
    table: str = Query(..., min_length=1),
    database: Optional[str] = Query(default=None),
    schema: Optional[str] = Query(default=None),
) -> TableColumnsResponse:
    columns = lineage_service.get_table_columns(
        database=database,
        schema=schema,
        table=table,
    )
    return TableColumnsResponse(columns=columns)





def _to_node(fqn: str) -> NodeRef:
    database, schema, table, column = parse_fqn(fqn)
    return NodeRef(
        database=database or None,
        schema=schema or None,
        table=table,
        column=column,
    )



def _to_response(edge: LineageTraversalEdge) -> LineageEdgeResponse:
    return LineageEdgeResponse(
        depth=edge.depth,
        pipeline_name=edge.pipeline_name,
        source=_to_node(edge.source_fqn),
        target=_to_node(edge.target_fqn),
        transformation=edge.transformation,
        condition=edge.condition,
        path=[_to_node(node) for node in edge.path],
    )




