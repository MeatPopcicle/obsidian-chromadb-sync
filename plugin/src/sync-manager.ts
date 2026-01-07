// ════════════════════════════════════════════════════════════════════════════
// Sync Manager
// ════════════════════════════════════════════════════════════════════════════

import { App, TFile, TFolder } from "obsidian";
import type { ChromaDBSyncSettings } from "./settings";
import { ChromaDBClient, ChunkMetadata } from "./chromadb-client";
import { parseMarkdown, ParsedDocument } from "./parser";
import type { DebugLogger } from "./debug-logger";

// ─────────────────────────────────────────────────────────────────────────────
// Sync Manager
// ─────────────────────────────────────────────────────────────────────────────

export class SyncManager {
    private app:          App;
    private settings:     ChromaDBSyncSettings;
    private chromaClient: ChromaDBClient;
    private logger:       DebugLogger | null;
    private dirtyFiles:   Set<string> = new Set();
    private deletedFiles: Set<string> = new Set();

    constructor(app: App, settings: ChromaDBSyncSettings, chromaClient: ChromaDBClient, logger?: DebugLogger) {
        this.app          = app;
        this.settings     = settings;
        this.chromaClient = chromaClient;
        this.logger       = logger || null;
        this.log("SyncManager initialized");
    }

    private log(message: string, data?: unknown): void {
        if (this.logger) {
            this.logger.debug(`[SyncManager] ${message}`, data);
        }
    }

    updateSettings(settings: ChromaDBSyncSettings): void {
        this.settings = settings;
        this.log("Settings updated");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Dirty Tracking
    // ─────────────────────────────────────────────────────────────────────────

    markDirty(file: TFile): void {
        if (this.shouldExclude(file.path)) {
            this.log("File excluded from dirty tracking", { path: file.path });
            return;
        }
        this.dirtyFiles.add(file.path);
        this.log("File marked dirty", { path: file.path, dirtyCount: this.dirtyFiles.size });
    }

    markDeleted(path: string): void {
        this.dirtyFiles.delete(path);
        this.deletedFiles.add(path);
        this.log("File marked deleted", { path, deletedCount: this.deletedFiles.size });
    }

    getDirtyCount(): number {
        return this.dirtyFiles.size + this.deletedFiles.size;
    }

    clearDirty(): void {
        this.dirtyFiles.clear();
        this.deletedFiles.clear();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Inclusion / Exclusion Logic
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Check if a file path should be included in sync.
     * Public method for use by main plugin.
     */
    isFileIncluded(path: string): boolean {
        return !this.shouldExclude(path);
    }

    /**
     * Get list of all files that would be synced with current settings.
     * Used for dry run preview.
     */
    getFilesToSync(): string[] {
        const files = this.app.vault.getMarkdownFiles();
        return files
            .filter((file) => !this.shouldExclude(file.path))
            .map((file) => file.path)
            .sort();
    }

    private shouldExclude(path: string): boolean {
        // ─────────────────────────────────────────────────────────────────────
        // Include folders check (whitelist) - if set, file must be in one
        // ─────────────────────────────────────────────────────────────────────
        if (this.settings.includeFolders.length > 0) {
            let inIncludedFolder = false;
            for (const folder of this.settings.includeFolders) {
                if (path.startsWith(folder + "/") || path === folder) {
                    inIncludedFolder = true;
                    break;
                }
            }
            if (!inIncludedFolder) {
                return true;  // Not in any included folder = exclude
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Exclude folders check (blacklist)
        // ─────────────────────────────────────────────────────────────────────
        for (const folder of this.settings.excludeFolders) {
            if (path.startsWith(folder + "/") || path === folder) {
                return true;
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Pattern exclusions (simple glob matching)
        // ─────────────────────────────────────────────────────────────────────
        for (const pattern of this.settings.excludePatterns) {
            if (this.matchesPattern(path, pattern)) {
                return true;
            }
        }

        return false;
    }

    private matchesPattern(path: string, pattern: string): boolean {
        // Convert simple glob to regex
        // Supports: *, **, ?
        const regexPattern = pattern
            .replace(/\*\*/g, "<<<DOUBLESTAR>>>")
            .replace(/\*/g, "[^/]*")
            .replace(/<<<DOUBLESTAR>>>/g, ".*")
            .replace(/\?/g, ".");

        const regex = new RegExp(`^${regexPattern}$`);
        return regex.test(path);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Sync Operations
    // ─────────────────────────────────────────────────────────────────────────

    async syncFile(file: TFile): Promise<void> {
        this.log("Syncing file", { path: file.path });

        const content = await this.app.vault.read(file);
        const parsed  = parseMarkdown(content, {
            chunkByHeaders: this.settings.chunkByHeaders,
            maxChunkSize:   this.settings.maxChunkSize,
        });

        this.log("File parsed", {
            path:       file.path,
            chunks:     parsed.chunks.length,
            wikilinks:  parsed.wikilinks.length,
            tags:       parsed.tags.length,
        });

        // Delete existing chunks for this file first
        await this.chromaClient.deleteBySource(file.path);

        // Build chunks with metadata
        const ids:       string[]        = [];
        const documents: string[]        = [];
        const metadatas: ChunkMetadata[] = [];

        const totalChunks = parsed.chunks.length;

        for (let i = 0; i < parsed.chunks.length; i++) {
            const chunk = parsed.chunks[i];

            // Skip empty chunks
            if (!chunk.content.trim()) continue;

            const id       = this.generateChunkId(file.path, i);
            const metadata = this.buildMetadata(file, parsed, chunk, i, totalChunks);

            ids.push(id);
            documents.push(chunk.content);
            metadatas.push(metadata);
        }

        if (ids.length > 0) {
            await this.chromaClient.addDocuments(ids, documents, metadatas);
            this.log("File synced to ChromaDB", { path: file.path, chunksAdded: ids.length });
        } else {
            this.log("No chunks to sync (file empty or all chunks empty)", { path: file.path });
        }
    }

    async syncDirtyFiles(): Promise<number> {
        this.log("Starting dirty file sync", {
            dirtyCount:   this.dirtyFiles.size,
            deletedCount: this.deletedFiles.size,
        });

        let syncedCount = 0;

        // Handle deletions
        for (const path of this.deletedFiles) {
            this.log("Deleting from ChromaDB", { path });
            await this.chromaClient.deleteBySource(path);
            syncedCount++;
        }

        // Handle modifications
        for (const path of this.dirtyFiles) {
            const file = this.app.vault.getAbstractFileByPath(path);
            if (file instanceof TFile) {
                await this.syncFile(file);
                syncedCount++;
            }
        }

        this.clearDirty();
        this.log("Dirty file sync complete", { syncedCount });
        return syncedCount;
    }

    async syncAllFiles(): Promise<number> {
        const files = this.app.vault.getMarkdownFiles();
        const filesToSync = files.filter((file) => this.isFileIncluded(file.path));

        this.log("Starting full sync", {
            totalFiles:   files.length,
            filesToSync:  filesToSync.length,
            excluded:     files.length - filesToSync.length,
        });

        let syncedCount = 0;

        // Process in batches to avoid overwhelming the server
        const BATCH_SIZE = 10;

        for (let i = 0; i < filesToSync.length; i += BATCH_SIZE) {
            const batch = filesToSync.slice(i, i + BATCH_SIZE);
            this.log("Processing batch", { batchStart: i, batchSize: batch.length });

            for (const file of batch) {
                try {
                    await this.syncFile(file);
                    syncedCount++;
                } catch (error) {
                    this.logger?.error(`Failed to sync ${file.path}`, error);
                }
            }

            // Small delay between batches
            if (i + BATCH_SIZE < filesToSync.length) {
                await this.delay(100);
            }
        }

        this.clearDirty();
        this.log("Full sync complete", { syncedCount });
        return syncedCount;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Metadata Building
    // ─────────────────────────────────────────────────────────────────────────

    private buildMetadata(
        file:        TFile,
        parsed:      ParsedDocument,
        chunk:       { content: string; headerPath: string; chunkIndex: number },
        index:       number,
        totalChunks: number
    ): ChunkMetadata {
        const metadata: ChunkMetadata = {
            source:         file.path,
            filename:       file.basename,
            chunk_index:    index,
            total_chunks:   totalChunks,
            header_path:    chunk.headerPath,
            outgoing_links: JSON.stringify(parsed.wikilinks),
            tags:           JSON.stringify(parsed.tags),
        };

        // Add frontmatter fields (ChromaDB only supports primitive types)
        if (this.settings.includeFrontmatter) {
            for (const [key, value] of Object.entries(parsed.frontmatter)) {
                if (this.isValidMetadataValue(value)) {
                    // Prefix frontmatter keys to avoid collisions
                    metadata[`fm_${key}`] = value as string | number | boolean;
                } else if (Array.isArray(value)) {
                    // Store arrays as JSON strings
                    metadata[`fm_${key}`] = JSON.stringify(value);
                }
            }
        }

        return metadata;
    }

    private isValidMetadataValue(value: unknown): boolean {
        return (
            typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Utilities
    // ─────────────────────────────────────────────────────────────────────────

    private generateChunkId(path: string, chunkIndex: number): string {
        // Create a deterministic ID from path and chunk index
        const sanitized = path.replace(/[^a-zA-Z0-9_/-]/g, "_");
        return `${sanitized}_chunk_${chunkIndex}`;
    }

    private delay(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
}
