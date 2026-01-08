// ════════════════════════════════════════════════════════════════════════════
// Sync Manager
// Now uses backend API which handles parsing, chunking, and embeddings
// ════════════════════════════════════════════════════════════════════════════

import { App, TFile } from "obsidian";
import type { ChromaDBSyncSettings } from "./settings";
import { ChromaDBClient } from "./chromadb-client";
import type { DebugLogger } from "./debug-logger";

// ─────────────────────────────────────────────────────────────────────────────
// Supported file types
// ─────────────────────────────────────────────────────────────────────────────

const MARKDOWN_EXTENSIONS = ["md"];
const PDF_EXTENSIONS      = ["pdf"];

// ─────────────────────────────────────────────────────────────────────────────
// Folder Tag Utilities
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Strip common prefixes from folder names.
 * Handles patterns like:
 *   - "01_BCM11"    → "BCM11"
 *   - "1.2.3 Docs"  → "Docs"
 *   - "_Archive"    → "Archive"
 *   - "BCM11"       → "BCM11" (no prefix)
 */
function stripFolderPrefix(folderName: string): string {
    // Pattern: digits/dots followed by underscore or space, OR lone underscore
    // ^([\d.]+[_\s]|_) - one or more digits/dots then separator, or just underscore
    return folderName.replace(/^([\d.]+[_\s]|_)/, "").trim();
}

/**
 * Extract folder tag from a file path.
 * Uses the immediate parent folder with prefix stripped.
 */
function getFolderTag(filePath: string): string {
    const parts = filePath.split("/");

    // If file is at root level, no folder tag
    if (parts.length < 2) {
        return "";
    }

    // Get immediate parent folder
    const parentFolder = parts[parts.length - 2];
    return stripFolderPrefix(parentFolder);
}

function isMarkdownFile(path: string): boolean {
    const ext = path.split(".").pop()?.toLowerCase() || "";
    return MARKDOWN_EXTENSIONS.includes(ext);
}

function isPdfFile(path: string): boolean {
    const ext = path.split(".").pop()?.toLowerCase() || "";
    return PDF_EXTENSIONS.includes(ext);
}

function isSupportedFile(path: string): boolean {
    return isMarkdownFile(path) || isPdfFile(path);
}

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
    private cancelRequested: boolean = false;
    private isSyncing:       boolean = false;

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
        if (!isSupportedFile(file.path)) {
            return;
        }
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
    // Sync Control
    // ─────────────────────────────────────────────────────────────────────────

    requestCancel(): void {
        if (this.isSyncing) {
            this.cancelRequested = true;
            this.log("Cancel requested");
        }
    }

    isCurrentlySyncing(): boolean {
        return this.isSyncing;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Inclusion / Exclusion Logic
    // ─────────────────────────────────────────────────────────────────────────

    isFileIncluded(path: string): boolean {
        if (!isSupportedFile(path)) {
            return false;
        }
        return !this.shouldExclude(path);
    }

    getFilesToSync(): string[] {
        const allFiles = this.app.vault.getFiles();
        return allFiles
            .filter((file) => isSupportedFile(file.path) && !this.shouldExclude(file.path))
            .map((file) => file.path)
            .sort();
    }

    private shouldExclude(path: string): boolean {
        // ─────────────────────────────────────────────────────────────────────
        // Include folders check (whitelist)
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
                return true;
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
        // Pattern exclusions
        // ─────────────────────────────────────────────────────────────────────
        for (const pattern of this.settings.excludePatterns) {
            if (this.matchesPattern(path, pattern)) {
                return true;
            }
        }

        return false;
    }

    private matchesPattern(path: string, pattern: string): boolean {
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

    async syncFile(file: TFile): Promise<number> {
        this.log("Syncing file", { path: file.path });

        if (isMarkdownFile(file.path)) {
            return await this.syncMarkdownFile(file);
        } else if (isPdfFile(file.path)) {
            return await this.syncPdfFile(file);
        }

        this.log("Unsupported file type", { path: file.path });
        return 0;
    }

    private async syncMarkdownFile(file: TFile): Promise<number> {
        const content   = await this.app.vault.read(file);
        const folderTag = getFolderTag(file.path);

        const result = await this.chromaClient.syncMarkdown(
            file.path,
            content,
            this.settings.chunkByHeaders,
            this.settings.maxChunkSize,
            folderTag
        );

        this.log("Markdown synced", { path: file.path, chunks: result.chunks, folderTag });
        return result.chunks;
    }

    private async syncPdfFile(file: TFile): Promise<number> {
        const data      = await this.app.vault.readBinary(file);
        const folderTag = getFolderTag(file.path);

        const result = await this.chromaClient.syncPdf(
            file.path,
            data,
            1000,  // chunk_size
            200,   // chunk_overlap
            folderTag
        );

        this.log("PDF synced", { path: file.path, chunks: result.chunks, folderTag });
        return result.chunks;
    }

    async syncDirtyFiles(): Promise<number> {
        this.log("Starting dirty file sync", {
            dirtyCount:   this.dirtyFiles.size,
            deletedCount: this.deletedFiles.size,
        });

        let syncedCount = 0;

        // Handle deletions
        for (const path of this.deletedFiles) {
            this.log("Deleting from backend", { path });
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

    async syncAllFiles(
        onProgress?: (current: number, total: number, fileName: string) => void
    ): Promise<number> {
        if (this.isSyncing) {
            this.log("Sync already in progress");
            return 0;
        }

        this.isSyncing = true;
        this.cancelRequested = false;

        const allFiles    = this.app.vault.getFiles();
        const filesToSync = allFiles.filter((file) => this.isFileIncluded(file.path));
        const totalFiles  = filesToSync.length;

        this.log("Starting full sync", {
            totalFiles:  allFiles.length,
            filesToSync: totalFiles,
            excluded:    allFiles.length - totalFiles,
        });

        let syncedCount  = 0;
        let chunksTotal  = 0;
        const BATCH_SIZE = 10;

        try {
            for (let i = 0; i < filesToSync.length; i += BATCH_SIZE) {
                // Check for cancellation
                if (this.cancelRequested) {
                    this.log("Sync cancelled by user", { syncedCount, totalFiles });
                    break;
                }

                const batch = filesToSync.slice(i, i + BATCH_SIZE);
                this.log("Processing batch", { batchStart: i, batchSize: batch.length });

                for (const file of batch) {
                    if (this.cancelRequested) break;

                    try {
                        onProgress?.(syncedCount + 1, totalFiles, file.name);
                        const chunks = await this.syncFile(file);
                        chunksTotal += chunks;
                        syncedCount++;
                    } catch (error) {
                        this.logger?.error(`Failed to sync ${file.path}`, error);
                        syncedCount++;  // Still count it to keep progress moving
                    }
                }

                // Small delay between batches
                if (i + BATCH_SIZE < filesToSync.length && !this.cancelRequested) {
                    await this.delay(100);
                }
            }
        } finally {
            this.isSyncing = false;
            this.cancelRequested = false;
        }

        this.clearDirty();
        this.log("Full sync complete", { syncedCount, chunksTotal, cancelled: this.cancelRequested });
        return syncedCount;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Utilities
    // ─────────────────────────────────────────────────────────────────────────

    private delay(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
}
