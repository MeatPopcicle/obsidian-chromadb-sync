// ════════════════════════════════════════════════════════════════════════════
// ChromaDB Sync - Obsidian Plugin
// ════════════════════════════════════════════════════════════════════════════

import { App, Modal, Plugin, Notice, Setting, TFile, TFolder, Menu } from "obsidian";
import { ChromaDBSyncSettings, DEFAULT_SETTINGS, ChromaDBSyncSettingTab } from "./settings";
import { ChromaDBClient } from "./chromadb-client";
import { SyncManager } from "./sync-manager";
import { DebugLogger } from "./debug-logger";
import { ChromaDBView, VIEW_TYPE_CHROMADB } from "./chat-view";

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
        // Register sidebar view
        // ─────────────────────────────────────────────────────────────────────
        this.registerView(
            VIEW_TYPE_CHROMADB,
            (leaf) => new ChromaDBView(leaf, this)
        );

        // ─────────────────────────────────────────────────────────────────────
        // Ribbon icons
        // ─────────────────────────────────────────────────────────────────────
        this.addRibbonIcon("brain", "ChromaDB Assistant", () => {
            this.toggleView();
        });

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

        this.addCommand({
            id:   "search-chromadb",
            name: "Search vault (semantic)",
            callback: async () => {
                new SearchModal(this.app, this).open();
            },
        });

        this.addCommand({
            id:   "stop-sync",
            name: "Stop current sync",
            callback: () => {
                if (this.syncManager.isCurrentlySyncing()) {
                    this.syncManager.requestCancel();
                    new Notice("Stopping sync...");
                } else {
                    new Notice("No sync in progress");
                }
            },
        });

        this.addCommand({
            id:   "toggle-chromadb-panel",
            name: "Toggle ChromaDB panel",
            callback: () => {
                this.toggleView();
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
        // File explorer context menu
        // ─────────────────────────────────────────────────────────────────────
        this.registerEvent(
            this.app.workspace.on("file-menu", (menu: Menu, file) => {
                if (file instanceof TFolder) {
                    const folderPath = file.path;
                    const isIncluded = this.settings.includeFolders.includes(folderPath);

                    if (isIncluded) {
                        menu.addItem((item) => {
                            item.setTitle("Remove from ChromaDB sync")
                                .setIcon("folder-minus")
                                .onClick(async () => {
                                    this.settings.includeFolders = this.settings.includeFolders.filter(
                                        (f) => f !== folderPath
                                    );
                                    await this.saveSettings();
                                    new Notice(`Removed from sync: ${folderPath}`);
                                });
                        });
                    } else {
                        menu.addItem((item) => {
                            item.setTitle("Add to ChromaDB sync")
                                .setIcon("folder-plus")
                                .onClick(async () => {
                                    if (!this.settings.includeFolders.includes(folderPath)) {
                                        this.settings.includeFolders.push(folderPath);
                                        await this.saveSettings();
                                        new Notice(`Added to sync: ${folderPath}`);
                                    }
                                });
                        });
                    }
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
        this.app.workspace.detachLeavesOfType(VIEW_TYPE_CHROMADB);
        this.logger.info("Plugin unloading");
        await this.logger.onunload();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // View Toggle
    // ─────────────────────────────────────────────────────────────────────────

    async toggleView(): Promise<void> {
        const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_CHROMADB);

        if (leaves.length > 0) {
            // View exists - close it
            this.app.workspace.detachLeavesOfType(VIEW_TYPE_CHROMADB);
        } else {
            // View doesn't exist - create it in right sidebar
            const leaf = this.app.workspace.getRightLeaf(false);
            if (leaf) {
                await leaf.setViewState({
                    type:   VIEW_TYPE_CHROMADB,
                    active: true,
                });
                this.app.workspace.revealLeaf(leaf);
            }
        }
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

        new Notice(`Syncing ${preview.length} files...`);
        try {
            const count = await this.syncManager.syncAllFiles((current, total, fileName) => {
                if (this.statusBarItem) {
                    this.statusBarItem.setText(`Syncing ${current}/${total}: ${fileName}`);
                }
            });
            new Notice(`Sync complete: ${count} files`);
            this.updateStatusBar();
        } catch (error) {
            new Notice(`Sync failed: ${error.message}`);
            console.error("ChromaDB sync error:", error);
            this.updateStatusBar();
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

// ════════════════════════════════════════════════════════════════════════════
// Search Modal
// ════════════════════════════════════════════════════════════════════════════

class SearchModal extends Modal {
    plugin:          ChromaDBSyncPlugin;
    resultsEl:       HTMLElement;
    searchInput:     HTMLInputElement;
    synthesizeMode:  boolean = false;

    constructor(app: App, plugin: ChromaDBSyncPlugin) {
        super(app);
        this.plugin = plugin;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.addClass("chromadb-search-modal");

        contentEl.createEl("h2", { text: "Search Vault (Semantic)" });

        // ─────────────────────────────────────────────────────────────────────
        // Search Input
        // ─────────────────────────────────────────────────────────────────────
        const searchContainer = contentEl.createEl("div", { cls: "chromadb-search-container" });

        this.searchInput = searchContainer.createEl("input", {
            type:        "text",
            placeholder: "Enter search query...",
            cls:         "chromadb-search-input",
        });
        this.searchInput.style.width = "100%";
        this.searchInput.style.padding = "8px";
        this.searchInput.style.marginBottom = "12px";

        this.searchInput.addEventListener("keydown", async (e) => {
            if (e.key === "Enter") {
                await this.performSearch();
            }
        });

        // ─────────────────────────────────────────────────────────────────────
        // Controls Row: Synthesize toggle + Search button
        // ─────────────────────────────────────────────────────────────────────
        new Setting(contentEl)
            .setName("Use AI synthesis")
            .setDesc("Generate an answer using Ollama LLM")
            .addToggle((toggle) =>
                toggle.setValue(this.synthesizeMode).onChange((value) => {
                    this.synthesizeMode = value;
                })
            )
            .addButton((btn) =>
                btn.setButtonText("Search").onClick(async () => {
                    await this.performSearch();
                })
            );

        // ─────────────────────────────────────────────────────────────────────
        // Results Container
        // ─────────────────────────────────────────────────────────────────────
        this.resultsEl = contentEl.createEl("div", { cls: "chromadb-results" });
        this.resultsEl.style.maxHeight = "400px";
        this.resultsEl.style.overflowY = "auto";

        // Focus on input
        this.searchInput.focus();
    }

    async performSearch() {
        const query = this.searchInput.value.trim();
        if (!query) {
            return;
        }

        this.resultsEl.empty();

        if (this.synthesizeMode) {
            await this.performSynthesizedSearch(query);
        } else {
            await this.performRawSearch(query);
        }
    }

    async performSynthesizedSearch(query: string) {
        this.resultsEl.createEl("div", {
            text: "Generating answer with AI...",
            cls:  "chromadb-loading",
        });

        try {
            const model = this.plugin.settings.ollamaModel || undefined;
            const result = await this.plugin.chromaClient.synthesize(query, 5, model);
            this.resultsEl.empty();

            // ─────────────────────────────────────────────────────────────────
            // Answer section
            // ─────────────────────────────────────────────────────────────────
            const answerContainer = this.resultsEl.createEl("div", { cls: "chromadb-answer-container" });
            answerContainer.style.padding = "12px";
            answerContainer.style.marginBottom = "12px";
            answerContainer.style.borderRadius = "6px";
            answerContainer.style.backgroundColor = "var(--background-secondary)";
            answerContainer.style.border = "1px solid var(--background-modifier-border)";

            const answerHeader = answerContainer.createEl("div", { cls: "chromadb-answer-header" });
            answerHeader.style.fontWeight = "bold";
            answerHeader.style.marginBottom = "8px";
            answerHeader.style.color = "var(--text-accent)";
            answerHeader.setText(`AI Answer (${result.model})`);

            const answerText = answerContainer.createEl("div", { cls: "chromadb-answer-text" });
            answerText.style.whiteSpace = "pre-wrap";
            answerText.style.lineHeight = "1.5";
            answerText.setText(result.answer);

            if (result.token_count) {
                const tokenInfo = answerContainer.createEl("div", { cls: "chromadb-token-info" });
                tokenInfo.style.marginTop = "8px";
                tokenInfo.style.fontSize = "0.8em";
                tokenInfo.style.color = "var(--text-muted)";
                tokenInfo.setText(`Tokens: ${result.token_count}`);
            }

            // ─────────────────────────────────────────────────────────────────
            // Sources section
            // ─────────────────────────────────────────────────────────────────
            if (result.sources.length > 0) {
                const sourcesHeader = this.resultsEl.createEl("div", { cls: "chromadb-sources-header" });
                sourcesHeader.style.fontWeight = "bold";
                sourcesHeader.style.marginBottom = "8px";
                sourcesHeader.setText("Sources:");

                for (const source of result.sources) {
                    const sourceEl = this.resultsEl.createEl("div", { cls: "chromadb-source-item" });
                    sourceEl.style.padding = "6px 8px";
                    sourceEl.style.marginBottom = "4px";
                    sourceEl.style.borderRadius = "4px";
                    sourceEl.style.backgroundColor = "var(--background-secondary)";
                    sourceEl.style.cursor = "pointer";
                    sourceEl.style.display = "flex";
                    sourceEl.style.justifyContent = "space-between";

                    const nameEl = sourceEl.createEl("span");
                    nameEl.setText(source.filename);

                    const scoreEl = sourceEl.createEl("span");
                    scoreEl.style.color = "var(--text-muted)";
                    scoreEl.style.fontSize = "0.85em";
                    scoreEl.setText(`${(1 - source.distance).toFixed(3)}`);

                    // Click to open file
                    sourceEl.addEventListener("click", async () => {
                        const file = this.app.vault.getAbstractFileByPath(source.source);
                        if (file instanceof TFile) {
                            await this.app.workspace.getLeaf().openFile(file);
                            this.close();
                        } else {
                            new Notice(`File not found: ${source.source}`);
                        }
                    });

                    sourceEl.addEventListener("mouseenter", () => {
                        sourceEl.style.backgroundColor = "var(--background-modifier-hover)";
                    });
                    sourceEl.addEventListener("mouseleave", () => {
                        sourceEl.style.backgroundColor = "var(--background-secondary)";
                    });
                }
            }
        } catch (error) {
            this.resultsEl.empty();
            this.resultsEl.createEl("div", {
                text: `Synthesis failed: ${error.message}`,
                cls:  "chromadb-error",
                attr: { style: "color: var(--text-error);" },
            });
        }
    }

    async performRawSearch(query: string) {
        this.resultsEl.createEl("div", { text: "Searching...", cls: "chromadb-loading" });

        try {
            const results = await this.plugin.chromaClient.query(query, 10);
            this.resultsEl.empty();

            if (results.length === 0) {
                this.resultsEl.createEl("div", {
                    text: "No results found",
                    cls:  "chromadb-no-results",
                });
                return;
            }

            for (const result of results) {
                const resultEl = this.resultsEl.createEl("div", { cls: "chromadb-result-item" });
                resultEl.style.padding = "8px";
                resultEl.style.marginBottom = "8px";
                resultEl.style.borderRadius = "4px";
                resultEl.style.backgroundColor = "var(--background-secondary)";
                resultEl.style.cursor = "pointer";

                // Source file path
                const source = (result.metadata?.source as string) || "Unknown source";
                const sourceEl = resultEl.createEl("div", {
                    text: source,
                    cls:  "chromadb-result-source",
                });
                sourceEl.style.fontWeight = "bold";
                sourceEl.style.marginBottom = "4px";

                // Distance score
                const scoreEl = resultEl.createEl("div", {
                    text: `Relevance: ${(1 - result.distance).toFixed(3)}`,
                    cls:  "chromadb-result-score",
                });
                scoreEl.style.fontSize = "0.8em";
                scoreEl.style.color = "var(--text-muted)";

                // Content preview
                const preview = result.document.substring(0, 200) + (result.document.length > 200 ? "..." : "");
                const previewEl = resultEl.createEl("div", {
                    text: preview,
                    cls:  "chromadb-result-preview",
                });
                previewEl.style.fontSize = "0.9em";
                previewEl.style.marginTop = "4px";

                // Click to open file
                resultEl.addEventListener("click", async () => {
                    const file = this.app.vault.getAbstractFileByPath(source);
                    if (file instanceof TFile) {
                        await this.app.workspace.getLeaf().openFile(file);
                        this.close();
                    } else {
                        new Notice(`File not found: ${source}`);
                    }
                });

                // Hover effect
                resultEl.addEventListener("mouseenter", () => {
                    resultEl.style.backgroundColor = "var(--background-modifier-hover)";
                });
                resultEl.addEventListener("mouseleave", () => {
                    resultEl.style.backgroundColor = "var(--background-secondary)";
                });
            }
        } catch (error) {
            this.resultsEl.empty();
            this.resultsEl.createEl("div", {
                text:  `Search failed: ${error.message}`,
                cls:   "chromadb-error",
                attr:  { style: "color: var(--text-error);" },
            });
        }
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}
