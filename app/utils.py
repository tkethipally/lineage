from __future__ import annotations

from typing import Iterable, Optional, Tuple


def normalize_identifier(identifier: Optional[str]) -> Optional[str]:
    """Lowercase and trim identifiers while preserving NULLs."""

    if identifier is None:
        return None
    normalized = identifier.strip().lower()
    return normalized or None


def compose_fqn(database: Optional[str], schema: Optional[str], table: Optional[str], column: Optional[str]) -> str:
    """Compose a fully-qualified column name using safe placeholders for missing pieces."""

    if column is None or not column.strip():
        raise ValueError("column name is required to compose a fully-qualified identifier")
    if table is None or not table.strip():
        raise ValueError("table name is required to compose a fully-qualified identifier")

    parts: Iterable[str] = (
        normalize_identifier(database) or "*",
        normalize_identifier(schema) or "*",
        normalize_identifier(table) or "*",
        normalize_identifier(column) or "*",
    )
    return ".".join(parts)


def parse_fqn(fqn: str) -> Tuple[str, str, str, str]:
    """Split the fully-qualified name into its database / schema / table / column components."""

    components = fqn.split(".")
    if len(components) != 4:
        raise ValueError(f"Unexpected column identifier format: {fqn}")
    return tuple(component if component != "*" else "" for component in components)  # type: ignore[return-value]
