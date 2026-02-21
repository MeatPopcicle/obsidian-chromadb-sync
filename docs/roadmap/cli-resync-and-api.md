# CLI Resync & Alternative Sync Interfaces

## Problem

Currently the only way to sync vault content to ChromaDB is from within the
Obsidian plugin. When data is lost (container recreation, volume issues, etc.),
recovery requires opening Obsidian and manually triggering a full sync.

## Architecture Constraint

The vault lives on the user's workstation. The backend runs on a remote server
(nautilus/10.10.10.30). The vault cannot be directly mounted into the backend
container without a network share (NFS/SMB), which adds complexity and fragility.

## Current Protection

- **Bind mount**: ChromaDB data at `/mnt/ssd/appdata/chromadb-obsidian/`
- **Daily backup**: Cron at 3am copies `chroma.sqlite3` to `/mnt/ssd/backups/chromadb/`
- **Recovery**: Restore SQLite file from backup, restart container

## Context

The plugin's `data.json` (stored at `<vault>/.obsidian/plugins/chromadb-sync/data.json`)
already contains all sync parameters:

- Include/exclude folders
- Chunk sizes and overlap settings
- Frontmatter/wikilink/tag extraction toggles
- Collection name and backend URL

The backend already has per-format ingestion endpoints:

```
POST /sync/markdown    POST /sync/pdf
POST /sync/xlsx        POST /sync/csv
POST /sync/docx
```

## Proposed Options

### Option 1: Backend Export/Import Endpoints

Add endpoints to backup and restore ChromaDB collection data directly,
without needing vault access:

```
POST /collections/{name}/export  →  JSON dump of all documents + metadata
POST /collections/{name}/import  ←  Restore from JSON dump
```

**Pros:** No vault access needed. Works entirely server-side. Could be
triggered by cron or monitoring. Portable backup format.
**Cons:** Backup is at the ChromaDB level, not the source files.

### Option 2: Standalone CLI Script (runs on workstation)

A CLI tool that runs where the vault lives, reads data.json for config,
and POSTs to the remote backend:

```bash
vault-sync --vault /path/to/vault --config data.json --backend http://nautilus:8002
```

**Pros:** Decoupled from Obsidian, can run headless, scriptable.
**Cons:** Duplicates parsing/chunking logic from the TypeScript plugin.
Must run on the machine with vault access.

### Option 3: Plugin Auto-Resync on Empty Collection

Plugin detects empty/missing collection on startup and automatically
triggers a full sync without manual intervention:

- On plugin load, check if collection exists and has documents
- If empty/missing, trigger full sync automatically
- Show a notice: "Collection was empty, running full sync..."

**Pros:** Fully automatic recovery when opening Obsidian after data loss.
**Cons:** Still requires opening Obsidian. Only handles "everything gone" case.

## Recommendation

- **Immediate**: SQLite backup/restore (already implemented)
- **Near-term**: Option 3 (auto-resync on empty) - small plugin change
- **Future**: Option 1 (export/import API) for portable backups
- **Future**: Option 2 (CLI) for headless/scripted workflows

## Status

Logged for future implementation.
