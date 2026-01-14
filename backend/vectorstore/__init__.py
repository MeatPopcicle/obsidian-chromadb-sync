# ═══════════════════════════════════════════════════════════════════════════════
# VectorStore Abstraction Layer
# ═══════════════════════════════════════════════════════════════════════════════
"""
Abstract interface for vector database backends.

Supported backends:
- ChromaDB (default)
- Qdrant
- More to come...
"""

from typing import Protocol, Optional, List, Dict, Any, TypedDict, runtime_checkable
from dataclasses import dataclass


# ───────────────────────────────────────────────────────────────────────────────
# Data Types
# ───────────────────────────────────────────────────────────────────────────────

@dataclass
class QueryResult:
    """Single result from a vector query."""
    id:       str
    document: str
    distance: float
    metadata: Dict[str, Any]


@dataclass
class GetResult:
    """Result from getting documents by ID or filter."""
    ids:       List[str]
    documents: List[str]
    metadatas: List[Dict[str, Any]]


class CollectionInfo(TypedDict):
    """Information about a collection."""
    name:  str
    count: int


# ───────────────────────────────────────────────────────────────────────────────
# VectorStore Protocol
# ───────────────────────────────────────────────────────────────────────────────

@runtime_checkable
class VectorStore(Protocol):
    """
    Abstract interface for vector database backends.

    All vector store implementations must implement this protocol.
    """

    def get_or_create_collection(
        self,
        name:     str,
        metadata: Optional[Dict[str, Any]] = None
    ) -> None:
        """
        Get or create a collection by name.

        Args:
            name: Collection name
            metadata: Optional collection metadata (e.g., hnsw:space)
        """
        ...

    def delete_collection(self, name: str) -> None:
        """Delete a collection by name."""
        ...

    def list_collections(self) -> List[CollectionInfo]:
        """List all collections with document counts."""
        ...

    def count(self, collection: str) -> int:
        """Get document count for a collection."""
        ...

    def add(
        self,
        collection: str,
        ids:        List[str],
        documents:  List[str],
        embeddings: List[List[float]],
        metadatas:  List[Dict[str, Any]]
    ) -> None:
        """
        Add documents to a collection.

        Args:
            collection: Collection name
            ids: Document IDs
            documents: Document texts
            embeddings: Pre-computed embeddings
            metadatas: Document metadata
        """
        ...

    def query(
        self,
        collection:       str,
        query_embedding:  List[float],
        n_results:        int = 10,
        where:            Optional[Dict[str, Any]] = None
    ) -> List[QueryResult]:
        """
        Query collection with vector similarity search.

        Args:
            collection: Collection name
            query_embedding: Query vector
            n_results: Number of results to return
            where: Optional metadata filter

        Returns:
            List of QueryResult sorted by distance (ascending)
        """
        ...

    def get(
        self,
        collection:     str,
        ids:            Optional[List[str]] = None,
        where:          Optional[Dict[str, Any]] = None,
        limit:          Optional[int] = None,
        offset:         Optional[int] = None,
        include_docs:   bool = True
    ) -> GetResult:
        """
        Get documents by ID or filter.

        Args:
            collection: Collection name
            ids: Optional list of IDs to fetch
            where: Optional metadata filter
            limit: Max results
            offset: Skip first N results
            include_docs: Whether to include document text

        Returns:
            GetResult with ids, documents, and metadatas
        """
        ...

    def delete(
        self,
        collection: str,
        where:      Dict[str, Any]
    ) -> None:
        """
        Delete documents matching a filter.

        Args:
            collection: Collection name
            where: Metadata filter for deletion
        """
        ...

    def heartbeat(self) -> bool:
        """
        Check if the vector store is healthy/connected.

        Returns:
            True if healthy, raises exception otherwise
        """
        ...


# ───────────────────────────────────────────────────────────────────────────────
# Factory
# ───────────────────────────────────────────────────────────────────────────────

def create_vectorstore(
    backend: str = "chromadb",
    **kwargs
) -> VectorStore:
    """
    Factory function to create a VectorStore instance.

    Args:
        backend: Backend type ("chromadb", "qdrant")
        **kwargs: Backend-specific configuration

    Returns:
        VectorStore instance
    """
    if backend == "chromadb":
        from .chromadb import ChromaDBStore
        return ChromaDBStore(**kwargs)
    elif backend == "qdrant":
        from .qdrant import QdrantStore
        return QdrantStore(**kwargs)
    else:
        raise ValueError(f"Unknown vector store backend: {backend}")
