// ════════════════════════════════════════════════════════════════════════════
// ChromaDB Sync - Obsidian Plugin
// ════════════════════════════════════════════════════════════════════════════

import { App, Modal, Plugin, Notice, Setting, TFile } from "obsidian";
import { ChromaDBSyncSettings, DEFAULT_SETTINGS, ChromaDBSyncSettingTab } from "./settings";
import { ChromaDBClient } from "./chromadb-client";
import { SyncManager } from "./sync-manager";
import { DebugLogger } from "./debug-logger";

export default class ChromaDBSyncPlugin extends Plugin {
    settings:       ChromaDBSyncSettings;
    syncManager:    SyncManager;
    chromaClient:   ChromaDBClient;
    logger:         DebugLogger;
    syncInterval:   number | null = null;
    statusBarItem:  HTMLElement | null = null;

    async onload() {
        // Initialize logger first so we can log everything
        this.logger = new DebugLogger(this);

        await this.loadSettings();

        // Enable logger based on settings
        this.logger.setEnabled(this.settings.debugEnabled);
        this.logger.info("Plugin loading", {
            version:    this.manifest.version,
            vaultName:  this.app.vault.getName(),
        });

        // Initialize with resolved collection name
        const resolvedSettings = this.getResolvedSettings();
        this.logger.debug("Resolved settings", {
            collectionName: resolvedSettings.collectionName,
            chromaDbUrl:    resolvedSettings.chromaDbUrl,
            syncEnabled:    resolvedSettings.syncEnabled,
        });

        this.chromaClient = new ChromaDBClient(resolvedSettings, this.logger);
        this.syncManager  = new SyncManager(this.app, this.settings, this.chromaClient, this.logger);

        // ─────────────────────────────────────────────────────────────────────
        // Status bar
        // ─────────────────────────────────────────────────────────────────────
        this.statusBarItem = this.addStatusBarItem();
        this.updateStatusBar();

        // ─────────────────────────────────────────────────────────────────────
        // Ribbon icon - manual sync trigger
        // ─────────────────────────────────────────────────────────────────────
        this.addRibbonIcon("database", "Sync to ChromaDB", async () => {
            await this.runManualSync();
        });

        // ─────────────────────────────────────────────────────────────────────
        // Commands
        // ─────────────────────────────────────────────────────────────────────
        this.addCommand({
            id:   "sync-vault-to-chromadb",
            name: "Sync included folders to ChromaDB (full sync)",
            callback: async () => {
                await this.runFullSync();
            },
        });

        this.addCommand({
            id:   "sync-current-file-to-chromadb",
            name: "Sync current file to ChromaDB",
            callback: async () => {
                if (!this.settings.syncEnabled) {
                    new Notice("Sync is disabled. Enable it in settings first.");
                    return;
                }
                const file = this.app.workspace.getActiveFile();
                if (file && file.extension === "md") {
                    if (!this.syncManager.isFileIncluded(file.path)) {
                        new Notice(`File not in included folders: ${file.path}`);
                        return;
                    }
                    await this.syncManager.syncFile(file);
                    new Notice(`Synced: ${file.basename}`);
                } else {
                    new Notice("No markdown file active");
                }
            },
        });

        this.addCommand({
            id:   "sync-modified-to-chromadb",
            name: "Sync modified files to ChromaDB",
            callback: async () => {
                await this.runManualSync();
            },
        });

        this.addCommand({
            id:   "preview-sync",
            name: "Preview sync (dry run)",
            callback: async () => {
                await this.runDryRun();
            },
        });

        this.addCommand({
            id:   "chromadb-delete-collection",
            name: "Delete ChromaDB collection (destructive)",
            callback: async () => {
                const confirmed = await this.confirmDelete();
                if (confirmed) {
                    await this.chromaClient.deleteCollection();
                    new Notice(`Deleted collection: ${this.getCollectionName()}`);
                }
            },
        });

        // ─────────────────────────────────────────────────────────────────────
        // Settings tab
        // ─────────────────────────────────────────────────────────────────────
        this.addSettingTab(new ChromaDBSyncSettingTab(this.app, this));

        // ─────────────────────────────────────────────────────────────────────
        // File event listeners - track dirty files (only if sync enabled)
        // ─────────────────────────────────────────────────────────────────────
        this.registerEvent(
            this.app.vault.on("modify", (file) => {
                if (!this.settings.syncEnabled) return;
                if (file instanceof TFile && file.extension === "md") {
                    this.syncManager.markDirty(file);
                }
            })
        );

        this.registerEvent(
            this.app.vault.on("delete", (file) => {
                if (!this.settings.syncEnabled) return;
                if (file instanceof TFile && file.extension === "md") {
                    this.syncManager.markDeleted(file.path);
                }
            })
        );

        this.registerEvent(
            this.app.vault.on("rename", (file, oldPath) => {
                if (!this.settings.syncEnabled) return;
                if (file instanceof TFile && file.extension === "md") {
                    this.syncManager.markDeleted(oldPath);
                    this.syncManager.markDirty(file);
                }
            })
        );

        // ─────────────────────────────────────────────────────────────────────
        // Start periodic sync if enabled
        // ─────────────────────────────────────────────────────────────────────
        this.startPeriodicSync();

        this.logger.info("Plugin loaded successfully");
    }

    async onunload() {
        this.stopPeriodicSync();
        this.logger.info("Plugin unloading");
        await this.logger.onunload();
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
        // Update clients with resolved settings
        const resolvedSettings = this.getResolvedSettings();
        this.chromaClient.updateSettings(resolvedSettings);
        this.syncManager.updateSettings(this.settings);
        // Restart periodic sync with new interval
        this.startPeriodicSync();
        this.updateStatusBar();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Settings Resolution
    // ─────────────────────────────────────────────────────────────────────────

    getVaultName(): string {
        return this.app.vault.getName();
    }

    getCollectionName(): string {
        return this.settings.collectionName || this.sanitizeCollectionName(this.getVaultName());
    }

    private sanitizeCollectionName(name: string): string {
        // ChromaDB collection names: alphanumeric, underscores, hyphens
        return name.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
    }

    private getResolvedSettings(): ChromaDBSyncSettings {
        return {
            ...this.settings,
            collectionName: this.getCollectionName(),
        };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Status Bar
    // ─────────────────────────────────────────────────────────────────────────

    updateStatusBar(): void {
        if (!this.statusBarItem) return;

        if (!this.settings.syncEnabled) {
            this.statusBarItem.setText("ChromaDB: OFF");
            this.statusBarItem.setAttribute("aria-label", "ChromaDB sync is disabled");
        } else {
            const dirtyCount = this.syncManager.getDirtyCount();
            if (dirtyCount > 0) {
                this.statusBarItem.setText(`ChromaDB: ${dirtyCount} pending`);
                this.statusBarItem.setAttribute("aria-label", `${dirtyCount} files waiting to sync`);
            } else {
                this.statusBarItem.setText("ChromaDB: idle");
                this.statusBarItem.setAttribute("aria-label", "ChromaDB sync is enabled and idle");
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Sync operations
    // ─────────────────────────────────────────────────────────────────────────

    async runManualSync(): Promise<void> {
        if (!this.settings.syncEnabled) {
            new Notice("Sync is disabled. Enable it in settings first.");
            return;
        }

        const count = this.syncManager.getDirtyCount();
        if (count === 0) {
            new Notice("No modified files to sync");
            return;
        }

        new Notice(`Syncing ${count} modified file(s)...`);
        this.updateStatusBar();

        try {
            const synced = await this.syncManager.syncDirtyFiles();
            new Notice(`Synced ${synced} file(s) to ChromaDB`);
            this.updateStatusBar();
        } catch (error) {
            new Notice(`Sync failed: ${error.message}`);
            console.error("ChromaDB sync error:", error);
        }
    }

    async runFullSync(): Promise<void> {
        if (!this.settings.syncEnabled) {
            new Notice("Sync is disabled. Enable it in settings first.");
            return;
        }

        const preview = this.syncManager.getFilesToSync();
        if (preview.length === 0) {
            new Notice("No files match your include/exclude settings");
            return;
        }

        new Notice(`Starting full vault sync (${preview.length} files)...`);
        try {
            const count = await this.syncManager.syncAllFiles();
            new Notice(`Full sync complete: ${count} files`);
            this.updateStatusBar();
        } catch (error) {
            new Notice(`Full sync failed: ${error.message}`);
            console.error("ChromaDB full sync error:", error);
        }
    }

    async runDryRun(): Promise<void> {
        const preview = this.syncManager.getFilesToSync();

        if (preview.length === 0) {
            new Notice("No files would be synced with current settings");
            return;
        }

        // Show preview modal
        const modal = new DryRunModal(this.app, preview, this.settings, this.getCollectionName());
        modal.open();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Periodic sync
    // ─────────────────────────────────────────────────────────────────────────

    startPeriodicSync(): void {
        this.stopPeriodicSync();

        // Don't start if sync disabled or periodic disabled
        if (!this.settings.syncEnabled || !this.settings.enablePeriodicSync) {
            return;
        }

        if (this.settings.syncIntervalMinutes <= 0) {
            return;
        }

        const intervalMs = this.settings.syncIntervalMinutes * 60 * 1000;
        this.syncInterval = window.setInterval(async () => {
            if (this.settings.syncEnabled && this.syncManager.getDirtyCount() > 0) {
                console.log("ChromaDB: Running periodic sync...");
                await this.syncManager.syncDirtyFiles();
                this.updateStatusBar();
            }
        }, intervalMs);

        this.registerInterval(this.syncInterval);
    }

    stopPeriodicSync(): void {
        if (this.syncInterval !== null) {
            window.clearInterval(this.syncInterval);
            this.syncInterval = null;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Utilities
    // ─────────────────────────────────────────────────────────────────────────

    async confirmDelete(): Promise<boolean> {
        return new Promise((resolve) => {
            const modal = new ConfirmModal(this.app, resolve);
            modal.open();
        });
    }
}

// ════════════════════════════════════════════════════════════════════════════
// Confirmation Modal
// ════════════════════════════════════════════════════════════════════════════

class ConfirmModal extends Modal {
    result: (value: boolean) => void;

    constructor(app: App, onResult: (value: boolean) => void) {
        super(app);
        this.result = onResult;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl("h2", { text: "Delete ChromaDB Collection?" });
        contentEl.createEl("p", {
            text: "This will permanently delete all synced data. You'll need to run a full sync to restore it.",
        });

        new Setting(contentEl)
            .addButton((btn) =>
                btn.setButtonText("Cancel").onClick(() => {
                    this.result(false);
                    this.close();
                })
            )
            .addButton((btn) =>
                btn
                    .setButtonText("Delete")
                    .setWarning()
                    .onClick(() => {
                        this.result(true);
                        this.close();
                    })
            );
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}

// ════════════════════════════════════════════════════════════════════════════
// Dry Run Preview Modal
// ════════════════════════════════════════════════════════════════════════════

class DryRunModal extends Modal {
    files:          string[];
    settings:       ChromaDBSyncSettings;
    collectionName: string;

    constructor(app: App, files: string[], settings: ChromaDBSyncSettings, collectionName: string) {
        super(app);
        this.files          = files;
        this.settings       = settings;
        this.collectionName = collectionName;
    }

    onOpen() {
        const { contentEl } = this;

        contentEl.createEl("h2", { text: "Sync Preview (Dry Run)" });

        // Summary
        const summary = contentEl.createEl("div", { cls: "chromadb-preview-summary" });
        summary.createEl("p", { text: `Collection: ${this.collectionName}` });
        summary.createEl("p", { text: `Files to sync: ${this.files.length}` });

        if (this.settings.includeFolders.length > 0) {
            summary.createEl("p", {
                text: `Include folders: ${this.settings.includeFolders.join(", ")}`,
            });
        } else {
            summary.createEl("p", { text: "Include folders: (entire vault)" });
        }

        if (this.settings.excludeFolders.length > 0) {
            summary.createEl("p", {
                text: `Exclude folders: ${this.settings.excludeFolders.join(", ")}`,
            });
        }

        // File list (scrollable)
        contentEl.createEl("h3", { text: "Files:" });
        const fileList = contentEl.createEl("div", {
            cls: "chromadb-file-list",
            attr: { style: "max-height: 300px; overflow-y: auto; font-size: 0.85em; font-family: monospace;" },
        });

        for (const file of this.files.slice(0, 100)) {
            fileList.createEl("div", { text: file });
        }

        if (this.files.length > 100) {
            fileList.createEl("div", {
                text: `... and ${this.files.length - 100} more`,
                attr: { style: "font-style: italic; color: var(--text-muted);" },
            });
        }

        // Close button
        new Setting(contentEl)
            .addButton((btn) =>
                btn.setButtonText("Close").onClick(() => {
                    this.close();
                })
            );
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}
