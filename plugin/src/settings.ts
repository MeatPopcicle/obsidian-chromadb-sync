// ════════════════════════════════════════════════════════════════════════════
// Settings
// ════════════════════════════════════════════════════════════════════════════

import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type ChromaDBSyncPlugin from "./main";
import { FolderListSetting, FolderTagListSetting, FileListSetting } from "./folder-suggest";

// ─────────────────────────────────────────────────────────────────────────────
// Settings Interface
// ─────────────────────────────────────────────────────────────────────────────

export interface FolderEntry {
    path: string;
    tags: string[];
}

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
    includeFolders:        FolderEntry[];
    excludeFolders:        string[];
    excludePatterns:       string[];
    includeFiles:          string[];
    excludeFiles:          string[];
    fileTags:              Record<string, string[]>;
    fileTagOverrides:      Record<string, string[]>;
    autoDeriveTags:        boolean;
    tagRules:              FolderEntry[];
    includeFrontmatter:    boolean;
    includeWikilinks:      boolean;
    includeTags:           boolean;
    batchSyncSize:         number;
    batchSyncDelayMs:      number;
    pdfChunkSize:          number;
    pdfChunkOverlap:       number;
    xlsxRowsPerChunk:      number;
    xlsxMaxChunkSize:      number;
    csvRowsPerChunk:       number;
    csvMaxChunkSize:       number;
    docxChunkSize:         number;
    docxChunkOverlap:      number;
    defaultSynthesizeMode:    boolean;
    statusBarClickOpensPanel: boolean;
}

export const DEFAULT_SETTINGS: ChromaDBSyncSettings = {
    syncEnabled:           false,
    debugEnabled:          true,
    chromaDbUrl:           "http://localhost:8002",
    collectionName:        "",
    ollamaModel:           "",
    enablePeriodicSync:    false,
    syncIntervalMinutes:   15,
    chunkByHeaders:        true,
    maxChunkSize:          2000,
    includeFolders:        [],
    excludeFolders:        [".obsidian", ".trash"],
    excludePatterns:       [],
    includeFiles:          [],
    excludeFiles:          [],
    fileTags:              {},
    fileTagOverrides:      {},
    autoDeriveTags:        true,
    tagRules:              [],
    includeFrontmatter:    true,
    includeWikilinks:      true,
    includeTags:           true,
    batchSyncSize:         20,
    batchSyncDelayMs:      2000,
    pdfChunkSize:          1000,
    pdfChunkOverlap:       200,
    xlsxRowsPerChunk:      10,
    xlsxMaxChunkSize:      2000,
    csvRowsPerChunk:       10,
    csvMaxChunkSize:       2000,
    docxChunkSize:         1500,
    docxChunkOverlap:      200,
    defaultSynthesizeMode:    true,
    statusBarClickOpensPanel: true,
};

// ─────────────────────────────────────────────────────────────────────────────
// Collapsible Section Helper
// ─────────────────────────────────────────────────────────────────────────────

interface CollapsibleSection {
    headerEl:    HTMLElement;
    contentEl:   HTMLElement;
    badgeEl:     HTMLElement | null;
    toggle:      (collapsed?: boolean) => void;
    isCollapsed: () => boolean;
    setBadge:    (text: string) => void;
}

function createCollapsibleSection(
    containerEl:    HTMLElement,
    title:          string,
    startCollapsed: boolean = false,
    badgeText?:     string
): CollapsibleSection {
    const sectionEl = containerEl.createEl("div", { cls: "cdb-section" });

    // Header with toggle
    const headerEl = sectionEl.createEl("div", { cls: "cdb-section-header" });
    headerEl.createEl("span", { cls: "cdb-section-chevron", text: "\u25BC" });
    headerEl.createEl("span", { cls: "cdb-section-title", text: title });

    // Optional badge
    let badgeEl: HTMLElement | null = null;
    if (badgeText) {
        badgeEl = headerEl.createEl("span", { cls: "cdb-section-badge", text: badgeText });
    }

    // Content container
    const contentEl = sectionEl.createEl("div", { cls: "cdb-section-content" });

    let collapsed = startCollapsed;

    const chevron = headerEl.querySelector(".cdb-section-chevron") as HTMLElement;

    const toggle = (forceState?: boolean) => {
        collapsed = forceState !== undefined ? forceState : !collapsed;
        if (collapsed) {
            contentEl.addClass("collapsed");
            chevron.textContent = "\u25B6";
        } else {
            contentEl.removeClass("collapsed");
            chevron.textContent = "\u25BC";
        }
    };

    if (startCollapsed) {
        toggle(true);
    }

    headerEl.addEventListener("click", () => toggle());

    const setBadge = (text: string) => {
        if (!badgeEl) {
            badgeEl = headerEl.createEl("span", { cls: "cdb-section-badge", text });
        } else {
            badgeEl.textContent = text;
        }
    };

    return { headerEl, contentEl, badgeEl, toggle, isCollapsed: () => collapsed, setBadge };
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-collapse Helper (nested within a section)
// ─────────────────────────────────────────────────────────────────────────────

function createSubCollapse(
    containerEl:    HTMLElement,
    title:          string,
    startCollapsed: boolean = true
): { contentEl: HTMLElement } {
    const wrapper = containerEl.createEl("div", { cls: "cdb-sub-collapse" + (startCollapsed ? " collapsed" : "") });

    const header = wrapper.createEl("div", { cls: "cdb-sub-collapse-header" });
    header.createEl("span", { cls: "cdb-sub-collapse-chevron", text: "\u25BC" });
    header.createEl("span", { text: title });

    const contentEl = wrapper.createEl("div", { cls: "cdb-sub-collapse-content" });

    header.addEventListener("click", () => {
        const isCollapsed = wrapper.hasClass("collapsed");
        if (isCollapsed) {
            wrapper.removeClass("collapsed");
            (header.querySelector(".cdb-sub-collapse-chevron") as HTMLElement).textContent = "\u25BC";
        } else {
            wrapper.addClass("collapsed");
            (header.querySelector(".cdb-sub-collapse-chevron") as HTMLElement).textContent = "\u25B6";
        }
    });

    return { contentEl };
}

// ─────────────────────────────────────────────────────────────────────────────
// Number Input Helper
// ─────────────────────────────────────────────────────────────────────────────

interface NumberInputOptions {
    containerEl: HTMLElement;
    value:       number;
    min:         number;
    max:         number;
    step:        number;
    unit?:       string;
    onChange:     (value: number) => void;
}

function createNumberInput(opts: NumberInputOptions): void {
    const group = opts.containerEl.createEl("div", { cls: "cdb-number-group" });

    const minusBtn = group.createEl("button", { cls: "cdb-number-btn", text: "\u2212" });
    const input    = group.createEl("input", { cls: "cdb-number-input", type: "number" });
    const plusBtn  = group.createEl("button", { cls: "cdb-number-btn", text: "+" });

    input.value = String(opts.value);
    input.min   = String(opts.min);
    input.max   = String(opts.max);
    input.step  = String(opts.step);

    if (opts.unit) {
        opts.containerEl.createEl("span", { cls: "cdb-number-unit", text: opts.unit });
    }

    const update = (newVal: number) => {
        const clamped = Math.min(opts.max, Math.max(opts.min, newVal));
        input.value = String(clamped);
        opts.onChange(clamped);
    };

    minusBtn.addEventListener("click", () => update(parseInt(input.value) - opts.step));
    plusBtn.addEventListener("click", () => update(parseInt(input.value) + opts.step));
    input.addEventListener("change", () => {
        const num = parseInt(input.value);
        if (!isNaN(num)) update(num);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// File Tag List Component
// ─────────────────────────────────────────────────────────────────────────────

interface FileTagListOptions {
    app:         App;
    containerEl: HTMLElement;
    tags:        Record<string, string[]>;
    mode:        "add" | "override";
    onChange:     (tags: Record<string, string[]>) => void;
}

class FileTagListSetting {
    private app:         App;
    private containerEl: HTMLElement;
    private tags:        Record<string, string[]>;
    private mode:        "add" | "override";
    private onChange:     (tags: Record<string, string[]>) => void;
    private listEl:      HTMLElement;

    constructor(opts: FileTagListOptions) {
        this.app         = opts.app;
        this.containerEl = opts.containerEl;
        this.tags        = { ...opts.tags };
        this.mode        = opts.mode;
        this.onChange     = opts.onChange;

        this.render();
    }

    private render(): void {
        this.containerEl.empty();

        this.listEl = this.containerEl.createEl("div", { cls: "cdb-file-tag-list" });
        this.renderEntries();

        // Add row
        const addRow = this.containerEl.createEl("div", { cls: "folder-add-row" });
        const inputEl = addRow.createEl("input", {
            type:        "text",
            placeholder: "Type file path...",
            cls:         "folder-input",
        });
        const addBtn = addRow.createEl("button", { cls: "folder-add-btn", text: "+" });
        addBtn.setAttribute("aria-label", "Add file");

        const doAdd = () => {
            const path = inputEl.value.trim();
            if (!path || this.tags[path]) return;
            this.tags[path] = [];
            inputEl.value = "";
            this.renderEntries();
            this.onChange(this.tags);
        };

        addBtn.addEventListener("click", doAdd);
        inputEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); doAdd(); }
        });
    }

    private renderEntries(): void {
        this.listEl.empty();
        const paths = Object.keys(this.tags);

        if (paths.length === 0) {
            this.listEl.createEl("div", { cls: "folder-list-empty", text: "(none)" });
            return;
        }

        for (const path of paths) {
            const entry = this.listEl.createEl("div", { cls: "cdb-file-tag-entry" });

            // File path
            entry.createEl("span", { cls: "cdb-file-tag-path", text: path });

            // Tags area
            const tagsEl = entry.createEl("span", { cls: "cdb-file-tag-pills" });

            // Mode badge
            const modeBadge = tagsEl.createEl("span", {
                cls:  `cdb-mode-badge ${this.mode}`,
                text: this.mode === "add" ? "ADD" : "OVERRIDE",
            });

            for (const tag of this.tags[path]) {
                const pill = tagsEl.createEl("span", { cls: "ftl-tag-pill", text: tag });
                pill.addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.tags[path] = this.tags[path].filter(t => t !== tag);
                    if (this.tags[path].length === 0) delete this.tags[path];
                    this.renderEntries();
                    this.onChange(this.tags);
                });
            }

            // Add tag button
            const addTagBtn = tagsEl.createEl("button", { cls: "ftl-add-tag-btn", text: "+" });
            addTagBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                this.showTagInput(tagsEl, addTagBtn, path);
            });

            // Remove entry
            const removeBtn = entry.createEl("button", { cls: "cdb-file-tag-remove", text: "\u00d7" });
            removeBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                delete this.tags[path];
                this.renderEntries();
                this.onChange(this.tags);
            });
        }
    }

    private showTagInput(tagsEl: HTMLElement, addTagBtn: HTMLElement, path: string): void {
        addTagBtn.style.display = "none";

        const wrapper  = tagsEl.createEl("span", { cls: "ftl-tag-input-wrapper" });
        const tagInput = wrapper.createEl("input", {
            type: "text", placeholder: "tag", cls: "ftl-tag-input",
        });
        tagInput.focus();

        const commit = () => {
            const value = tagInput.value.trim().toLowerCase();
            wrapper.remove();
            addTagBtn.style.display = "";
            if (value) {
                if (!this.tags[path]) this.tags[path] = [];
                if (!this.tags[path].includes(value)) {
                    this.tags[path].push(value);
                    this.renderEntries();
                    this.onChange(this.tags);
                }
            }
        };

        tagInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); commit(); }
            else if (e.key === "Escape") { wrapper.remove(); addTagBtn.style.display = ""; }
        });

        tagInput.addEventListener("blur", () => {
            setTimeout(() => { if (wrapper.isConnected) commit(); }, 100);
        });
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Metadata Toggle Card Helper
// ─────────────────────────────────────────────────────────────────────────────

function createMetadataCard(
    containerEl: HTMLElement,
    icon:        string,
    label:       string,
    active:      boolean,
    onChange:     (value: boolean) => void
): void {
    const card = containerEl.createEl("div", {
        cls: "cdb-meta-card" + (active ? " active" : ""),
    });
    card.createEl("span", { cls: "cdb-meta-icon", text: icon });
    card.createEl("span", { cls: "cdb-meta-label", text: label });

    card.addEventListener("click", () => {
        const isActive = card.hasClass("active");
        if (isActive) {
            card.removeClass("active");
        } else {
            card.addClass("active");
        }
        onChange(!isActive);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Settings Tab
// ─────────────────────────────────────────────────────────────────────────────

export class ChromaDBSyncSettingTab extends PluginSettingTab {
    plugin:   ChromaDBSyncPlugin;
    sections: CollapsibleSection[] = [];

    constructor(app: App, plugin: ChromaDBSyncPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        this.sections = [];

        this.addStyles();

        // ═════════════════════════════════════════════════════════════════════
        // Header with expand/collapse all
        // ═════════════════════════════════════════════════════════════════════

        const headerRow = containerEl.createEl("div", { cls: "cdb-settings-header" });
        headerRow.createEl("h2", { text: "ChromaDB Sync" });

        const toggleAllRow = headerRow.createEl("div", { cls: "cdb-toggle-all" });
        const expandAllBtn   = toggleAllRow.createEl("button", { text: "Expand All",   cls: "cdb-toggle-btn" });
        const collapseAllBtn = toggleAllRow.createEl("button", { text: "Collapse All", cls: "cdb-toggle-btn" });

        expandAllBtn.addEventListener("click", () => {
            this.sections.forEach(s => s.toggle(false));
        });

        collapseAllBtn.addEventListener("click", () => {
            this.sections.forEach(s => s.toggle(true));
        });

        // ═════════════════════════════════════════════════════════════════════
        // Master Control (always visible)
        // ═════════════════════════════════════════════════════════════════════

        const masterSection = containerEl.createEl("div", { cls: "cdb-master-control" });

        const masterRow = masterSection.createEl("div", { cls: "cdb-master-row" });
        const masterLeft = masterRow.createEl("div", { cls: "cdb-master-left" });

        const statusDot = masterLeft.createEl("div", { cls: "cdb-status-dot" });
        const masterInfo = masterLeft.createEl("div", { cls: "cdb-master-info" });
        masterInfo.createEl("div", { cls: "cdb-master-title", text: "Sync Engine" });
        const masterDesc = masterInfo.createEl("div", { cls: "cdb-master-desc" });

        const syncEnabledSetting = new Setting(masterRow)
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.syncEnabled)
                    .onChange(async (value) => {
                        this.plugin.settings.syncEnabled = value;
                        await this.plugin.saveSettings();
                        this.plugin.updateStatusBar();
                        updateMasterState();
                    })
            );
        syncEnabledSetting.settingEl.addClass("cdb-master-toggle");

        const updateMasterState = () => {
            if (this.plugin.settings.syncEnabled) {
                masterSection.removeClass("disabled");
                statusDot.removeClass("disconnected");
                masterDesc.textContent = "Enabled \u2014 ready to sync";
            } else {
                masterSection.addClass("disabled");
                statusDot.addClass("disconnected");
                masterDesc.textContent = "Disabled \u2014 no syncing will occur";
            }
        };
        updateMasterState();

        // ═════════════════════════════════════════════════════════════════════
        // Connection & Sync
        // ═════════════════════════════════════════════════════════════════════

        const connectionSection = createCollapsibleSection(containerEl, "Connection & Sync");
        this.sections.push(connectionSection);

        new Setting(connectionSection.contentEl)
            .setName("Backend URL")
            .setDesc("URL of the obsidian-sync backend API")
            .addText((text) =>
                text
                    .setPlaceholder("http://localhost:8002")
                    .setValue(this.plugin.settings.chromaDbUrl)
                    .onChange(async (value) => {
                        this.plugin.settings.chromaDbUrl = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(connectionSection.contentEl)
            .setName("Collection name")
            .setDesc("ChromaDB collection name. Leave empty to use vault name.")
            .addText((text) =>
                text
                    .setPlaceholder(this.plugin.getVaultName())
                    .setValue(this.plugin.settings.collectionName)
                    .onChange(async (value) => {
                        this.plugin.settings.collectionName = value;
                        await this.plugin.saveSettings();
                    })
            );

        new Setting(connectionSection.contentEl)
            .setName("Ollama model")
            .setDesc("Model for AI synthesis. Leave empty for backend default.")
            .addDropdown((dropdown) => {
                dropdown.addOption("", "(Backend default)");
                dropdown.setValue(this.plugin.settings.ollamaModel);
                dropdown.onChange(async (value) => {
                    this.plugin.settings.ollamaModel = value;
                    await this.plugin.saveSettings();
                });

                this.plugin.chromaClient.getOllamaModels().then((result) => {
                    for (const model of result.models) {
                        dropdown.addOption(model.name, model.name);
                    }
                    dropdown.setValue(this.plugin.settings.ollamaModel);
                }).catch(() => {});
            });

        new Setting(connectionSection.contentEl)
            .setName("Default to AI synthesis")
            .setDesc("When enabled, queries use AI synthesis by default instead of raw search")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.defaultSynthesizeMode)
                    .onChange(async (value) => {
                        this.plugin.settings.defaultSynthesizeMode = value;
                        await this.plugin.saveSettings();
                    })
            );

        // ── Automatic Sync ──
        this.createSubHeader(connectionSection.contentEl, "Automatic Sync");

        new Setting(connectionSection.contentEl)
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

        new Setting(connectionSection.contentEl)
            .setName("Sync interval (minutes)")
            .setDesc("How often to sync modified files")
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

        // ── Performance ──
        this.createSubHeader(connectionSection.contentEl, "Performance");

        const batchSizeSetting = new Setting(connectionSection.contentEl)
            .setName("Batch size")
            .setDesc("Files per batch (lower = gentler on system)");
        createNumberInput({
            containerEl: batchSizeSetting.controlEl,
            value: this.plugin.settings.batchSyncSize,
            min: 5, max: 50, step: 5, unit: "files",
            onChange: async (v) => { this.plugin.settings.batchSyncSize = v; await this.plugin.saveSettings(); },
        });

        const batchDelaySetting = new Setting(connectionSection.contentEl)
            .setName("Batch delay")
            .setDesc("Pause between batches during full sync");
        createNumberInput({
            containerEl: batchDelaySetting.controlEl,
            value: Math.round(this.plugin.settings.batchSyncDelayMs / 1000),
            min: 0, max: 10, step: 1, unit: "sec",
            onChange: async (v) => { this.plugin.settings.batchSyncDelayMs = v * 1000; await this.plugin.saveSettings(); },
        });

        // ── Status Bar ──
        this.createSubHeader(connectionSection.contentEl, "Status Bar");

        new Setting(connectionSection.contentEl)
            .setName("Click to open panel")
            .setDesc("Left-click the status bar to open ChromaDB panel. Right-click always shows menu.")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.statusBarClickOpensPanel)
                    .onChange(async (value) => {
                        this.plugin.settings.statusBarClickOpensPanel = value;
                        await this.plugin.saveSettings();
                    })
            );

        // ═════════════════════════════════════════════════════════════════════
        // Content Selection
        // ═════════════════════════════════════════════════════════════════════

        const folderCount  = this.plugin.settings.includeFolders.length;
        const excludeCount = this.plugin.settings.excludeFolders.length;
        const contentBadge = folderCount > 0 ? `${folderCount} folder${folderCount !== 1 ? "s" : ""}` : "";
        const contentSection = createCollapsibleSection(containerEl, "Content Selection", false, contentBadge);
        this.sections.push(contentSection);

        // ── Include Rules ──
        this.createSubHeader(contentSection.contentEl, "Include Rules", `${folderCount} folders`);

        contentSection.contentEl.createEl("p", {
            text: "Only sync files in these folders. Tags are used for filtering queries.",
            cls:  "cdb-sub-description",
        });

        const includeFoldersContainer = contentSection.contentEl.createEl("div", {
            cls: "setting-item-control-full",
        });

        new FolderTagListSetting({
            app:         this.app,
            containerEl: includeFoldersContainer,
            entries:     this.plugin.settings.includeFolders,
            placeholder: "Type folder path...",
            onChange:    async (entries) => {
                this.plugin.settings.includeFolders = entries;
                await this.plugin.saveSettings();
            },
        });

        // Include files
        const includeFilesSetting = new Setting(contentSection.contentEl)
            .setName("Always include files")
            .setDesc("Files synced regardless of folder rules");

        const includeFilesContainer = includeFilesSetting.settingEl.createEl("div", {
            cls: "setting-item-control-full",
        });

        new FileListSetting({
            app:         this.app,
            containerEl: includeFilesContainer,
            files:       this.plugin.settings.includeFiles || [],
            placeholder: "Type file path...",
            onChange:    async (files) => {
                this.plugin.settings.includeFiles = files;
                await this.plugin.saveSettings();
            },
        });

        // ── Exclude Rules ──
        this.createSubHeader(contentSection.contentEl, "Exclude Rules", `${excludeCount} folders`);

        const excludeFoldersContainer = contentSection.contentEl.createEl("div", {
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

        // Pattern exclude
        new Setting(contentSection.contentEl)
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

        // Exclude files
        const excludeFilesSetting = new Setting(contentSection.contentEl)
            .setName("Always exclude files")
            .setDesc("Files to never sync, regardless of folder rules");

        const excludeFilesContainer = excludeFilesSetting.settingEl.createEl("div", {
            cls: "setting-item-control-full",
        });

        new FileListSetting({
            app:         this.app,
            containerEl: excludeFilesContainer,
            files:       this.plugin.settings.excludeFiles || [],
            placeholder: "Type file path...",
            onChange:    async (files) => {
                this.plugin.settings.excludeFiles = files;
                await this.plugin.saveSettings();
            },
        });

        // ═════════════════════════════════════════════════════════════════════
        // Tagging
        // ═════════════════════════════════════════════════════════════════════

        const tagRuleCount  = (this.plugin.settings.tagRules || []).length;
        const fileTagCount  = Object.keys(this.plugin.settings.fileTags || {}).length
            + Object.keys(this.plugin.settings.fileTagOverrides || {}).length;
        const totalTagCount = tagRuleCount + fileTagCount;
        const taggingBadge  = totalTagCount > 0 ? `${totalTagCount} rule${totalTagCount !== 1 ? "s" : ""}` : "";
        const taggingSection = createCollapsibleSection(containerEl, "Tagging", false, taggingBadge);
        this.sections.push(taggingSection);

        taggingSection.contentEl.createEl("p", {
            text: "Tags scope your queries to specific documentation sets. Auto-derive assigns tags from folder names; tag rules let you override or customize.",
            cls:  "cdb-sub-description",
        });

        // ── Auto-derive ──
        new Setting(taggingSection.contentEl)
            .setName("Auto-derive tags from folders")
            .setDesc("Automatically tag files based on their top-level folder name")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.autoDeriveTags)
                    .onChange(async (value) => {
                        this.plugin.settings.autoDeriveTags = value;
                        await this.plugin.saveSettings();
                    })
            );

        // ── Tag Rules ──
        this.createSubHeader(taggingSection.contentEl, "Tag Rules");
        taggingSection.contentEl.createEl("p", {
            text: "Manual tag rules for specific folders. Takes priority over auto-derived tags.",
            cls:  "cdb-sub-description",
        });

        const tagRulesContainer = taggingSection.contentEl.createEl("div", { cls: "setting-item-control-full" });
        new FolderTagListSetting({
            app:         this.app,
            containerEl: tagRulesContainer,
            entries:     this.plugin.settings.tagRules || [],
            onChange:     async (entries: FolderEntry[]) => {
                this.plugin.settings.tagRules = entries;
                await this.plugin.saveSettings();
            },
        });

        // ── Additional Tags ──
        this.createSubHeader(taggingSection.contentEl, "Additional Tags");

        const additionalTagsContainer = taggingSection.contentEl.createEl("div", { cls: "setting-item-control-full" });
        new FileTagListSetting({
            app:         this.app,
            containerEl: additionalTagsContainer,
            tags:        this.plugin.settings.fileTags || {},
            mode:        "add",
            onChange:     async (tags) => {
                this.plugin.settings.fileTags = tags;
                await this.plugin.saveSettings();
            },
        });

        // ── Tag Overrides ──
        this.createSubHeader(taggingSection.contentEl, "Tag Overrides");
        taggingSection.contentEl.createEl("p", {
            text: "Replaces folder-derived tags entirely for these files.",
            cls:  "cdb-sub-description",
        });

        const overrideTagsContainer = taggingSection.contentEl.createEl("div", { cls: "setting-item-control-full" });
        new FileTagListSetting({
            app:         this.app,
            containerEl: overrideTagsContainer,
            tags:        this.plugin.settings.fileTagOverrides || {},
            mode:        "override",
            onChange:     async (tags) => {
                this.plugin.settings.fileTagOverrides = tags;
                await this.plugin.saveSettings();
            },
        });

        // ═════════════════════════════════════════════════════════════════════
        // Document Processing
        // ═════════════════════════════════════════════════════════════════════

        const processingSection = createCollapsibleSection(containerEl, "Document Processing", true);
        this.sections.push(processingSection);

        // ── Markdown ──
        this.createSubHeader(processingSection.contentEl, "Markdown");

        new Setting(processingSection.contentEl)
            .setName("Chunk by headers")
            .setDesc("Split documents at markdown headers (recommended)")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.chunkByHeaders)
                    .onChange(async (value) => {
                        this.plugin.settings.chunkByHeaders = value;
                        await this.plugin.saveSettings();
                    })
            );

        const mdChunkSetting = new Setting(processingSection.contentEl)
            .setName("Max chunk size")
            .setDesc("Maximum characters per chunk");
        createNumberInput({
            containerEl: mdChunkSetting.controlEl,
            value: this.plugin.settings.maxChunkSize,
            min: 200, max: 10000, step: 100, unit: "chars",
            onChange: async (v) => { this.plugin.settings.maxChunkSize = v; await this.plugin.saveSettings(); },
        });

        // ── Advanced Formats (sub-collapse) ──
        const advFormats = createSubCollapse(processingSection.contentEl, "Advanced Formats (PDF, XLSX, CSV, DOCX)");

        // PDF
        advFormats.contentEl.createEl("div", { cls: "cdb-format-label", text: "PDF" });
        const pdfChunkSetting = new Setting(advFormats.contentEl).setName("Chunk size");
        createNumberInput({
            containerEl: pdfChunkSetting.controlEl,
            value: this.plugin.settings.pdfChunkSize,
            min: 200, max: 5000, step: 100, unit: "chars",
            onChange: async (v) => { this.plugin.settings.pdfChunkSize = v; await this.plugin.saveSettings(); },
        });
        const pdfOverlapSetting = new Setting(advFormats.contentEl).setName("Chunk overlap");
        createNumberInput({
            containerEl: pdfOverlapSetting.controlEl,
            value: this.plugin.settings.pdfChunkOverlap,
            min: 0, max: 1000, step: 50, unit: "chars",
            onChange: async (v) => { this.plugin.settings.pdfChunkOverlap = v; await this.plugin.saveSettings(); },
        });

        // XLSX
        advFormats.contentEl.createEl("div", { cls: "cdb-format-label", text: "XLSX (Excel)" });
        const xlsxRowsSetting = new Setting(advFormats.contentEl).setName("Rows per chunk");
        createNumberInput({
            containerEl: xlsxRowsSetting.controlEl,
            value: this.plugin.settings.xlsxRowsPerChunk,
            min: 1, max: 100, step: 1, unit: "rows",
            onChange: async (v) => { this.plugin.settings.xlsxRowsPerChunk = v; await this.plugin.saveSettings(); },
        });
        const xlsxChunkSetting = new Setting(advFormats.contentEl).setName("Max chunk size");
        createNumberInput({
            containerEl: xlsxChunkSetting.controlEl,
            value: this.plugin.settings.xlsxMaxChunkSize,
            min: 200, max: 10000, step: 100, unit: "chars",
            onChange: async (v) => { this.plugin.settings.xlsxMaxChunkSize = v; await this.plugin.saveSettings(); },
        });

        // CSV
        advFormats.contentEl.createEl("div", { cls: "cdb-format-label", text: "CSV" });
        const csvRowsSetting = new Setting(advFormats.contentEl).setName("Rows per chunk");
        createNumberInput({
            containerEl: csvRowsSetting.controlEl,
            value: this.plugin.settings.csvRowsPerChunk,
            min: 1, max: 100, step: 1, unit: "rows",
            onChange: async (v) => { this.plugin.settings.csvRowsPerChunk = v; await this.plugin.saveSettings(); },
        });
        const csvChunkSetting = new Setting(advFormats.contentEl).setName("Max chunk size");
        createNumberInput({
            containerEl: csvChunkSetting.controlEl,
            value: this.plugin.settings.csvMaxChunkSize,
            min: 200, max: 10000, step: 100, unit: "chars",
            onChange: async (v) => { this.plugin.settings.csvMaxChunkSize = v; await this.plugin.saveSettings(); },
        });

        // DOCX
        advFormats.contentEl.createEl("div", { cls: "cdb-format-label", text: "DOCX (Word)" });
        const docxChunkSetting = new Setting(advFormats.contentEl).setName("Chunk size");
        createNumberInput({
            containerEl: docxChunkSetting.controlEl,
            value: this.plugin.settings.docxChunkSize,
            min: 200, max: 10000, step: 100, unit: "chars",
            onChange: async (v) => { this.plugin.settings.docxChunkSize = v; await this.plugin.saveSettings(); },
        });
        const docxOverlapSetting = new Setting(advFormats.contentEl).setName("Chunk overlap");
        createNumberInput({
            containerEl: docxOverlapSetting.controlEl,
            value: this.plugin.settings.docxChunkOverlap,
            min: 0, max: 1000, step: 50, unit: "chars",
            onChange: async (v) => { this.plugin.settings.docxChunkOverlap = v; await this.plugin.saveSettings(); },
        });

        // ── Metadata Extraction ──
        this.createSubHeader(processingSection.contentEl, "Metadata Extraction");

        const metaGrid = processingSection.contentEl.createEl("div", { cls: "cdb-meta-grid" });
        createMetadataCard(metaGrid, "{ }", "Frontmatter", this.plugin.settings.includeFrontmatter, async (v) => {
            this.plugin.settings.includeFrontmatter = v; await this.plugin.saveSettings();
        });
        createMetadataCard(metaGrid, "[[ ]]", "Wikilinks", this.plugin.settings.includeWikilinks, async (v) => {
            this.plugin.settings.includeWikilinks = v; await this.plugin.saveSettings();
        });
        createMetadataCard(metaGrid, "#", "Tags", this.plugin.settings.includeTags, async (v) => {
            this.plugin.settings.includeTags = v; await this.plugin.saveSettings();
        });

        // ═════════════════════════════════════════════════════════════════════
        // Maintenance
        // ═════════════════════════════════════════════════════════════════════

        const maintenanceSection = createCollapsibleSection(containerEl, "Maintenance");
        this.sections.push(maintenanceSection);

        // ── Actions row ──
        const actionsSetting = new Setting(maintenanceSection.contentEl)
            .setName("Actions")
            .setDesc("Test connectivity, preview changes, or run a full sync");

        const actionsRow = actionsSetting.controlEl.createEl("div", { cls: "cdb-btn-group" });

        const testBtn = actionsRow.createEl("button", { cls: "cdb-btn", text: "Test" });
        testBtn.addEventListener("click", async () => {
            try {
                testBtn.textContent = "Testing...";
                const ok = await this.plugin.chromaClient.testConnection();
                if (ok) {
                    testBtn.textContent = "Connected!";
                    testBtn.addClass("cdb-btn-success");
                    setTimeout(() => { testBtn.textContent = "Test"; testBtn.removeClass("cdb-btn-success"); }, 2000);
                }
            } catch {
                testBtn.textContent = "Failed";
                testBtn.addClass("cdb-btn-danger");
                setTimeout(() => { testBtn.textContent = "Test"; testBtn.removeClass("cdb-btn-danger"); }, 2000);
            }
        });

        const previewBtn = actionsRow.createEl("button", { cls: "cdb-btn", text: "Preview" });
        previewBtn.addEventListener("click", async () => { await this.plugin.runDryRun(); });

        const syncAllBtn = actionsRow.createEl("button", { cls: "cdb-btn cdb-btn-primary", text: "Sync All" });
        syncAllBtn.addEventListener("click", async () => {
            if (!this.plugin.settings.syncEnabled) {
                new Notice("Sync is disabled. Enable it first.");
                return;
            }
            await this.plugin.runFullSync();
        });

        // ── Danger Zone ──
        this.createSubHeader(maintenanceSection.contentEl, "Danger Zone");

        const collectionName = this.plugin.getCollectionName();
        const purgeSetting = new Setting(maintenanceSection.contentEl)
            .setName("Purge collection")
            .setDesc(`Permanently delete all data in "${collectionName}".`);

        purgeSetting.descEl.addClass("mod-warning");

        let purgeConfirmStep = 0;
        let purgeBtn: HTMLButtonElement;
        let purgeInput: HTMLInputElement | null = null;

        purgeSetting.addButton((btn) => {
            purgeBtn = btn.buttonEl;
            purgeBtn.addClass("cdb-btn-danger");
            btn.setButtonText("Purge")
                .onClick(async () => {
                    if (purgeConfirmStep === 0) {
                        purgeConfirmStep = 1;
                        btn.setButtonText("Are you sure?");
                        purgeBtn.addClass("cdb-btn-confirming");
                        setTimeout(() => {
                            if (purgeConfirmStep === 1) {
                                purgeConfirmStep = 0;
                                btn.setButtonText("Purge");
                                purgeBtn.removeClass("cdb-btn-confirming");
                            }
                        }, 4000);
                    } else if (purgeConfirmStep === 1) {
                        purgeConfirmStep = 2;
                        btn.setButtonText("CONFIRM");

                        purgeInput = purgeSetting.controlEl.createEl("input", {
                            type:        "text",
                            placeholder: `Type "${collectionName}"`,
                            cls:         "cdb-purge-input",
                        });
                        purgeSetting.controlEl.insertBefore(purgeInput, purgeBtn);
                        purgeInput.focus();

                        const resetPurge = () => {
                            purgeInput?.remove();
                            purgeInput = null;
                            purgeConfirmStep = 0;
                            btn.setButtonText("Purge");
                            purgeBtn.removeClass("cdb-btn-confirming");
                        };

                        purgeInput.addEventListener("keydown", async (e) => {
                            if (e.key === "Enter" && purgeInput?.value === collectionName) {
                                try {
                                    await this.plugin.chromaClient.deleteCollection();
                                    new Notice(`Purged: ${collectionName}`);
                                } catch (err: any) {
                                    new Notice(`Failed: ${err.message}`);
                                }
                                resetPurge();
                            } else if (e.key === "Escape") {
                                resetPurge();
                            }
                        });
                    }
                });
        });

        // ── Debug ──
        this.createSubHeader(maintenanceSection.contentEl, "Debug");

        new Setting(maintenanceSection.contentEl)
            .setName("Enable debug logging")
            .setDesc("Write logs to chromadb-sync-debug.log")
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.debugEnabled)
                    .onChange(async (value) => {
                        this.plugin.settings.debugEnabled = value;
                        await this.plugin.saveSettings();
                        this.plugin.logger.setEnabled(value);
                    })
            );

        new Setting(maintenanceSection.contentEl)
            .setName("Clear debug log")
            .setDesc("Delete log file contents")
            .addButton((btn) =>
                btn.setButtonText("Clear").onClick(async () => {
                    await this.plugin.logger.clear();
                    new Notice("Debug log cleared");
                })
            );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────────────────

    private createSubHeader(containerEl: HTMLElement, title: string, badgeText?: string): void {
        const header = containerEl.createEl("div", { cls: "cdb-sub-header" });
        header.createEl("h4", { text: title });
        if (badgeText) {
            header.createEl("span", { cls: "cdb-sub-badge", text: badgeText });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Styles
    // ─────────────────────────────────────────────────────────────────────────

    private addStyles(): void {
        if (document.getElementById("cdb-settings-styles")) {
            return;
        }

        const style = document.createElement("style");
        style.id = "cdb-settings-styles";
        style.textContent = `
            /* ═══════════════════════════════════════════════════════════════
               Header
               ═══════════════════════════════════════════════════════════════ */
            .cdb-settings-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-bottom: 20px;
                padding-bottom: 16px;
                border-bottom: 1px solid var(--background-modifier-border);
            }

            .cdb-settings-header h2 {
                margin: 0;
                font-size: 20px;
                font-weight: 700;
                letter-spacing: -0.02em;
            }

            .cdb-toggle-all {
                display: flex;
                gap: 6px;
            }

            .cdb-toggle-btn {
                padding: 5px 12px;
                font-size: 11px;
                font-weight: 500;
                letter-spacing: 0.02em;
                text-transform: uppercase;
                border: 1px solid var(--background-modifier-border);
                border-radius: 4px;
                background: transparent;
                color: var(--text-muted);
                cursor: pointer;
                transition: all 0.15s ease;
            }

            .cdb-toggle-btn:hover {
                background: var(--background-modifier-hover);
                color: var(--text-normal);
            }

            /* ═══════════════════════════════════════════════════════════════
               Master Control
               ═══════════════════════════════════════════════════════════════ */
            .cdb-master-control {
                padding: 16px 20px;
                margin-bottom: 20px;
                background: var(--background-secondary);
                border-radius: 10px;
                border: 1px solid var(--background-modifier-border);
                position: relative;
                overflow: hidden;
            }

            .cdb-master-control::before {
                content: '';
                position: absolute;
                left: 0;
                top: 0;
                bottom: 0;
                width: 4px;
                background: var(--interactive-accent);
                transition: background 0.25s ease;
            }

            .cdb-master-control.disabled::before {
                background: var(--text-faint);
            }

            .cdb-master-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
            }

            .cdb-master-left {
                display: flex;
                align-items: center;
                gap: 14px;
            }

            .cdb-status-dot {
                width: 10px;
                height: 10px;
                border-radius: 50%;
                background: var(--text-success);
                box-shadow: 0 0 8px rgba(70, 167, 88, 0.5);
                transition: all 0.25s ease;
                flex-shrink: 0;
            }

            .cdb-status-dot.disconnected {
                background: var(--text-error);
                box-shadow: 0 0 8px rgba(229, 72, 77, 0.4);
            }

            .cdb-master-title {
                font-size: 15px;
                font-weight: 600;
            }

            .cdb-master-desc {
                font-size: 12px;
                color: var(--text-muted);
                margin-top: 1px;
            }

            .cdb-master-toggle {
                border: none !important;
                padding: 0 !important;
            }

            .cdb-master-toggle .setting-item-info {
                display: none;
            }

            /* ═══════════════════════════════════════════════════════════════
               Collapsible Sections
               ═══════════════════════════════════════════════════════════════ */
            .cdb-section {
                margin-bottom: 12px;
                border: 1px solid var(--background-modifier-border);
                border-radius: 10px;
                overflow: hidden;
                transition: border-color 0.15s ease;
            }

            .cdb-section:hover {
                border-color: #444;
            }

            .cdb-section-header {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 12px 16px;
                background: var(--background-secondary);
                cursor: pointer;
                user-select: none;
                transition: background 0.15s ease;
            }

            .cdb-section-header:hover {
                background: var(--background-modifier-hover);
            }

            .cdb-section-chevron {
                font-size: 10px;
                color: var(--text-muted);
                transition: transform 0.15s ease;
                flex-shrink: 0;
            }

            .cdb-section-title {
                font-weight: 600;
                font-size: 13px;
                flex: 1;
                letter-spacing: 0.01em;
            }

            .cdb-section-badge {
                padding: 2px 8px;
                font-size: 10px;
                font-weight: 600;
                letter-spacing: 0.03em;
                border-radius: 100px;
                background: rgba(124, 92, 191, 0.15);
                color: var(--interactive-accent);
            }

            .cdb-section-content {
                padding: 4px 16px 16px;
                border-top: 1px solid var(--background-modifier-border);
            }

            .cdb-section-content.collapsed {
                display: none;
            }

            /* ═══════════════════════════════════════════════════════════════
               Sub-headers
               ═══════════════════════════════════════════════════════════════ */
            .cdb-sub-header {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 18px 0 10px;
                padding-bottom: 6px;
                border-bottom: 1px solid var(--background-modifier-border);
            }

            .cdb-sub-header:first-child {
                margin-top: 12px;
            }

            .cdb-sub-header h4 {
                font-size: 11px;
                font-weight: 600;
                text-transform: uppercase;
                letter-spacing: 0.06em;
                color: var(--text-muted);
                margin: 0;
                padding: 0;
                border: none;
            }

            .cdb-sub-badge {
                padding: 1px 6px;
                font-size: 9px;
                font-weight: 600;
                border-radius: 100px;
                background: var(--background-modifier-border);
                color: var(--text-muted);
            }

            .cdb-sub-description {
                font-size: 12px;
                color: var(--text-muted);
                margin-bottom: 12px;
                line-height: 1.4;
            }

            /* ═══════════════════════════════════════════════════════════════
               Sub-collapse (nested)
               ═══════════════════════════════════════════════════════════════ */
            .cdb-sub-collapse {
                margin-top: 12px;
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                overflow: hidden;
            }

            .cdb-sub-collapse-header {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 8px 12px;
                background: var(--background-primary-alt, var(--background-secondary));
                cursor: pointer;
                user-select: none;
                font-size: 12px;
                font-weight: 500;
                color: var(--text-muted);
                transition: all 0.15s ease;
            }

            .cdb-sub-collapse-header:hover {
                background: var(--background-modifier-hover);
                color: var(--text-normal);
            }

            .cdb-sub-collapse-chevron {
                font-size: 8px;
                transition: transform 0.2s ease;
            }

            .cdb-sub-collapse-content {
                padding: 4px 12px 12px;
            }

            .cdb-sub-collapse.collapsed .cdb-sub-collapse-content {
                display: none;
            }

            .cdb-format-label {
                font-size: 11px;
                font-weight: 600;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                color: var(--text-muted);
                margin: 12px 0 4px;
            }

            .cdb-format-label:first-child {
                margin-top: 8px;
            }

            /* ═══════════════════════════════════════════════════════════════
               Number Input
               ═══════════════════════════════════════════════════════════════ */
            .cdb-number-group {
                display: inline-flex;
                align-items: center;
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                overflow: hidden;
                background: var(--background-primary);
            }

            .cdb-number-btn {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 28px;
                height: 32px;
                background: var(--background-secondary);
                border: none;
                color: var(--text-muted);
                cursor: pointer;
                font-size: 14px;
                transition: all 0.15s ease;
            }

            .cdb-number-btn:hover {
                background: var(--background-modifier-hover);
                color: var(--text-normal);
            }

            .cdb-number-btn:active {
                background: var(--interactive-accent);
                color: var(--text-on-accent);
            }

            .cdb-number-input {
                width: 56px;
                padding: 6px 4px;
                text-align: center;
                font-size: 13px;
                font-family: var(--font-monospace);
                background: transparent;
                border: none;
                color: var(--text-normal);
                outline: none;
                -moz-appearance: textfield;
            }

            .cdb-number-input::-webkit-inner-spin-button,
            .cdb-number-input::-webkit-outer-spin-button {
                -webkit-appearance: none;
            }

            .cdb-number-unit {
                font-size: 11px;
                color: var(--text-faint);
                padding: 0 8px 0 6px;
            }

            /* ═══════════════════════════════════════════════════════════════
               File Tag List
               ═══════════════════════════════════════════════════════════════ */
            .cdb-file-tag-list {
                margin: 8px 0 4px;
            }

            .cdb-file-tag-entry {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 7px 10px;
                margin-bottom: 4px;
                background: var(--background-secondary);
                border-radius: 6px;
                border: 1px solid transparent;
                transition: border-color 0.15s ease;
            }

            .cdb-file-tag-entry:hover {
                border-color: var(--background-modifier-border);
            }

            .cdb-file-tag-path {
                font-family: var(--font-monospace);
                font-size: 12px;
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .cdb-file-tag-pills {
                display: flex;
                align-items: center;
                gap: 4px;
                flex-shrink: 0;
                flex-wrap: wrap;
            }

            .cdb-mode-badge {
                font-size: 9px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                padding: 2px 6px;
                border-radius: 100px;
                margin-right: 2px;
            }

            .cdb-mode-badge.add {
                background: rgba(70, 167, 88, 0.15);
                color: var(--text-success);
            }

            .cdb-mode-badge.override {
                background: rgba(229, 161, 0, 0.15);
                color: #e5a100;
            }

            .cdb-file-tag-remove {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 20px;
                height: 20px;
                border: none;
                border-radius: 4px;
                background: transparent;
                color: var(--text-faint);
                cursor: pointer;
                font-size: 15px;
                transition: all 0.15s ease;
                flex-shrink: 0;
                opacity: 0;
            }

            .cdb-file-tag-entry:hover .cdb-file-tag-remove {
                opacity: 1;
            }

            .cdb-file-tag-remove:hover {
                background: rgba(229, 72, 77, 0.08);
                color: var(--text-error);
            }

            /* ═══════════════════════════════════════════════════════════════
               Metadata Toggle Cards
               ═══════════════════════════════════════════════════════════════ */
            .cdb-meta-grid {
                display: grid;
                grid-template-columns: repeat(3, 1fr);
                gap: 8px;
                margin-top: 8px;
            }

            .cdb-meta-card {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
                padding: 12px 8px;
                background: var(--background-secondary);
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                cursor: pointer;
                transition: all 0.15s ease;
                text-align: center;
            }

            .cdb-meta-card:hover {
                background: var(--background-modifier-hover);
            }

            .cdb-meta-card.active {
                border-color: var(--interactive-accent);
                background: rgba(124, 92, 191, 0.1);
            }

            .cdb-meta-icon {
                font-size: 18px;
                font-family: var(--font-monospace);
                opacity: 0.4;
                transition: opacity 0.15s ease;
            }

            .cdb-meta-card.active .cdb-meta-icon {
                opacity: 1;
            }

            .cdb-meta-label {
                font-size: 11px;
                font-weight: 500;
                color: var(--text-muted);
            }

            .cdb-meta-card.active .cdb-meta-label {
                color: var(--text-normal);
            }

            /* ═══════════════════════════════════════════════════════════════
               Buttons
               ═══════════════════════════════════════════════════════════════ */
            .cdb-btn-group {
                display: flex;
                gap: 8px;
            }

            .cdb-btn {
                padding: 7px 16px;
                font-size: 12.5px;
                font-weight: 500;
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                background: var(--background-secondary);
                color: var(--text-normal);
                cursor: pointer;
                transition: all 0.15s ease;
                white-space: nowrap;
            }

            .cdb-btn:hover {
                background: var(--background-modifier-hover);
            }

            .cdb-btn-primary {
                background: var(--interactive-accent);
                color: var(--text-on-accent);
                border-color: var(--interactive-accent);
            }

            .cdb-btn-primary:hover {
                filter: brightness(1.1);
            }

            .cdb-btn-success {
                background: var(--text-success) !important;
                color: var(--text-on-accent) !important;
                border-color: var(--text-success) !important;
            }

            .cdb-btn-danger {
                background: transparent !important;
                color: #c33 !important;
                border-color: #c33 !important;
            }

            .cdb-btn-danger:hover {
                background: #c33 !important;
                color: var(--text-on-accent) !important;
            }

            .cdb-btn-confirming {
                background: var(--text-error) !important;
                color: var(--text-on-accent) !important;
                border-color: var(--text-error) !important;
                animation: cdb-danger-pulse 1s ease-in-out infinite;
            }

            @keyframes cdb-danger-pulse {
                0%, 100% { box-shadow: 0 0 0 0 rgba(229, 72, 77, 0.3); }
                50% { box-shadow: 0 0 0 4px rgba(229, 72, 77, 0.1); }
            }

            .cdb-purge-input {
                padding: 6px 10px;
                font-family: var(--font-monospace);
                font-size: 12px;
                background: var(--background-primary);
                border: 1px solid var(--text-error);
                border-radius: 6px;
                color: var(--text-error);
                outline: none;
                width: 160px;
                margin-right: 8px;
                animation: cdb-shake-in 0.3s ease;
            }

            .cdb-purge-input::placeholder {
                color: rgba(229, 72, 77, 0.4);
            }

            @keyframes cdb-shake-in {
                0%, 100% { transform: translateX(0); }
                25% { transform: translateX(-3px); }
                75% { transform: translateX(3px); }
            }

            /* ═══════════════════════════════════════════════════════════════
               Text areas
               ═══════════════════════════════════════════════════════════════ */
            .cdb-section-content textarea {
                width: 100%;
                min-height: 80px;
                font-family: var(--font-monospace);
                font-size: 12px;
            }

            /* Full-width setting control */
            .setting-item-control-full {
                width: 100%;
                margin-top: 8px;
            }

            .setting-item:has(.setting-item-control-full) {
                flex-direction: column;
                align-items: flex-start;
            }

            .setting-item:has(.setting-item-control-full) .setting-item-info {
                width: 100%;
            }
        `;
        document.head.appendChild(style);
    }
}
