# Obsidian ChromaDB Sync

Sync your Obsidian vault to ChromaDB for semantic search, with MCP integration for Claude Code.

## Overview

This project provides:

1. **Obsidian Plugin** - Syncs vault contents (Markdown & PDF) to a ChromaDB backend
2. **Backend API** - FastAPI server handling ingestion, embeddings, and queries
3. **MCP Server** - Model Context Protocol server for Claude Code integration

## Architecture

```
┌─────────────────┐     HTTP      ┌─────────────────┐     HTTP      ┌─────────────────┐
│  Obsidian       │ ──────────── │  Backend API    │ ──────────── │  ChromaDB       │
│  Plugin         │    :8002     │  (FastAPI)      │    :8000     │  (Vector DB)    │
└─────────────────┘              └─────────────────┘              └─────────────────┘
                                        │
                                        │ HTTP (Ollama)
                                        ▼
                                 ┌─────────────────┐
                                 │  Ollama         │
                                 │  (LLM for RAG)  │
                                 └─────────────────┘

┌─────────────────┐     SSE      ┌─────────────────┐
│  Claude Code    │ ──────────── │  MCP Server     │ ─────── Backend API
│                 │    :8004     │  (FastAPI/SSE)  │
└─────────────────┘              └─────────────────┘
```

## Quick Start

### 1. Deploy the Stack

```bash
docker compose up -d
```

This starts:
- ChromaDB on port 8003 (internal 8000)
- Backend API on port 8002
- MCP Server on port 8004

### 2. Install the Obsidian Plugin

Copy `plugin/` contents to your vault's `.obsidian/plugins/chromadb-sync/` directory.

### 3. Configure Claude Code (Optional)

Create `.mcp.json` in your project:

```json
{
  "mcpServers": {
    "obsidian-chromadb": {
      "type": "sse",
      "url": "http://your-server:8004/sse"
    }
  }
}
```

## Components

### Plugin (`plugin/`)

Obsidian plugin written in TypeScript:
- Parses Markdown with header-based chunking
- Extracts frontmatter, wikilinks, and tags
- Syncs PDFs with page number tracking
- Folder-based tagging for filtered queries
- Incremental sync via content hashing

### Backend (`backend/`)

FastAPI server with GPU support:
- Generates embeddings using sentence-transformers
- Stores vectors in ChromaDB
- RAG synthesis via Ollama
- Graph queries (outgoing/incoming links)

### MCP Server (`mcp-server/`)

Two versions:
- `obsidian_mcp.py` - stdio transport (local use)
- `obsidian_mcp_sse.py` - SSE transport (Docker/remote)

Available tools:
- `search_vault` - Semantic search with folder_tag filtering
- `synthesize_answer` - RAG-powered Q&A
- `list_collections` - Show available collections
- `list_folder_tags` - List folder tags for filtering
- `get_file_chunks` - Get all chunks for a file

## Configuration

### Backend Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CHROMADB_URL` | `http://localhost:8000` | ChromaDB server URL |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server URL |
| `OLLAMA_MODEL` | `llama3.2:latest` | Model for RAG synthesis |
| `EMBEDDING_MODEL` | `all-MiniLM-L6-v2` | Sentence transformer model |
| `HNSW_SPACE` | `cosine` | Vector similarity metric |
| `LOG_LEVEL` | `INFO` | Logging level |

### MCP Server Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `OBSIDIAN_SYNC_URL` | `http://localhost:8002` | Backend API URL |
| `MCP_PORT` | `8003` | SSE server port |
| `LOG_LEVEL` | `INFO` | Logging level |

### Plugin Settings

Configurable via Obsidian settings UI:
- Backend URL
- Collection name
- Sync interval
- Chunk size and strategy
- Folder inclusions/exclusions
- PDF sync options

## Schema Versioning

Every chunk includes metadata for future migrations:
- `schema_version` - Current: "1.0"
- `embedding_model` - Model used for embeddings

Collections also store this in their metadata.

## Development

### Plugin Development

```bash
cd plugin
npm install
npm run dev    # Watch mode
npm run build  # Production build
```

### Backend Development

```bash
cd backend
pip install -r requirements.txt
uvicorn server:app --reload --port 8002
```

## Documentation

See `docs/` for detailed documentation:
- [Architecture](docs/architecture.md)
- [Plugin Guide](docs/plugin.md)
- [Backend API](docs/backend.md)
- [MCP Integration](docs/mcp.md)

## License

MIT
