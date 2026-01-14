# ═══════════════════════════════════════════════════════════════════════════════
# ChromaDB Vector Store Implementation
# ═══════════════════════════════════════════════════════════════════════════════
"""
ChromaDB backend for the VectorStore abstraction.
"""

import logging
from typing import Optional, List, Dict, Any

import chromadb
from chromadb.config import Settings

from . import VectorStore, QueryResult, GetResult, CollectionInfo


logger = logging.getLogger(__name__)


# ───────────────────────────────────────────────────────────────────────────────
# ChromaDB Implementation
# ───────────────────────────────────────────────────────────────────────────────

class ChromaDBStore(VectorStore):
    """
    ChromaDB implementation of VectorStore.

    Args:
        host: ChromaDB server host
        port: ChromaDB server port
        settings: Optional ChromaDB Settings object
    """

    def __init__(
        self,
        host:     str = "localhost",
        port:     int = 8000,
        settings: Optional[Settings] = None
    ):
        self.host = host
        self.port = port

        logger.info(f"Connecting to ChromaDB at {host}:{port}")
        self.client = chromadb.HttpClient(host=host, port=port, settings=settings)

        # Cache for collection objects
        self._collections: Dict[str, chromadb.Collection] = {}

    def _get_collection(self, name: str) -> chromadb.Collection:
        """Get collection object, with caching."""
        if name not in self._collections:
            self._collections[name] = self.client.get_collection(name)
        return self._collections[name]

    def get_or_create_collection(
        self,
        name:     str,
        metadata: Optional[Dict[str, Any]] = None
    ) -> None:
        """Get or create a collection by name."""
        coll = self.client.get_or_create_collection(
            name=name,
            metadata=metadata
        )
        self._collections[name] = coll
        logger.info(f"Collection '{name}' ready (count: {coll.count()})")

    def delete_collection(self, name: str) -> None:
        """Delete a collection by name."""
        self.client.delete_collection(name)
        self._collections.pop(name, None)
        logger.info(f"Collection '{name}' deleted")

    def list_collections(self) -> List[CollectionInfo]:
        """List all collections with document counts."""
        collections = self.client.list_collections()
        return [
            CollectionInfo(name=c.name, count=c.count())
            for c in collections
        ]

    def count(self, collection: str) -> int:
        """Get document count for a collection."""
        return self._get_collection(collection).count()

    def add(
        self,
        collection: str,
        ids:        List[str],
        documents:  List[str],
        embeddings: List[List[float]],
        metadatas:  List[Dict[str, Any]]
    ) -> None:
        """Add documents to a collection."""
        coll = self._get_collection(collection)
        coll.add(
            ids=ids,
            documents=documents,
            embeddings=embeddings,
            metadatas=metadatas
        )

    def query(
        self,
        collection:      str,
        query_embedding: List[float],
        n_results:       int = 10,
        where:           Optional[Dict[str, Any]] = None
    ) -> List[QueryResult]:
        """Query collection with vector similarity search."""
        coll = self._get_collection(collection)

        results = coll.query(
            query_embeddings=[query_embedding],
            n_results=n_results,
            where=where,
            include=["documents", "metadatas", "distances"]
        )

        # Convert ChromaDB response to QueryResult list
        query_results = []
        if results["ids"] and results["ids"][0]:
            for i in range(len(results["ids"][0])):
                query_results.append(QueryResult(
                    id=results["ids"][0][i],
                    document=results["documents"][0][i],
                    distance=results["distances"][0][i],
                    metadata=results["metadatas"][0][i]
                ))

        return query_results

    def get(
        self,
        collection:   str,
        ids:          Optional[List[str]] = None,
        where:        Optional[Dict[str, Any]] = None,
        limit:        Optional[int] = None,
        offset:       Optional[int] = None,
        include_docs: bool = True
    ) -> GetResult:
        """Get documents by ID or filter."""
        coll = self._get_collection(collection)

        include = ["metadatas"]
        if include_docs:
            include.append("documents")

        results = coll.get(
            ids=ids,
            where=where,
            limit=limit,
            offset=offset,
            include=include
        )

        return GetResult(
            ids=results["ids"],
            documents=results.get("documents", []),
            metadatas=results["metadatas"]
        )

    def delete(
        self,
        collection: str,
        where:      Dict[str, Any]
    ) -> None:
        """Delete documents matching a filter."""
        coll = self._get_collection(collection)
        coll.delete(where=where)

    def heartbeat(self) -> bool:
        """Check if ChromaDB is healthy/connected."""
        self.client.heartbeat()
        return True
