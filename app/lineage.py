from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Deque, Dict, List, Optional, Set, Tuple

from .config import settings
from .db import connect, initialize_database
from .utils import compose_fqn, parse_fqn, normalize_identifier


@dataclass
class LineageTraversalEdge:
    depth: int
    pipeline_name: Optional[str]
    source_fqn: str
    target_fqn: str
    transformation: Optional[str]
    condition: Optional[str]
    path: List[str]


class LineageService:
    def __init__(self) -> None:
        initialize_database()

    def get_upstream(
        self,
        *,
        database: Optional[str],
        schema: Optional[str],
        table: str,
        column: str,
        max_depth: Optional[int] = None,
    ) -> List[LineageTraversalEdge]:
        start_node = compose_fqn(database, schema, table, column)
        return self._traverse(start_node, direction="upstream", max_depth=max_depth)

    def get_downstream(
        self,
        *,
        database: Optional[str],
        schema: Optional[str],
        table: str,
        column: str,
        max_depth: Optional[int] = None,
    ) -> List[LineageTraversalEdge]:
        start_node = compose_fqn(database, schema, table, column)
        return self._traverse(start_node, direction="downstream", max_depth=max_depth)

    def impact_summary(
        self,
        *,
        database: Optional[str],
        schema: Optional[str],
        table: str,
        column: str,
        direction: str,
        max_depth: Optional[int] = None,
    ) -> Dict[str, int]:
        direction = direction.lower()
        if direction not in {"upstream", "downstream"}:
            raise ValueError("Direction must be 'upstream' or 'downstream'")

        edges = (
            self.get_upstream(
                database=database,
                schema=schema,
                table=table,
                column=column,
                max_depth=max_depth,
            )
            if direction == "upstream"
            else self.get_downstream(
                database=database,
                schema=schema,
                table=table,
                column=column,
                max_depth=max_depth,
            )
        )

        if direction == "upstream":
            relevant_nodes = [edge.source_fqn for edge in edges]
        else:
            relevant_nodes = [edge.target_fqn for edge in edges]

        tables: Set[Tuple[str, str, str]] = set()
        columns: Set[str] = set()
        pipelines: Set[str] = set()

        for node in relevant_nodes:
            database_name, schema_name, table_name, column_name = parse_fqn(node)
            tables.add((database_name, schema_name, table_name))
            columns.add(node)

        for edge in edges:
            if edge.pipeline_name:
                pipelines.add(edge.pipeline_name)

        return {
            "pipelines": len(pipelines),
            "tables": len(tables),
            "columns": len(columns),
        }

    def detect_cycles(self) -> List[List[str]]:
        initialize_database()
        cycles: Set[tuple[str, ...]] = set()

        with connect() as conn:
            sources = conn.execute(
                f"SELECT DISTINCT source_fqn FROM {settings.lineage_edges_table}"
            ).fetchall()
            targets = conn.execute(
                f"SELECT DISTINCT target_fqn FROM {settings.lineage_edges_table}"
            ).fetchall()
            nodes = {row[0] for row in sources + targets if row[0]}

            for node in nodes:
                self._dfs_cycles(conn, node, node, [node], cycles)

        return [list(cycle) for cycle in cycles]

    def shortest_path(
        self,
        source: Dict[str, Optional[str]],
        target: Dict[str, Optional[str]],
        max_depth: Optional[int] = None,
    ) -> Optional[List[str]]:
        start_node = compose_fqn(
            source.get("database"),
            source.get("schema"),
            source.get("table"),
            source.get("column"),
        )
        target_node = compose_fqn(
            target.get("database"),
            target.get("schema"),
            target.get("table"),
            target.get("column"),
        )

        max_depth = max_depth or settings.default_max_depth

        with connect() as conn:
            frontier: Deque[tuple[str, int, List[str]]] = deque()
            frontier.append((start_node, 0, [start_node]))
            seen: Set[str] = {start_node}

            while frontier:
                current, depth, path = frontier.popleft()
                if current == target_node:
                    return path
                if depth >= max_depth:
                    continue
                rows = conn.execute(
                    f"SELECT target_fqn FROM {settings.lineage_edges_table} WHERE source_fqn = ?",
                    [current],
                ).fetchall()
                for row in rows:
                    neighbor = row[0]
                    if neighbor in path:
                        continue
                    if neighbor not in seen:
                        seen.add(neighbor)
                        frontier.append((neighbor, depth + 1, path + [neighbor]))

        return None



    def search_columns(self, query: str, limit: int = 15) -> List[Dict[str, Optional[str]]]:
        normalized = (query or "").strip().lower()
        if not normalized:
            return []

        pattern = "%" + normalized.replace("*", "%") + "%"
        sql = f"""
            WITH candidates AS (
                SELECT DISTINCT source_fqn AS fqn FROM {settings.lineage_edges_table}
                UNION
                SELECT DISTINCT target_fqn FROM {settings.lineage_edges_table}
            )
            SELECT fqn
            FROM candidates
            WHERE fqn LIKE ?
            ORDER BY LENGTH(fqn) ASC
            LIMIT ?
        """

        with connect() as conn:
            rows = conn.execute(sql, [pattern, limit]).fetchall()

        table_seen: Dict[Tuple[str, str, str], Dict[str, Optional[str]]] = {}
        column_suggestions: List[Dict[str, Optional[str]]] = []

        for (fqn,) in rows:
            database, schema, table, column = parse_fqn(fqn)
            column_suggestions.append(
                {
                    "kind": "column",
                    "fqn": fqn,
                    "database": database or None,
                    "schema": schema or None,
                    "table": table,
                    "column": column,
                }
            )

            table_key = (database or "", schema or "", table)
            if table_key not in table_seen:
                parts = [part for part in (database or None, schema or None, table) if part]
                table_seen[table_key] = {
                    "kind": "table",
                    "fqn": ".".join(parts),
                    "database": database or None,
                    "schema": schema or None,
                    "table": table,
                    "column": None,
                }

        table_suggestions = list(table_seen.values())
        combined = table_suggestions + column_suggestions
        if len(combined) > limit:
            combined = combined[:limit]
        return combined


    def get_table_columns(
        self,
        *,
        database: Optional[str],
        schema: Optional[str],
        table: str,
    ) -> List[str]:
        initialize_database()
        table_norm = normalize_identifier(table)
        if not table_norm:
            raise ValueError("table name is required")

        database_norm = normalize_identifier(database)
        schema_norm = normalize_identifier(schema)

        def build_filter(alias: str) -> tuple[str, List[str]]:
            clause_parts = [f"{alias}_table = ?"]
            alias_params: List[str] = [table_norm]
            if database_norm:
                clause_parts.append(f"{alias}_database = ?")
                alias_params.append(database_norm)
            if schema_norm:
                clause_parts.append(f"{alias}_schema = ?")
                alias_params.append(schema_norm)
            return ' AND '.join(clause_parts), alias_params

        source_clause, source_params = build_filter("source")
        target_clause, target_params = build_filter("target")

        # Fixed SQL query - quote the 'column' alias to avoid reserved keyword conflict
        sql = f"""
            WITH source_cols AS (
                SELECT source_column AS "column_name"
                FROM {settings.lineage_table}
                WHERE {source_clause}
            ),
            target_cols AS (
                SELECT target_column AS "column_name"
                FROM {settings.lineage_table}
                WHERE {target_clause}
            ),
            unioned AS (
                SELECT "column_name" FROM source_cols
                UNION ALL
                SELECT "column_name" FROM target_cols
            )
            SELECT DISTINCT "column_name"
            FROM unioned
            WHERE "column_name" IS NOT NULL AND "column_name" <> ''
            ORDER BY "column_name"
        """

        with connect() as conn:
            rows = conn.execute(sql, source_params + target_params).fetchall()

        return [row[0] for row in rows]

    def describe_node(self, fqn: str) -> Dict[str, str]:
        database, schema, table, column = parse_fqn(fqn)
        return {
            "database": database,
            "schema": schema,
            "table": table,
            "column": column,
        }
    
    def _traverse(
            self,
            start_node: str,
            *,
            direction: str,
            max_depth: Optional[int],
        ) -> List[LineageTraversalEdge]:
            initialize_database()
            max_depth = max_depth or settings.default_max_depth
            results: List[LineageTraversalEdge] = []
    
            with connect() as conn:
                queue: Deque[tuple[str, int, List[str]]] = deque([(start_node, 0, [start_node])])
                visited: Set[str] = {start_node}
    
                while queue:
                    current, depth, path = queue.popleft()
                    if depth >= max_depth:
                        continue
    
                    if direction == "upstream":
                        rows = conn.execute(
                            f"""
                            SELECT pipeline_name, source_fqn, target_fqn, transformation, condition
                            FROM {settings.lineage_edges_table}
                            WHERE target_fqn = ?
                            """,
                            [current],
                        ).fetchall()
                    elif direction == "downstream":
                        rows = conn.execute(
                            f"""
                            SELECT pipeline_name, source_fqn, target_fqn, transformation, condition
                            FROM {settings.lineage_edges_table}
                            WHERE source_fqn = ?
                            """,
                            [current],
                        ).fetchall()
                    else:
                        raise ValueError("Direction must be 'upstream' or 'downstream'")
    
                    for pipeline_name, source_fqn, target_fqn, transformation, condition in rows:
                        next_node = source_fqn if direction == "upstream" else target_fqn
                        edge_path = path + [next_node]
                        results.append(
                            LineageTraversalEdge(
                                depth=depth + 1,
                                pipeline_name=pipeline_name,
                                source_fqn=source_fqn,
                                target_fqn=target_fqn,
                                transformation=transformation,
                                condition=condition,
                                path=edge_path,
                            )
                        )
    
                        if next_node not in visited:
                            visited.add(next_node)
                            queue.append((next_node, depth + 1, edge_path))
    
            return results
    
    def _dfs_cycles(
            self,
            conn,
            start_node: str,
            current_node: str,
            stack: List[str],
            cycles: Set[tuple[str, ...]],
        ) -> None:
            rows = conn.execute(
                f"SELECT target_fqn FROM {settings.lineage_edges_table} WHERE source_fqn = ?",
                [current_node],
            ).fetchall()
    
            for (neighbor,) in rows:
                if neighbor == start_node and len(stack) > 1:
                    cycles.add(tuple(stack + [neighbor]))
                elif neighbor not in stack:
                    stack.append(neighbor)
                    self._dfs_cycles(conn, start_node, neighbor, stack, cycles)
                    stack.pop()