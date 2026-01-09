// ════════════════════════════════════════════════════════════════════════════
// Settings
// ════════════════════════════════════════════════════════════════════════════

import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type ChromaDBSyncPlugin from "./main";
import { FolderListSetting } from "./folder-suggest";

// ─────────────────────────────────────────────────────────────────────────────
// Settings Interface
// ─────────────────────────────────────────────────────────────────────────────

export interface ChromaDBSyncSettings {
    syncEnabled:           boolean;
    debugEnabled:          boolean;
    chromaDbUrl:           string;
    collectionName:        string;
    ollamaModel:           string;
    enablePeriodicSync:    boolean;
    syncIntervalMinutes:   number;
    chunkByHeaders:        boolean;
    maxChunkSize:          number;
    includeFolders:        string[];
    excludeFolders:        string[];
    excludePatterns:       string[];
    includeFiles:          string[];      // Explicit file whitelist
    excludeFiles:          string[];      // Explicit file blacklist
    fileTags:              Record<string, string[]>;  // Additional tags per file
    fileTagOverrides:      Record<string, string[]>;  // Replace auto-tags for file
    includeFrontmatter:    boolean;
    includeWikilinks:      boolean;
    includeTags:           boolean;
    batchSyncSize:         number;
    batchSyncDelayMs:      number;
    pdfChunkSize:          number;
    pdfChunkOverlap:       number;
}

export const DEFAULT_SETTINGS: ChromaDBSyncSettings = {
    syncEnabled:           false,  // OFF by default - must explicitly enable
    debugEnabled:          true,   // ON by default during development
    chromaDbUrl:           "http://localhost:8002",
    collectionName:        "",     // Empty = will use vault name
    ollamaModel:           "",     // Empty = use backend default
    enablePeriodicSync:    false,  // OFF by default
    syncIntervalMinutes:   15,
    chunkByHeaders:        true,
    maxChunkSize:          2000,
    includeFolders:        [],     // Empty = sync entire vault
    excludeFolders:        [".obsidian", ".trash"],
    excludePatterns:       [],
    includeFiles:          [],     // Explicit file whitelist
    excludeFiles:          [],     // Explicit file blacklist
    fileTags:              {},     // Additional tags per file path
    fileTagOverrides:      {},     // Override auto-tags per file path
    includeFrontmatter:    true,
    includeWikilinks:      true,
    includeTags:           true,
    batchSyncSize:         20,
    batchSyncDelayMs:      2000,
    pdfChunkSize:          1000,
    pdfChunkOverlap:       200,
};

// ─────────────────────────────────────────────────────────────────────────────
// Settings Tab
// ─────────────────────────────────────────────────────────────────────────────

export class ChromaDBSyncSettingTab extends PluginSettingTab {
    plugin: ChromaDBSyncPlugin;

    constructor(app: App, plugin: ChromaDBSyncPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();

        // ═════════════════════════════════════════════════════════════════════
        // Master Control
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Sync Control" });

        const syncEnabledSetting = new Setting(containerEl)
            .setName("Enable sync")
            .setDesc("Master switch - sync is completely disabled when off")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.syncEnabled)
                    .onChange(async (value) => {
                        this.plugin.settings.syncEnabled = value;
                        await this.plugin.saveSettings();
                        this.plugin.updateStatusBar();
                    })
            );

        if (!this.plugin.settings.syncEnabled) {
            syncEnabledSetting.descEl.createEl("strong", {
                text: " (Currently disabled - no syncing will occur)",
                cls:  "mod-warning",
            });
        }

        // ═════════════════════════════════════════════════════════════════════
        // Folder Filtering
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Folder Filtering" });

        // ─────────────────────────────────────────────────────────────────────
        // Include Folders (with autocomplete)
        // ─────────────────────────────────────────────────────────────────────
        const includeFoldersSetting = new Setting(containerEl)
            .setName("Include folders")
            .setDesc("Only sync files in these folders. Leave empty to sync entire vault.");

        const includeFoldersContainer = includeFoldersSetting.settingEl.createEl("div", {
            cls: "setting-item-control-full",
        });

        new FolderListSetting({
            app:         this.app,
            containerEl: includeFoldersContainer,
            folders:     this.plugin.settings.includeFolders,
            placeholder: "Type folder path...",
            onChange:    async (folders) => {
                this.plugin.settings.includeFolders = folders;
                await this.plugin.saveSettings();
            },
        });

        // ─────────────────────────────────────────────────────────────────────
        // Exclude Folders (with autocomplete)
        // ─────────────────────────────────────────────────────────────────────
        const excludeFoldersSetting = new Setting(containerEl)
            .setName("Exclude folders")
            .setDesc("Folders to exclude from sync.");

        const excludeFoldersContainer = excludeFoldersSetting.settingEl.createEl("div", {
            cls: "setting-item-control-full",
        });

        new FolderListSetting({
            app:         this.app,
            containerEl: excludeFoldersContainer,
            folders:     this.plugin.settings.excludeFolders,
            placeholder: "Type folder path...",
            onChange:    async (folders) => {
                this.plugin.settings.excludeFolders = folders;
                await this.plugin.saveSettings();
            },
        });

        new Setting(containerEl)
            .setName("Exclude patterns")
            .setDesc("File patterns to exclude (comma-separated, e.g., **/daily/*.md)")
            .addText((text) =>
                text
                    .setPlaceholder("**/templates/*.md")
                    .setValue(this.plugin.settings.excludePatterns.join(", "))
                    .onChange(async (value) => {
                        this.plugin.settings.excludePatterns = value
                            .split(",")
                            .map((s) => s.trim())
                            .filter((s) => s.length > 0);
                        await this.plugin.saveSettings();
                    })
            );

        // ═════════════════════════════════════════════════════════════════════
        // File-Level Filtering
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "File-Level Filtering" });
        containerEl.createEl("p", {
            text: "Explicit file include/exclude lists take precedence over folder rules.",
            cls:  "setting-item-description",
        });

        // ─────────────────────────────────────────────────────────────────────
        // Include Files
        // ─────────────────────────────────────────────────────────────────────
        new Setting(containerEl)
            .setName("Include files")
            .setDesc("Files to always include (one path per line). Takes precedence over exclude rules.")
            .addTextArea((text) =>
                text
                    .setPlaceholder("path/to/important.md\nother/file.pdf")
                    .setValue(this.plugin.settings.includeFiles?.join("\n") || "")
                    .onChange(async (value) => {
                        this.plugin.settings.includeFiles = value
                            .split("\n")
                            .map((s) => s.trim())
                            .filter((s) => s.length > 0);
                        await this.plugin.saveSettings();
                    })
            );

        // ─────────────────────────────────────────────────────────────────────
        // Exclude Files
        // ─────────────────────────────────────────────────────────────────────
        new Setting(containerEl)
            .setName("Exclude files")
            .setDesc("Files to always exclude (one path per line).")
            .addTextArea((text) =>
                text
                    .setPlaceholder("path/to/private.md\nsecrets/config.md")
                    .setValue(this.plugin.settings.excludeFiles?.join("\n") || "")
                    .onChange(async (value) => {
                        this.plugin.settings.excludeFiles = value
                            .split("\n")
                            .map((s) => s.trim())
                            .filter((s) => s.length > 0);
                        await this.plugin.saveSettings();
                    })
            );

        // ═════════════════════════════════════════════════════════════════════
        // Custom Tags
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Custom Tags" });
        containerEl.createEl("p", {
            text: "Add custom tags to files beyond the auto-derived folder tag.",
            cls:  "setting-item-description",
        });

        // ─────────────────────────────────────────────────────────────────────
        // Additional Tags
        // ─────────────────────────────────────────────────────────────────────
        new Setting(containerEl)
            .setName("Additional tags")
            .setDesc("Add extra tags to specific files. Format: path: tag1, tag2 (one per line)")
            .addTextArea((text) =>
                text
                    .setPlaceholder("docs/important.md: priority, reference\nmanuals/bcm.pdf: bcm, hardware")
                    .setValue(this.formatFileTags(this.plugin.settings.fileTags))
                    .onChange(async (value) => {
                        this.plugin.settings.fileTags = this.parseFileTags(value);
                        await this.plugin.saveSettings();
                    })
            );

        // ─────────────────────────────────────────────────────────────────────
        // Tag Overrides
        // ─────────────────────────────────────────────────────────────────────
        new Setting(containerEl)
            .setName("Tag overrides")
            .setDesc("Replace auto-derived tags entirely. Format: path: tag1, tag2 (one per line)")
            .addTextArea((text) =>
                text
                    .setPlaceholder("special/doc.md: custom-only")
                    .setValue(this.formatFileTags(this.plugin.settings.fileTagOverrides))
                    .onChange(async (value) => {
                        this.plugin.settings.fileTagOverrides = this.parseFileTags(value);
                        await this.plugin.saveSettings();
                    })
            );

        // ═════════════════════════════════════════════════════════════════════
        // Connection Settings
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Connection" });

        new Setting(containerEl)
            .setName("Backend URL")
            .setDesc("URL of the obsidian-sync backend API (e.g., http://10.10.10.136:8002)")
            .addText((text) =>
                text
                    .setPlaceholder("http://localhost:8002")
                    .setValue(this.plugin.settings.chromaDbUrl)
                    .onChange(async (value) => {
                        this.plugin.settings.chromaDbUrl = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(containerEl)
            .setName("Collection name")
            .setDesc("Name of the ChromaDB collection. Leave empty to use vault name.")
            .addText((text) =>
                text
                    .setPlaceholder(this.plugin.getVaultName())
                    .setValue(this.plugin.settings.collectionName)
                    .onChange(async (value) => {
                        this.plugin.settings.collectionName = value;
                        await this.plugin.saveSettings();
                    })
            );

        // ─────────────────────────────────────────────────────────────────────
        // Ollama Model Dropdown
        // ─────────────────────────────────────────────────────────────────────
        const ollamaSetting = new Setting(containerEl)
            .setName("Ollama model")
            .setDesc("Model to use for AI synthesis. Leave empty for backend default.")
            .addDropdown((dropdown) => {
                dropdown.addOption("", "(Backend default)");
                dropdown.setValue(this.plugin.settings.ollamaModel);
                dropdown.onChange(async (value) => {
                    this.plugin.settings.ollamaModel = value;
                    await this.plugin.saveSettings();
                });

                // Fetch models async and populate dropdown
                this.plugin.chromaClient.getOllamaModels().then((result) => {
                    for (const model of result.models) {
                        dropdown.addOption(model.name, model.name);
                    }
                    // Re-set value after options are added
                    dropdown.setValue(this.plugin.settings.ollamaModel);
                }).catch(() => {
                    // Ignore errors - dropdown will just have default option
                });
            });

        // ═════════════════════════════════════════════════════════════════════
        // Sync Settings
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Sync" });

        new Setting(containerEl)
            .setName("Enable periodic sync")
            .setDesc("Automatically sync modified files at regular intervals")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.enablePeriodicSync)
                    .onChange(async (value) => {
                        this.plugin.settings.enablePeriodicSync = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(containerEl)
            .setName("Sync interval (minutes)")
            .setDesc("How often to sync modified files (when periodic sync is enabled)")
            .addSlider((slider) =>
                slider
                    .setLimits(1, 60, 1)
                    .setValue(this.plugin.settings.syncIntervalMinutes)
                    .setDynamicTooltip()
                    .onChange(async (value) => {
                        this.plugin.settings.syncIntervalMinutes = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(containerEl)
            .setName("Batch size")
            .setDesc("Number of files to sync per batch (lower = gentler on system)")
            .addSlider((slider) =>
                slider
                    .setLimits(5, 50, 5)
                    .setValue(this.plugin.settings.batchSyncSize)
                    .setDynamicTooltip()
                    .onChange(async (value) => {
                        this.plugin.settings.batchSyncSize = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(containerEl)
            .setName("Batch delay (seconds)")
            .setDesc("Pause between batches during full sync (higher = more throttled)")
            .addSlider((slider) =>
                slider
                    .setLimits(0, 10, 1)
                    .setValue(Math.round(this.plugin.settings.batchSyncDelayMs / 1000))
                    .setDynamicTooltip()
                    .onChange(async (value) => {
                        this.plugin.settings.batchSyncDelayMs = value * 1000;
                        await this.plugin.saveSettings();
                    })
            );

        // ═════════════════════════════════════════════════════════════════════
        // Chunking Settings
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Chunking" });

        new Setting(containerEl)
            .setName("Chunk by headers")
            .setDesc("Split documents at markdown headers (recommended for better context)")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.chunkByHeaders)
                    .onChange(async (value) => {
                        this.plugin.settings.chunkByHeaders = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(containerEl)
            .setName("Max chunk size")
            .setDesc("Maximum characters per chunk (chunks exceeding this will be split)")
            .addText((text) =>
                text
                    .setPlaceholder("2000")
                    .setValue(String(this.plugin.settings.maxChunkSize))
                    .onChange(async (value) => {
                        const num = parseInt(value);
                        if (!isNaN(num) && num > 0) {
                            this.plugin.settings.maxChunkSize = num;
                            await this.plugin.saveSettings();
                        }
                    })
            );

        // ─────────────────────────────────────────────────────────────────────
        // PDF Chunking
        // ─────────────────────────────────────────────────────────────────────

        new Setting(containerEl)
            .setName("PDF chunk size")
            .setDesc("Characters per chunk for PDF files")
            .addText((text) =>
                text
                    .setPlaceholder("1000")
                    .setValue(String(this.plugin.settings.pdfChunkSize))
                    .onChange(async (value) => {
                        const num = parseInt(value);
                        if (!isNaN(num) && num > 0) {
                            this.plugin.settings.pdfChunkSize = num;
                            await this.plugin.saveSettings();
                        }
                    })
            );

        new Setting(containerEl)
            .setName("PDF chunk overlap")
            .setDesc("Character overlap between PDF chunks (helps maintain context)")
            .addText((text) =>
                text
                    .setPlaceholder("200")
                    .setValue(String(this.plugin.settings.pdfChunkOverlap))
                    .onChange(async (value) => {
                        const num = parseInt(value);
                        if (!isNaN(num) && num >= 0) {
                            this.plugin.settings.pdfChunkOverlap = num;
                            await this.plugin.saveSettings();
                        }
                    })
            );

        // ═════════════════════════════════════════════════════════════════════
        // Metadata Settings
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Metadata" });

        new Setting(containerEl)
            .setName("Include frontmatter")
            .setDesc("Extract YAML frontmatter as searchable metadata")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.includeFrontmatter)
                    .onChange(async (value) => {
                        this.plugin.settings.includeFrontmatter = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(containerEl)
            .setName("Include wikilinks")
            .setDesc("Extract [[wikilinks]] for graph-based queries")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.includeWikilinks)
                    .onChange(async (value) => {
                        this.plugin.settings.includeWikilinks = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(containerEl)
            .setName("Include tags")
            .setDesc("Extract #tags as searchable metadata")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.includeTags)
                    .onChange(async (value) => {
                        this.plugin.settings.includeTags = value;
                        await this.plugin.saveSettings();
                    })
            );

        // ═════════════════════════════════════════════════════════════════════
        // Actions
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Actions" });

        new Setting(containerEl)
            .setName("Test connection")
            .setDesc("Verify backend server is reachable")
            .addButton((btn) =>
                btn.setButtonText("Test").onClick(async () => {
                    try {
                        const ok = await this.plugin.chromaClient.testConnection();
                        if (ok) {
                            btn.setButtonText("Connected!");
                            setTimeout(() => btn.setButtonText("Test"), 2000);
                        }
                    } catch (e) {
                        btn.setButtonText("Failed");
                        setTimeout(() => btn.setButtonText("Test"), 2000);
                    }
                })
            );

        new Setting(containerEl)
            .setName("Preview sync")
            .setDesc("Show what would be synced without actually syncing (dry run)")
            .addButton((btn) =>
                btn.setButtonText("Preview").onClick(async () => {
                    await this.plugin.runDryRun();
                })
            );

        new Setting(containerEl)
            .setName("Sync included folders")
            .setDesc("Sync all files in configured include folders (or entire vault if none specified)")
            .addButton((btn) =>
                btn.setButtonText("Sync All").onClick(async () => {
                    if (!this.plugin.settings.syncEnabled) {
                        new Notice("Sync is disabled. Enable it first in Sync Control.");
                        return;
                    }
                    await this.plugin.runFullSync();
                })
            );

        // ─────────────────────────────────────────────────────────────────────
        // Purge Collection (Dangerous)
        // ─────────────────────────────────────────────────────────────────────
        const collectionName = this.plugin.getCollectionName();
        const purgeSetting = new Setting(containerEl)
            .setName("Purge collection")
            .setDesc(`Permanently delete all data in "${collectionName}". This cannot be undone.`);

        purgeSetting.descEl.addClass("mod-warning");

        let purgeConfirmStep = 0;
        let purgeBtn: HTMLButtonElement;

        purgeSetting.addButton((btn) => {
            purgeBtn = btn.buttonEl;
            btn.setButtonText("Purge")
                .setWarning()
                .onClick(async () => {
                    if (purgeConfirmStep === 0) {
                        // First click: show "Are you sure?"
                        purgeConfirmStep = 1;
                        btn.setButtonText("Are you sure?");
                        // Reset after 3 seconds if not clicked
                        setTimeout(() => {
                            if (purgeConfirmStep === 1) {
                                purgeConfirmStep = 0;
                                btn.setButtonText("Purge");
                            }
                        }, 3000);
                    } else if (purgeConfirmStep === 1) {
                        // Second click: show "Type collection name"
                        purgeConfirmStep = 2;
                        btn.setButtonText("CONFIRM");

                        // Create inline input for collection name confirmation
                        const confirmInput = purgeSetting.controlEl.createEl("input", {
                            type:        "text",
                            placeholder: `Type "${collectionName}" to confirm`,
                            cls:         "purge-confirm-input",
                        });
                        confirmInput.style.marginRight = "8px";
                        confirmInput.style.width = "200px";
                        purgeSetting.controlEl.insertBefore(confirmInput, purgeBtn);
                        confirmInput.focus();

                        // Update button handler for final confirmation
                        const originalOnClick = btn.buttonEl.onclick;
                        btn.buttonEl.onclick = async () => {
                            if (confirmInput.value === collectionName) {
                                try {
                                    await this.plugin.chromaClient.deleteCollection();
                                    new Notice(`Purged collection: ${collectionName}`);
                                    confirmInput.remove();
                                    purgeConfirmStep = 0;
                                    btn.setButtonText("Purge");
                                    btn.buttonEl.onclick = originalOnClick;
                                } catch (e) {
                                    new Notice(`Failed to purge: ${e.message}`);
                                }
                            } else {
                                new Notice("Collection name doesn't match. Purge cancelled.");
                                confirmInput.remove();
                                purgeConfirmStep = 0;
                                btn.setButtonText("Purge");
                                btn.buttonEl.onclick = originalOnClick;
                            }
                        };

                        // Reset on escape
                        confirmInput.addEventListener("keydown", (e) => {
                            if (e.key === "Escape") {
                                confirmInput.remove();
                                purgeConfirmStep = 0;
                                btn.setButtonText("Purge");
                                btn.buttonEl.onclick = originalOnClick;
                            }
                        });
                    }
                });
        });

        // ═════════════════════════════════════════════════════════════════════
        // Debug
        // ═════════════════════════════════════════════════════════════════════

        containerEl.createEl("h2", { text: "Debug" });

        new Setting(containerEl)
            .setName("Enable debug logging")
            .setDesc("Write debug logs to chromadb-sync-debug.log in the plugin folder")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.debugEnabled)
                    .onChange(async (value) => {
                        this.plugin.settings.debugEnabled = value;
                        await this.plugin.saveSettings();
                        this.plugin.logger.setEnabled(value);
                    })
            );

        new Setting(containerEl)
            .setName("Clear debug log")
            .setDesc("Delete contents of the debug log file")
            .addButton((btn) =>
                btn.setButtonText("Clear").onClick(async () => {
                    await this.plugin.logger.clear();
                    new Notice("Debug log cleared");
                })
            );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // File Tags Helpers
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Format file tags map as text for display.
     * Format: "path: tag1, tag2" (one per line)
     */
    private formatFileTags(tags: Record<string, string[]> | undefined): string {
        if (!tags) return "";
        return Object.entries(tags)
            .map(([path, tagList]) => `${path}: ${tagList.join(", ")}`)
            .join("\n");
    }

    /**
     * Parse file tags text into map.
     * Format: "path: tag1, tag2" (one per line)
     */
    private parseFileTags(text: string): Record<string, string[]> {
        const result: Record<string, string[]> = {};
        const lines = text.split("\n");

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;

            const colonIndex = trimmed.indexOf(":");
            if (colonIndex === -1) continue;

            const path = trimmed.substring(0, colonIndex).trim();
            const tagsStr = trimmed.substring(colonIndex + 1).trim();

            if (!path) continue;

            const tags = tagsStr
                .split(",")
                .map((t) => t.trim())
                .filter((t) => t.length > 0);

            if (tags.length > 0) {
                result[path] = tags;
            }
        }

        return result;
    }
}
