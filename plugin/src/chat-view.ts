// ════════════════════════════════════════════════════════════════════════════
// Vault Query View
// Unified query panel: semantic search + AI synthesis with source citations
// ════════════════════════════════════════════════════════════════════════════

import { ItemView, WorkspaceLeaf, TFile, TFolder, Notice, setIcon } from "obsidian";
import type ChromaDBSyncPlugin from "./main";

export const VIEW_TYPE_CHROMADB = "chromadb-assistant-view";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface SuggestionItem {
    type:         "note" | "folder" | "command";
    label:        string;
    value:        string;
    description?: string;
    icon?:        string;
}

interface SlashCommand {
    name:        string;
    description: string;
    icon:        string;
    action:      (query: string, context: string[]) => Promise<string> | string;
}

interface QueryBlock {
    id:              string;
    query:           string;
    timestamp:       number;
    answer?:         string;
    model?:          string;
    sources:         Array<{
        source:     string;
        filename:   string;
        distance:   number;
        document?:  string;
        metadata?:  Record<string, unknown>;
    }>;
    error?:          string;
    synthesized:     boolean;
    parentId?:       string;
    contextSummary?: string;
}

interface ActivityEntry {
    timestamp: number;
    type:      "sync" | "delete" | "query" | "error" | "info";
    message:   string;
}

// Shared activity log (persists across view re-renders)
const activityLog: ActivityEntry[] = [];
const MAX_ACTIVITY_ENTRIES = 15;

export function logActivity(type: ActivityEntry["type"], message: string): void {
    activityLog.push({
        timestamp: Date.now(),
        type,
        message,
    });
    if (activityLog.length > MAX_ACTIVITY_ENTRIES) {
        activityLog.shift();
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Error Handling Helpers
// ─────────────────────────────────────────────────────────────────────────────

interface FormattedError {
    isCollectionMissing: boolean;
    message:             string;
    suggestion?:         string;
}

function formatChromaError(error: Error): FormattedError {
    const msg = error.message || String(error);

    if (msg.includes("does not exist") || msg.includes("Collection") && msg.includes("not")) {
        return {
            isCollectionMissing: true,
            message:             "No data synced yet",
            suggestion:          "Run 'Sync entire vault' from the command palette to enable search.",
        };
    }

    if (msg.includes("ECONNREFUSED") || msg.includes("Failed to fetch") || msg.includes("network")) {
        return {
            isCollectionMissing: false,
            message:             "Cannot connect to backend",
            suggestion:          "Check that the backend server is running and the URL is correct in settings.",
        };
    }

    return {
        isCollectionMissing: false,
        message:             msg,
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// View Implementation
// ─────────────────────────────────────────────────────────────────────────────

export class ChromaDBView extends ItemView {
    plugin:             ChromaDBSyncPlugin;
    contentEl:          HTMLElement;
    queryBlocks:        QueryBlock[] = [];
    synthesizeMode:     boolean = false;
    filterTag:          string = "";
    activeContextBlock: QueryBlock | null = null;

    // DOM references
    private inputEl:         HTMLTextAreaElement | null = null;
    private resultsEl:       HTMLElement | null = null;
    private suggestionEl:    HTMLElement | null = null;
    private syncFooterEl:    HTMLElement | null = null;
    private syncDetailEl:    HTMLElement | null = null;
    private historyDrawerEl: HTMLElement | null = null;

    // Autocomplete state
    private suggestions:    SuggestionItem[] = [];
    private selectedIndex:  number = 0;
    private triggerStart:   number = -1;
    private triggerType:    "@" | "/" | null = null;
    private mentionedNotes: string[] = [];

    // Note preview
    private previewEl:      HTMLElement | null = null;
    private previewTimeout: number | null = null;

    // Sync state
    private syncRefreshTimer: number | null = null;

    // Cached stats
    private cachedStats:      { chunkCount: number; folderTagCount: number } | null = null;
    private statsLastFetched: number = 0;
    private static STATS_CACHE_MS = 30000;

    // Slash commands
    private slashCommands: SlashCommand[] = [
        { name: "summarize", description: "Summarize a note",           icon: "file-text",      action: (q) => `/summarize ${q}` },
        { name: "explain",   description: "Explain a concept",          icon: "help-circle",    action: (q) => `/explain ${q}` },
        { name: "related",   description: "Find related notes",         icon: "git-branch",     action: (q) => `/related ${q}` },
        { name: "ask",       description: "Ask about your vault",       icon: "message-circle", action: (q) => q },
        { name: "search",    description: "Semantic search",            icon: "search",         action: (q) => `/search ${q}` },
        { name: "tags",      description: "List available folder tags", icon: "tag",            action: () => "/tags" },
        { name: "clear",     description: "Clear query history",        icon: "trash-2",        action: () => "/clear" },
    ];

    constructor(leaf: WorkspaceLeaf, plugin: ChromaDBSyncPlugin) {
        super(leaf);
        this.plugin = plugin;
    }

    getViewType(): string  { return VIEW_TYPE_CHROMADB; }
    getDisplayText(): string { return "Vault Query"; }
    getIcon(): string      { return "search"; }

    // ─────────────────────────────────────────────────────────────────────────
    // Lifecycle
    // ─────────────────────────────────────────────────────────────────────────

    async onOpen(): Promise<void> {
        // Initialize default mode from settings
        this.synthesizeMode = this.plugin.settings.defaultSynthesizeMode;

        // Obsidian view-header action icons
        this.addAction("settings", "Settings", () => {
            const setting = (this.app as any).setting;
            if (setting) {
                setting.open();
                setting.openTabById("chromadb-sync");
            }
        });

        this.addAction("refresh-cw", "Refresh", () => {
            this.queryBlocks = [];
            this.renderQueryBlocks();
            this.renderSyncFooter();
        });

        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass("cdb-panel");

        this.addStyles(container);
        this.renderPanel(container);
    }

    async onClose(): Promise<void> {
        if (this.syncRefreshTimer !== null) {
            window.clearInterval(this.syncRefreshTimer);
            this.syncRefreshTimer = null;
        }
        this.hidePreview();
        if (this.previewEl) {
            this.previewEl.remove();
            this.previewEl = null;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Context Menu Integration (called from main.ts)
    // ─────────────────────────────────────────────────────────────────────────

    setContextFile(file: TFile): void {
        if (!this.mentionedNotes.includes(file.path)) {
            this.mentionedNotes.push(file.path);
        }
        if (this.inputEl) {
            this.inputEl.value = `@[[${file.basename}]] `;
            this.inputEl.focus();
        }
    }

    setContextText(text: string): void {
        const truncated = text.slice(0, 500) + (text.length > 500 ? "..." : "");

        // Create a context query block immediately
        const block: QueryBlock = {
            id:          Date.now().toString(),
            query:       `[Selected text]:\n"${truncated}"`,
            timestamp:   Date.now(),
            sources:     [],
            synthesized: false,
        };
        this.queryBlocks.unshift(block);
        this.renderQueryBlocks();

        if (this.inputEl) {
            this.inputEl.placeholder = "Ask about this selection...";
            this.inputEl.focus();
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // Panel Layout
    // ═══════════════════════════════════════════════════════════════════════════

    private renderPanel(container: HTMLElement): void {
        // ─────────────────────────────────────────────────────────────────────
        // Header
        // ─────────────────────────────────────────────────────────────────────
        const header = container.createEl("div", { cls: "cdb-header" });

        const titleEl = header.createEl("div", { cls: "cdb-title" });
        const titleIcon = titleEl.createEl("span", { cls: "cdb-title-icon" });
        setIcon(titleIcon, "search");
        titleEl.createEl("span", { text: "Vault Query" });

        const actions = header.createEl("div", { cls: "cdb-header-actions" });

        const historyBtn = actions.createEl("button", { cls: "cdb-action-btn", attr: { "aria-label": "Query history" } });
        setIcon(historyBtn, "list");
        historyBtn.addEventListener("click", () => this.toggleHistoryDrawer());

        const settingsBtn = actions.createEl("button", { cls: "cdb-action-btn", attr: { "aria-label": "Settings" } });
        setIcon(settingsBtn, "settings");
        settingsBtn.addEventListener("click", () => {
            const setting = (this.app as any).setting;
            if (setting) {
                setting.open();
                setting.openTabById("chromadb-sync");
            }
        });

        // ─────────────────────────────────────────────────────────────────────
        // Query Input Area
        // ─────────────────────────────────────────────────────────────────────
        const queryArea = container.createEl("div", { cls: "cdb-query-area" });
        this.renderQueryInput(queryArea);

        // ─────────────────────────────────────────────────────────────────────
        // Results Area (scrollable)
        // ─────────────────────────────────────────────────────────────────────
        this.resultsEl = container.createEl("div", { cls: "cdb-results" });
        this.renderEmptyState();

        // ─────────────────────────────────────────────────────────────────────
        // Sync Detail (expandable, above footer)
        // ─────────────────────────────────────────────────────────────────────
        this.syncDetailEl = container.createEl("div", { cls: "cdb-sync-detail" });

        // ─────────────────────────────────────────────────────────────────────
        // Sync Footer
        // ─────────────────────────────────────────────────────────────────────
        this.syncFooterEl = container.createEl("div", { cls: "cdb-sync-footer" });
        this.syncFooterEl.addEventListener("click", () => this.toggleSyncDetail());
        this.renderSyncFooter();

        // Start sync footer refresh
        this.syncRefreshTimer = window.setInterval(() => {
            this.renderSyncFooter();
        }, 5000);

        // ─────────────────────────────────────────────────────────────────────
        // History Drawer (overlay)
        // ─────────────────────────────────────────────────────────────────────
        this.historyDrawerEl = container.createEl("div", { cls: "cdb-history-drawer" });
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // Query Input
    // ═══════════════════════════════════════════════════════════════════════════

    private renderQueryInput(container: HTMLElement): void {
        // Input wrapper (textarea + submit button)
        const inputWrapper = container.createEl("div", { cls: "cdb-input-wrapper" });

        // Suggestion popup (positioned above input)
        this.suggestionEl = inputWrapper.createEl("div", { cls: "cdb-suggestions hidden" });

        this.inputEl = inputWrapper.createEl("textarea", {
            cls:  "cdb-input",
            attr: {
                rows:        "1",
                placeholder: "Search vault or ask a question...",
            },
        }) as HTMLTextAreaElement;

        const submitBtn = inputWrapper.createEl("button", { cls: "cdb-submit-btn", attr: { "aria-label": "Submit query" } });
        setIcon(submitBtn, "arrow-right");

        // Auto-resize textarea
        this.inputEl.addEventListener("input", () => {
            if (!this.inputEl) return;
            this.inputEl.style.height = "auto";
            this.inputEl.style.height = Math.min(this.inputEl.scrollHeight, 80) + "px";
        });

        // Autocomplete handlers
        this.setupAutocomplete(this.inputEl);

        // Submit handlers
        this.inputEl.addEventListener("keydown", (e) => {
            // Let autocomplete handle navigation keys if visible
            if (this.suggestionEl && !this.suggestionEl.hasClass("hidden")) {
                if (["ArrowDown", "ArrowUp", "Enter", "Escape", "Tab"].includes(e.key)) {
                    return;
                }
            }
            if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                this.submitQuery();
            }
        });

        submitBtn.addEventListener("click", () => this.submitQuery());

        // ─────────────────────────────────────────────────────────────────────
        // Context indicator (visible when following up on a previous query)
        // ─────────────────────────────────────────────────────────────────────
        this.renderContextIndicator(container);

        // ─────────────────────────────────────────────────────────────────────
        // Options row: filter pills + synthesis toggle
        // ─────────────────────────────────────────────────────────────────────
        const optionsRow = container.createEl("div", { cls: "cdb-options" });

        // Filter pills container
        const filtersEl = optionsRow.createEl("div", { cls: "cdb-filters" });
        this.renderFilterPills(filtersEl);

        // Synthesis toggle
        const modeSwitch = optionsRow.createEl("span", {
            cls: `cdb-mode-switch ${this.synthesizeMode ? "active" : ""}`,
        });
        const modeDot = modeSwitch.createEl("span", { cls: "cdb-mode-dot" });
        modeSwitch.createEl("span", { text: "Synthesize" });

        modeSwitch.addEventListener("click", () => {
            this.synthesizeMode = !this.synthesizeMode;
            modeSwitch.toggleClass("active", this.synthesizeMode);
        });

        this.inputEl.focus();
    }

    private filterPillsExpanded = false;

    private renderFilterPills(container: HTMLElement): void {
        container.empty();

        // Show active filter pill if set (always visible)
        if (this.filterTag) {
            const activePill = container.createEl("span", { cls: "cdb-filter-pill active" });
            activePill.createEl("span", { text: this.filterTag });
            const closeX = activePill.createEl("span", { cls: "cdb-pill-x", text: "\u00d7" });
            closeX.addEventListener("click", (e) => {
                e.stopPropagation();
                this.filterTag = "";
                this.filterPillsExpanded = false;
                this.renderFilterPills(container);
            });
        }

        if (!this.filterPillsExpanded) {
            // ─────────────────────────────────────────────────────────────
            // Collapsed: show "+ Filter" button
            // ─────────────────────────────────────────────────────────────
            const addPill = container.createEl("span", { cls: "cdb-filter-pill" });
            addPill.createEl("span", { text: "+ Filter" });
            addPill.addEventListener("click", () => {
                this.filterPillsExpanded = true;
                this.renderFilterPills(container);
            });
        } else {
            // ─────────────────────────────────────────────────────────────
            // Expanded: fetch tags and show all as clickable pills
            // ─────────────────────────────────────────────────────────────
            const loadingPill = container.createEl("span", { cls: "cdb-filter-pill", text: "Loading..." });

            this.plugin.chromaClient.getFolderTags().then((tags) => {
                loadingPill.remove();

                if (tags.length === 0) {
                    const emptyPill = container.createEl("span", { cls: "cdb-filter-pill", text: "No tags found" });
                    setTimeout(() => {
                        this.filterPillsExpanded = false;
                        this.renderFilterPills(container);
                    }, 1500);
                    return;
                }

                for (const tag of tags) {
                    if (tag === this.filterTag) continue; // Already shown as active pill
                    const pill = container.createEl("span", { cls: "cdb-filter-pill cdb-filter-option" });
                    pill.createEl("span", { text: tag });
                    pill.addEventListener("click", () => {
                        this.filterTag = tag;
                        this.filterPillsExpanded = false;
                        this.renderFilterPills(container);
                    });
                }

                // Collapse button
                const closePill = container.createEl("span", { cls: "cdb-filter-pill" });
                closePill.createEl("span", { text: "\u00d7" });
                closePill.addEventListener("click", () => {
                    this.filterPillsExpanded = false;
                    this.renderFilterPills(container);
                });
            }).catch(() => {
                loadingPill.textContent = "Error loading tags";
                setTimeout(() => {
                    this.filterPillsExpanded = false;
                    this.renderFilterPills(container);
                }, 1500);
            });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Follow-up Context
    // ─────────────────────────────────────────────────────────────────────────

    private contextIndicatorEl: HTMLElement | null = null;

    private renderContextIndicator(container: HTMLElement): void {
        this.contextIndicatorEl = container.createEl("div", { cls: "cdb-context-indicator hidden" });
    }

    private updateContextIndicator(): void {
        if (!this.contextIndicatorEl) return;
        this.contextIndicatorEl.empty();

        if (!this.activeContextBlock) {
            this.contextIndicatorEl.addClass("hidden");
            if (this.inputEl) {
                this.inputEl.placeholder = "Search vault or ask a question...";
            }
            return;
        }

        this.contextIndicatorEl.removeClass("hidden");

        const iconEl = this.contextIndicatorEl.createEl("span", { cls: "cdb-context-icon" });
        setIcon(iconEl, "corner-down-right");

        const truncated = this.activeContextBlock.query.slice(0, 50)
            + (this.activeContextBlock.query.length > 50 ? "..." : "");
        this.contextIndicatorEl.createEl("span", {
            cls:  "cdb-context-text",
            text: `Following up on: ${truncated}`,
        });

        const closeBtn = this.contextIndicatorEl.createEl("span", { cls: "cdb-context-close", text: "\u00d7" });
        closeBtn.addEventListener("click", () => this.clearFollowUpContext());

        if (this.inputEl) {
            this.inputEl.placeholder = "Ask a follow-up...";
            this.inputEl.focus();
        }
    }

    private setFollowUpContext(block: QueryBlock): void {
        this.activeContextBlock = block;
        // Auto-enable synthesis for follow-ups (you're continuing a conversation)
        this.synthesizeMode = true;
        this.updateContextIndicator();
    }

    private clearFollowUpContext(): void {
        this.activeContextBlock = null;
        this.updateContextIndicator();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // Query Submission
    // ═══════════════════════════════════════════════════════════════════════════

    private async submitQuery(): Promise<void> {
        if (!this.inputEl || !this.resultsEl) return;

        const query = this.inputEl.value.trim();
        if (!query) return;

        // Clear input
        this.inputEl.value = "";
        this.inputEl.style.height = "auto";
        this.hideSuggestions();

        // ─────────────────────────────────────────────────────────────────────
        // Handle slash commands
        // ─────────────────────────────────────────────────────────────────────
        if (query.startsWith("/")) {
            const handled = await this.handleSlashCommand(query);
            if (handled) {
                this.mentionedNotes = [];
                return;
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Build follow-up context (if following up on a previous query)
        // ─────────────────────────────────────────────────────────────────────
        const parentBlock = this.activeContextBlock;
        let contextSummary: string | undefined;

        if (parentBlock) {
            const sourceNames = parentBlock.sources.map((s) => s.filename).join(", ");
            contextSummary = [
                `Previous question: ${parentBlock.query}`,
                parentBlock.answer ? `Previous answer: ${parentBlock.answer}` : "",
                sourceNames ? `Sources consulted: ${sourceNames}` : "",
            ].filter(Boolean).join("\n");
        }

        // Clear follow-up state
        this.activeContextBlock = null;
        this.updateContextIndicator();

        // ─────────────────────────────────────────────────────────────────────
        // Create query block
        // ─────────────────────────────────────────────────────────────────────
        const block: QueryBlock = {
            id:             Date.now().toString(),
            query:          query,
            timestamp:      Date.now(),
            sources:        [],
            synthesized:    this.synthesizeMode,
            parentId:       parentBlock?.id,
            contextSummary: contextSummary,
        };
        this.queryBlocks.unshift(block);
        this.renderQueryBlocks();

        // ─────────────────────────────────────────────────────────────────────
        // Execute query
        // ─────────────────────────────────────────────────────────────────────
        try {
            const filterTag = this.filterTag || undefined;

            if (this.synthesizeMode) {
                // Build context: follow-up context + @mentioned notes
                let contextQuery = contextSummary
                    ? `${contextSummary}\n\nFollow-up question: ${query}`
                    : query;
                if (this.mentionedNotes.length > 0) {
                    const noteContents: string[] = [];
                    for (const notePath of this.mentionedNotes) {
                        const file = this.app.vault.getAbstractFileByPath(notePath);
                        if (file instanceof TFile) {
                            const content = await this.app.vault.cachedRead(file);
                            noteContents.push(`--- ${file.basename} ---\n${content.slice(0, 2000)}`);
                        }
                    }
                    if (noteContents.length > 0) {
                        contextQuery = `Context from mentioned notes:\n${noteContents.join("\n\n")}\n\nQuestion: ${query}`;
                    }
                }

                const model  = this.plugin.settings.ollamaModel || undefined;
                const result = await this.plugin.chromaClient.synthesize(contextQuery, 5, model, filterTag);

                block.answer  = result.answer;
                block.model   = result.model;
                block.sources = (result.sources || []).map((s: any) => ({
                    source:   s.source,
                    filename: s.filename,
                    distance: s.distance,
                }));

                logActivity("query", `Synthesis: "${query.slice(0, 30)}${query.length > 30 ? "..." : ""}"`);
            } else {
                const results = await this.plugin.chromaClient.query(query, 10, filterTag);

                block.sources = results.map((r: any) => ({
                    source:   r.metadata?.source || "Unknown",
                    filename: (r.metadata?.source as string)?.split("/").pop() || "Unknown",
                    distance: r.distance,
                    document: r.document,
                    metadata: r.metadata,
                }));

                logActivity("query", `Search: "${query.slice(0, 30)}${query.length > 30 ? "..." : ""}" (${results.length} results)`);
            }
        } catch (error) {
            const formatted = formatChromaError(error);
            block.error = formatted.message;
            if (formatted.suggestion) {
                block.error += `\n${formatted.suggestion}`;
            }
            logActivity("error", `Query failed: ${formatted.message}`);
        }

        // Clear mentioned notes
        this.mentionedNotes = [];

        // Re-render
        this.renderQueryBlocks();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Slash Command Handling
    // ─────────────────────────────────────────────────────────────────────────

    private async handleSlashCommand(query: string): Promise<boolean> {
        const parts   = query.slice(1).split(/\s+/);
        const command = parts[0].toLowerCase();
        const args    = parts.slice(1).join(" ");

        switch (command) {
            case "clear":
                this.queryBlocks = [];
                this.renderEmptyState();
                new Notice("Query history cleared");
                return true;

            case "tags": {
                const tags    = await this.plugin.chromaClient.getFolderTags();
                const tagList = tags.length > 0 ? tags.join(", ") : "No tags found";
                const block: QueryBlock = {
                    id:          Date.now().toString(),
                    query:       "/tags",
                    timestamp:   Date.now(),
                    answer:      `Available tags:\n${tagList}`,
                    sources:     [],
                    synthesized: false,
                };
                this.queryBlocks.unshift(block);
                this.renderQueryBlocks();
                return true;
            }

            case "search": {
                if (!args) {
                    new Notice("Usage: /search <query>");
                    return true;
                }
                // Re-enter as a regular search
                this.synthesizeMode = false;
                if (this.inputEl) {
                    this.inputEl.value = args;
                }
                await this.submitQuery();
                return true;
            }

            case "related": {
                const activeFile  = this.app.workspace.getActiveFile();
                const searchQuery = args || activeFile?.basename || "";
                if (!searchQuery) {
                    new Notice("No note specified and no active file");
                    return true;
                }

                const block: QueryBlock = {
                    id:          Date.now().toString(),
                    query:       `/related ${searchQuery}`,
                    timestamp:   Date.now(),
                    sources:     [],
                    synthesized: false,
                };
                this.queryBlocks.unshift(block);
                this.renderQueryBlocks();

                try {
                    const results = await this.plugin.chromaClient.query(searchQuery, 5);
                    block.sources = results.map((r: any) => ({
                        source:   r.metadata?.source || "Unknown",
                        filename: (r.metadata?.source as string)?.split("/").pop() || "Unknown",
                        distance: r.distance,
                        document: r.document,
                        metadata: r.metadata,
                    }));
                } catch (error) {
                    block.error = formatChromaError(error).message;
                }
                this.renderQueryBlocks();
                return true;
            }

            case "summarize": {
                if (!args && this.mentionedNotes.length === 0) {
                    const activeFile = this.app.workspace.getActiveFile();
                    if (!activeFile) {
                        new Notice("No active note. Use /summarize @[[note]] to specify one.");
                        return true;
                    }
                    this.mentionedNotes.push(activeFile.path);

                    const block: QueryBlock = {
                        id:          Date.now().toString(),
                        query:       `/summarize [[${activeFile.basename}]]`,
                        timestamp:   Date.now(),
                        sources:     [],
                        synthesized: true,
                    };
                    this.queryBlocks.unshift(block);
                    this.renderQueryBlocks();

                    try {
                        const content = await this.app.vault.cachedRead(activeFile);
                        const model   = this.plugin.settings.ollamaModel || undefined;
                        const result  = await this.plugin.chromaClient.synthesize(
                            `Please summarize the following note:\n\n${content.slice(0, 4000)}`,
                            3,
                            model
                        );
                        block.answer = result.answer;
                        block.model  = result.model;
                    } catch (error) {
                        block.error = formatChromaError(error).message;
                    }

                    this.mentionedNotes = [];
                    this.renderQueryBlocks();
                    return true;
                }
                // Fall through to normal processing if args/mentions exist
                return false;
            }

            default:
                return false;
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // Query Block Rendering
    // ═══════════════════════════════════════════════════════════════════════════

    private renderEmptyState(): void {
        if (!this.resultsEl) return;
        this.resultsEl.empty();

        const empty = this.resultsEl.createEl("div", { cls: "cdb-empty" });
        const iconEl = empty.createEl("div", { cls: "cdb-empty-icon" });
        setIcon(iconEl, "search");
        empty.createEl("div", {
            cls:  "cdb-empty-text",
            text: "Search your vault documentation\nor ask a question to get started",
        });
        empty.createEl("div", {
            cls:  "cdb-empty-hint",
            text: "@ to reference notes \u00b7 / for commands",
        });
    }

    private renderQueryBlocks(): void {
        if (!this.resultsEl) return;
        this.resultsEl.empty();

        if (this.queryBlocks.length === 0) {
            this.renderEmptyState();
            return;
        }

        for (const block of this.queryBlocks) {
            this.renderQueryBlock(this.resultsEl, block);
        }
    }

    private renderQueryBlock(container: HTMLElement, block: QueryBlock): void {
        const isFollowUp = !!block.parentId;
        const blockEl = container.createEl("div", {
            cls:  `cdb-query-block ${isFollowUp ? "cdb-followup" : ""}`,
            attr: { "data-block-id": block.id },
        });

        // ─────────────────────────────────────────────────────────────────────
        // Query label + text
        // ─────────────────────────────────────────────────────────────────────
        const queryRow = blockEl.createEl("div", { cls: "cdb-qb-query" });
        queryRow.createEl("span", {
            cls:  `cdb-qb-label ${isFollowUp ? "cdb-qb-label-followup" : ""}`,
            text: isFollowUp ? "FU" : "Q",
        });
        const queryText = queryRow.createEl("span", { cls: "cdb-qb-text" });

        // Render mentions with highlighting
        const parts = block.query.split(/(@\[\[.*?\]\])/g);
        for (const part of parts) {
            if (part.match(/^@\[\[.*?\]\]$/)) {
                queryText.createEl("span", { cls: "cdb-mention", text: part });
            } else {
                queryText.appendText(part);
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Error state
        // ─────────────────────────────────────────────────────────────────────
        if (block.error) {
            const errorEl = blockEl.createEl("div", { cls: "cdb-qb-error" });
            errorEl.createEl("div", { cls: "cdb-error-text", text: block.error });
            return;
        }

        // ─────────────────────────────────────────────────────────────────────
        // Synthesis answer (if synthesize mode was on)
        // ─────────────────────────────────────────────────────────────────────
        if (block.answer) {
            const answerWrap = blockEl.createEl("div", { cls: "cdb-qb-answer" });
            const answerContent = answerWrap.createEl("div", { cls: "cdb-answer-content" });
            answerContent.createEl("div", { cls: "cdb-answer-text", text: block.answer });

            if (block.model || block.sources.length > 0) {
                const meta = answerContent.createEl("div", { cls: "cdb-answer-meta" });
                if (block.model) {
                    meta.createEl("span", { cls: "cdb-model-tag", text: block.model });
                }
                if (block.sources.length > 0) {
                    meta.createEl("span", { text: `${block.sources.length} sources` });
                }
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Source cards
        // ─────────────────────────────────────────────────────────────────────
        if (block.sources.length > 0) {
            const sourcesWrap = blockEl.createEl("div", { cls: "cdb-qb-sources" });

            const sourcesLabel = sourcesWrap.createEl("div", { cls: "cdb-sources-label" });
            sourcesLabel.createEl("span", { text: block.answer ? "Sources" : "Results" });
            sourcesLabel.createEl("span", { cls: "cdb-sources-count", text: String(block.sources.length) });

            for (const src of block.sources) {
                this.renderSourceCard(sourcesWrap, src, block.synthesized);
            }
        } else if (!block.answer && !block.error) {
            // Loading state
            const loading = blockEl.createEl("div", { cls: "cdb-qb-sources" });
            loading.createEl("div", { cls: "cdb-loading", text: block.synthesized ? "Generating answer..." : "Searching..." });
        }

        // ─────────────────────────────────────────────────────────────────────
        // Follow-up button (only on completed blocks with answer or sources)
        // ─────────────────────────────────────────────────────────────────────
        if ((block.answer || block.sources.length > 0) && !block.error) {
            const footer = blockEl.createEl("div", { cls: "cdb-qb-footer" });
            const followUpBtn = footer.createEl("button", { cls: "cdb-followup-btn", text: "Follow up" });
            const followUpIcon = followUpBtn.createEl("span", { cls: "cdb-followup-icon" });
            setIcon(followUpIcon, "corner-down-right");

            followUpBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                this.setFollowUpContext(block);
            });
        }
    }

    private renderSourceCard(
        container:   HTMLElement,
        src:         QueryBlock["sources"][0],
        synthesized: boolean,
    ): void {
        const card = container.createEl("div", { cls: "cdb-source-card" });

        // ─────────────────────────────────────────────────────────────────────
        // Header: filename + score
        // ─────────────────────────────────────────────────────────────────────
        const headerEl = card.createEl("div", { cls: "cdb-source-header" });

        const fileEl = headerEl.createEl("span", { cls: "cdb-source-file" });
        const fileType = (src.metadata?.file_type as string) || "markdown";
        fileEl.createEl("span", {
            cls:  "cdb-source-icon",
            text: fileType === "pdf" ? "\u25a2" : "\u2637",
        });
        fileEl.createEl("span", { text: src.filename });

        const score    = 1 - src.distance;
        const scoreStr = score.toFixed(2);
        const scoreCls = score >= 0.8 ? "high" : score >= 0.6 ? "mid" : "low";
        headerEl.createEl("span", { cls: `cdb-source-score ${scoreCls}`, text: scoreStr });

        // ─────────────────────────────────────────────────────────────────────
        // Section info (heading or page)
        // ─────────────────────────────────────────────────────────────────────
        const heading   = src.metadata?.heading as string | undefined;
        const pageStart = src.metadata?.page_start as number | undefined;
        const pageEnd   = src.metadata?.page_end as number | undefined;

        if (heading) {
            const sectionEl = card.createEl("div", { cls: "cdb-source-section" });
            sectionEl.createEl("span", { cls: "cdb-section-icon", text: "\u00a7" });
            sectionEl.createEl("span", { text: heading });
        } else if (fileType === "pdf" && pageStart !== undefined) {
            const pageInfo  = pageStart === pageEnd ? `Page ${pageStart}` : `Pages ${pageStart}\u2013${pageEnd}`;
            const sectionEl = card.createEl("div", { cls: "cdb-source-section" });
            sectionEl.createEl("span", { cls: "cdb-section-icon", text: "p." });
            sectionEl.createEl("span", { text: pageInfo });
        }

        // ─────────────────────────────────────────────────────────────────────
        // Excerpt (for non-synthesized results that have document text)
        // ─────────────────────────────────────────────────────────────────────
        if (src.document && !synthesized) {
            const excerpt = src.document.substring(0, 150) + (src.document.length > 150 ? "..." : "");
            card.createEl("div", { cls: "cdb-source-excerpt", text: excerpt });
        }

        // ─────────────────────────────────────────────────────────────────────
        // Tags
        // ─────────────────────────────────────────────────────────────────────
        const folderTag = src.metadata?.folder_tag as string | undefined;
        if (folderTag) {
            const tagsEl = card.createEl("div", { cls: "cdb-source-tags" });
            // Parse pipe-delimited tags: "|tag1|tag2|"
            const tags = folderTag.split("|").filter((t) => t.trim());
            for (const tag of tags) {
                tagsEl.createEl("span", { cls: "cdb-source-tag", text: tag.trim() });
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Click to navigate
        // ─────────────────────────────────────────────────────────────────────
        card.addEventListener("click", async () => {
            await this.navigateToResult(src.source, fileType, heading, pageStart);
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Navigation
    // ─────────────────────────────────────────────────────────────────────────

    private async navigateToResult(
        source:     string,
        fileType:   string,
        heading?:   string,
        pageStart?: number
    ): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(source);

        if (!(file instanceof TFile)) {
            new Notice(`File not found: ${source}`);
            return;
        }

        if (fileType === "pdf" && pageStart !== undefined) {
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file, { eState: { page: pageStart } });
        } else if (heading) {
            await this.app.workspace.openLinkText(`${source}#${heading}`, "", false);
        } else {
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file);
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // Sync Footer
    // ═══════════════════════════════════════════════════════════════════════════

    private renderSyncFooter(): void {
        if (!this.syncFooterEl) return;
        this.syncFooterEl.empty();

        const syncEnabled = this.plugin.settings.syncEnabled;
        const isSyncing   = this.plugin.syncManager.isCurrentlySyncing();
        const dirtyCount  = this.plugin.syncManager.getDirtyCount();

        // Status dot
        const dotCls = isSyncing ? "busy" : syncEnabled ? "ok" : "off";
        this.syncFooterEl.createEl("span", { cls: `cdb-sync-dot ${dotCls}` });

        // Status text
        let statusText = isSyncing ? "Syncing..." : syncEnabled ? "Synced" : "Sync off";
        if (this.cachedStats && !isSyncing) {
            statusText += ` \u00b7 ${this.cachedStats.chunkCount.toLocaleString()} chunks`;
        }
        this.syncFooterEl.createEl("span", { cls: "cdb-sync-text", text: statusText });

        // Dirty badge
        if (dirtyCount > 0 && !isSyncing) {
            this.syncFooterEl.createEl("span", { cls: "cdb-sync-badge", text: String(dirtyCount) });
        }

        // Quick sync button
        const syncBtn = this.syncFooterEl.createEl("button", { cls: "cdb-sync-action-btn", text: "Sync" });
        syncBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            try {
                if (dirtyCount > 0) {
                    await this.plugin.runManualSync();
                } else {
                    await this.plugin.runFullSync();
                }
            } catch (err) {
                new Notice(`Sync failed: ${err.message}`);
            }
        });

        // Refresh stats in background
        const now          = Date.now();
        const cacheExpired = (now - this.statsLastFetched) > ChromaDBView.STATS_CACHE_MS;
        if (!isSyncing && cacheExpired) {
            this.fetchStats();
        }
    }

    private toggleSyncDetail(): void {
        if (!this.syncDetailEl) return;
        const isExpanded = this.syncDetailEl.hasClass("expanded");

        if (isExpanded) {
            this.syncDetailEl.removeClass("expanded");
        } else {
            this.renderSyncDetail();
            this.syncDetailEl.addClass("expanded");
        }
    }

    private renderSyncDetail(): void {
        if (!this.syncDetailEl) return;
        this.syncDetailEl.empty();

        // ─────────────────────────────────────────────────────────────────────
        // Stats rows
        // ─────────────────────────────────────────────────────────────────────
        const collectionName = this.plugin.getCollectionName();
        const backendUrl     = this.plugin.settings.chromaDbUrl.replace(/^https?:\/\//, "");
        const filesToSync    = this.plugin.syncManager.getFilesToSync().length;

        this.createSyncStatRow(this.syncDetailEl, "Collection",    collectionName);
        this.createSyncStatRow(this.syncDetailEl, "Backend",       backendUrl);
        this.createSyncStatRow(this.syncDetailEl, "Tracked files", String(filesToSync));

        if (this.cachedStats) {
            this.createSyncStatRow(this.syncDetailEl, "Indexed chunks", String(this.cachedStats.chunkCount));
            this.createSyncStatRow(this.syncDetailEl, "Tags", String(this.cachedStats.folderTagCount));
        }

        // ─────────────────────────────────────────────────────────────────────
        // Sync actions
        // ─────────────────────────────────────────────────────────────────────
        const actionsRow = this.syncDetailEl.createEl("div", { cls: "cdb-sync-actions" });

        const syncModifiedBtn = actionsRow.createEl("button", { cls: "cdb-sync-detail-btn", text: "Sync Modified" });
        syncModifiedBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            try { await this.plugin.runManualSync(); } catch (err) { new Notice(`Sync failed: ${err.message}`); }
        });

        const syncAllBtn = actionsRow.createEl("button", { cls: "cdb-sync-detail-btn", text: "Sync All" });
        syncAllBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            try { await this.plugin.runFullSync(); } catch (err) { new Notice(`Sync failed: ${err.message}`); }
        });

        const stopBtn = actionsRow.createEl("button", { cls: "cdb-sync-detail-btn cdb-btn-warning", text: "Stop" });
        const isSyncing = this.plugin.syncManager.isCurrentlySyncing();
        stopBtn.disabled = !isSyncing;
        stopBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.plugin.syncManager.requestCancel();
            new Notice("Stopping sync...");
        });

        // ─────────────────────────────────────────────────────────────────────
        // Activity log
        // ─────────────────────────────────────────────────────────────────────
        if (activityLog.length > 0) {
            this.syncDetailEl.createEl("div", { cls: "cdb-activity-header", text: "Recent Activity" });
            for (const entry of [...activityLog].reverse().slice(0, 8)) {
                const row  = this.syncDetailEl.createEl("div", { cls: "cdb-activity-item" });
                const time = new Date(entry.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                row.createEl("span", { cls: "cdb-activity-time", text: time });

                const msgCls = entry.type === "error" ? "error" : entry.type === "sync" ? "success" : "";
                row.createEl("span", { cls: `cdb-activity-msg ${msgCls}`, text: entry.message });
            }
        }
    }

    private createSyncStatRow(container: HTMLElement, label: string, value: string): void {
        const row = container.createEl("div", { cls: "cdb-sync-stat-row" });
        row.createEl("span", { cls: "cdb-stat-label", text: label });
        row.createEl("span", { cls: "cdb-stat-value", text: value });
    }

    private async fetchStats(): Promise<void> {
        this.statsLastFetched = Date.now();
        try {
            const [chunkCount, tags] = await Promise.all([
                this.plugin.chromaClient.getCollectionCount(),
                this.plugin.chromaClient.getFolderTags(),
            ]);
            this.cachedStats = { chunkCount, folderTagCount: tags.length };
            // Re-render footer with fresh data
            this.renderSyncFooter();
        } catch {
            // Ignore
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // History Drawer
    // ═══════════════════════════════════════════════════════════════════════════

    private toggleHistoryDrawer(): void {
        if (!this.historyDrawerEl) return;
        const isVisible = this.historyDrawerEl.hasClass("visible");

        if (isVisible) {
            this.historyDrawerEl.removeClass("visible");
        } else {
            this.renderHistoryDrawer();
            this.historyDrawerEl.addClass("visible");
        }
    }

    private renderHistoryDrawer(): void {
        if (!this.historyDrawerEl) return;
        this.historyDrawerEl.empty();

        // Header
        const header = this.historyDrawerEl.createEl("div", { cls: "cdb-history-header" });
        header.createEl("span", { cls: "cdb-history-title", text: "Query History" });
        const closeBtn = header.createEl("button", { cls: "cdb-action-btn" });
        setIcon(closeBtn, "x");
        closeBtn.addEventListener("click", () => this.toggleHistoryDrawer());

        // List
        const list = this.historyDrawerEl.createEl("div", { cls: "cdb-history-list" });

        if (this.queryBlocks.length === 0) {
            list.createEl("div", { cls: "cdb-empty-text", text: "No queries yet" });
            return;
        }

        for (const block of this.queryBlocks) {
            const item = list.createEl("div", { cls: "cdb-history-item" });
            item.createEl("div", { cls: "cdb-history-query", text: block.query });

            const meta    = item.createEl("div", { cls: "cdb-history-meta" });
            const timeStr = new Date(block.timestamp).toLocaleString([], {
                month:  "short",
                day:    "numeric",
                hour:   "2-digit",
                minute: "2-digit",
            });
            meta.appendText(`${timeStr} \u00b7 ${block.sources.length} sources`);

            // Click to scroll to this block in results
            item.addEventListener("click", () => {
                this.toggleHistoryDrawer();
                // Scroll to the block
                const blockEl = this.resultsEl?.querySelector(`[data-block-id="${block.id}"]`);
                if (blockEl) {
                    blockEl.scrollIntoView({ behavior: "smooth" });
                }
            });
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // Autocomplete System
    // ═══════════════════════════════════════════════════════════════════════════

    private setupAutocomplete(inputEl: HTMLTextAreaElement): void {
        inputEl.addEventListener("input", () => this.onInputChange(inputEl));
        inputEl.addEventListener("keydown", (e) => this.onInputKeydown(e, inputEl));
        inputEl.addEventListener("blur", () => {
            setTimeout(() => this.hideSuggestions(), 150);
        });
    }

    private onInputChange(inputEl: HTMLTextAreaElement): void {
        const value     = inputEl.value;
        const cursorPos = inputEl.selectionStart || 0;
        const beforeCursor = value.slice(0, cursorPos);

        const atMatch    = beforeCursor.match(/(^|[\s])@([^\s]*)$/);
        const slashMatch = beforeCursor.match(/^\/([^\s]*)$/);

        if (atMatch) {
            this.triggerType  = "@";
            this.triggerStart = beforeCursor.lastIndexOf("@");
            this.showNoteFolderSuggestions(atMatch[2].toLowerCase());
        } else if (slashMatch) {
            this.triggerType  = "/";
            this.triggerStart = 0;
            this.showCommandSuggestions(slashMatch[1].toLowerCase());
        } else {
            this.hideSuggestions();
        }
    }

    private onInputKeydown(e: KeyboardEvent, inputEl: HTMLTextAreaElement): void {
        if (!this.suggestionEl || this.suggestionEl.hasClass("hidden")) return;

        switch (e.key) {
            case "ArrowDown":
                e.preventDefault();
                this.selectedIndex = Math.min(this.selectedIndex + 1, this.suggestions.length - 1);
                this.renderSuggestions();
                break;
            case "ArrowUp":
                e.preventDefault();
                this.selectedIndex = Math.max(this.selectedIndex - 1, 0);
                this.renderSuggestions();
                break;
            case "Tab":
            case "Enter":
                if (this.suggestions.length > 0) {
                    e.preventDefault();
                    this.selectSuggestion(inputEl, this.suggestions[this.selectedIndex]);
                }
                break;
            case "Escape":
                e.preventDefault();
                this.hideSuggestions();
                break;
        }
    }

    private showNoteFolderSuggestions(searchTerm: string): void {
        const suggestions: SuggestionItem[] = [];
        const searchLower = searchTerm.toLowerCase();

        const files = this.app.vault.getFiles();
        for (const file of files) {
            if (file.extension === "md" || file.extension === "pdf") {
                if (file.basename.toLowerCase().includes(searchLower) || searchTerm === "") {
                    suggestions.push({
                        type:        "note",
                        label:       file.basename,
                        value:       file.path,
                        description: file.parent?.path || "",
                        icon:        file.extension === "pdf" ? "file-text" : "file",
                    });
                }
            }
            if (suggestions.length >= 10) break;
        }

        const folders = this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder);
        for (const folder of folders) {
            if (folder.path === "/") continue;
            if (folder.name.toLowerCase().includes(searchLower) || searchTerm === "") {
                suggestions.push({
                    type:        "folder",
                    label:       folder.name,
                    value:       folder.path,
                    description: "Folder",
                    icon:        "folder",
                });
            }
            if (suggestions.length >= 15) break;
        }

        this.suggestions    = suggestions.slice(0, 10);
        this.selectedIndex  = 0;
        this.renderSuggestions();
    }

    private showCommandSuggestions(searchTerm: string): void {
        const searchLower = searchTerm.toLowerCase();
        this.suggestions = this.slashCommands
            .filter((cmd) => cmd.name.includes(searchLower) || searchTerm === "")
            .map((cmd) => ({
                type:        "command" as const,
                label:       `/${cmd.name}`,
                value:       cmd.name,
                description: cmd.description,
                icon:        cmd.icon,
            }));
        this.selectedIndex = 0;
        this.renderSuggestions();
    }

    private renderSuggestions(): void {
        if (!this.suggestionEl) return;
        this.suggestionEl.empty();
        this.hidePreview();

        if (this.suggestions.length === 0) {
            this.hideSuggestions();
            return;
        }

        this.suggestionEl.removeClass("hidden");

        for (let i = 0; i < this.suggestions.length; i++) {
            const suggestion = this.suggestions[i];
            const item = this.suggestionEl.createEl("div", {
                cls: `cdb-suggestion-item ${i === this.selectedIndex ? "selected" : ""}`,
            });

            const iconEl = item.createEl("span", { cls: "cdb-suggestion-icon" });
            if (suggestion.icon) setIcon(iconEl, suggestion.icon);

            const textEl = item.createEl("span", { cls: "cdb-suggestion-text" });
            textEl.createEl("span", { cls: "cdb-suggestion-label", text: suggestion.label });
            if (suggestion.description) {
                textEl.createEl("span", { cls: "cdb-suggestion-desc", text: suggestion.description });
            }

            item.addEventListener("mousedown", (e) => {
                e.preventDefault();
                if (this.inputEl) this.selectSuggestion(this.inputEl, suggestion);
            });

            item.addEventListener("mouseenter", () => {
                this.selectedIndex = i;
                this.suggestionEl?.querySelectorAll(".cdb-suggestion-item").forEach((el, idx) => {
                    el.toggleClass("selected", idx === i);
                });
                if (suggestion.type === "note") {
                    this.schedulePreview(suggestion.value, item);
                } else {
                    this.hidePreview();
                }
            });

            item.addEventListener("mouseleave", () => this.cancelPreview());
        }
    }

    private selectSuggestion(inputEl: HTMLTextAreaElement, suggestion: SuggestionItem): void {
        const value = inputEl.value;

        if (suggestion.type === "command") {
            inputEl.value = `/${suggestion.value} `;
        } else {
            const before = value.slice(0, this.triggerStart);
            const after  = value.slice(inputEl.selectionStart || value.length);

            if (suggestion.type === "note") {
                inputEl.value = `${before}@[[${suggestion.label}]]${after}`;
                if (!this.mentionedNotes.includes(suggestion.value)) {
                    this.mentionedNotes.push(suggestion.value);
                }
            } else if (suggestion.type === "folder") {
                inputEl.value = `${before}@{${suggestion.label}}${after}`;
            }
        }

        this.hideSuggestions();
        inputEl.focus();

        const newPos = inputEl.value.length - (suggestion.type === "command" ? 0 : value.slice(inputEl.selectionStart || value.length).length);
        inputEl.setSelectionRange(newPos, newPos);
    }

    private hideSuggestions(): void {
        if (this.suggestionEl) {
            this.suggestionEl.addClass("hidden");
            this.suggestionEl.empty();
        }
        this.suggestions  = [];
        this.triggerType   = null;
        this.triggerStart  = -1;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Note Preview
    // ─────────────────────────────────────────────────────────────────────────

    private schedulePreview(filePath: string, anchorEl: HTMLElement): void {
        this.cancelPreview();
        this.previewTimeout = window.setTimeout(() => {
            this.showNotePreview(filePath, anchorEl);
        }, 300);
    }

    private cancelPreview(): void {
        if (this.previewTimeout !== null) {
            window.clearTimeout(this.previewTimeout);
            this.previewTimeout = null;
        }
    }

    private async showNotePreview(filePath: string, anchorEl: HTMLElement): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!(file instanceof TFile)) return;

        try {
            const content = await this.app.vault.cachedRead(file);
            const preview = content.slice(0, 500);

            if (!this.previewEl) {
                this.previewEl = document.body.createEl("div", { cls: "cdb-note-preview" });
            }

            this.previewEl.empty();
            this.previewEl.createEl("div", { cls: "cdb-preview-title", text: file.basename });
            this.previewEl.createEl("div", {
                cls:  "cdb-preview-content",
                text: preview + (content.length > 500 ? "..." : ""),
            });

            const rect = anchorEl.getBoundingClientRect();
            this.previewEl.style.top     = `${rect.top}px`;
            this.previewEl.style.left    = `${rect.left - 320}px`;
            this.previewEl.style.display = "block";
        } catch {
            // Silently fail
        }
    }

    private hidePreview(): void {
        this.cancelPreview();
        if (this.previewEl) {
            this.previewEl.style.display = "none";
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // Styles
    // ═══════════════════════════════════════════════════════════════════════════

    private addStyles(container: HTMLElement): void {
        const style = document.createElement("style");
        style.textContent = `
            /* ═══════════════════════════════════════════════════════════════════
               ChromaDB Vault Query Panel
               ═══════════════════════════════════════════════════════════════════ */

            /* ── Panel Shell ───────────────────────────────────────────────── */

            .cdb-panel {
                display: flex;
                flex-direction: column;
                height: 100%;
                padding: 0;
                position: relative;
            }

            /* ── Header ────────────────────────────────────────────────────── */

            .cdb-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 14px;
                border-bottom: 1px solid var(--background-modifier-border);
                background: var(--background-secondary);
                flex-shrink: 0;
            }

            .cdb-title {
                display: flex;
                align-items: center;
                gap: 8px;
                font-size: 13px;
                font-weight: 600;
                letter-spacing: 0.01em;
            }

            .cdb-title-icon {
                display: flex;
                width: 16px;
                height: 16px;
                color: var(--text-muted);
            }

            .cdb-title-icon svg {
                width: 16px;
                height: 16px;
            }

            .cdb-header-actions {
                display: flex;
                gap: 4px;
            }

            .cdb-action-btn {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 28px;
                height: 28px;
                border: none;
                border-radius: 4px;
                background: transparent;
                color: var(--text-muted);
                cursor: pointer;
                transition: background 0.12s ease, color 0.12s ease;
            }

            .cdb-action-btn:hover {
                background: var(--background-modifier-hover);
                color: var(--text-normal);
            }

            .cdb-action-btn .svg-icon,
            .cdb-action-btn svg {
                width: 18px !important;
                height: 18px !important;
                stroke-width: 1.5;
            }

            /* ── Query Input Area ──────────────────────────────────────────── */

            .cdb-query-area {
                padding: 12px 14px;
                border-bottom: 1px solid var(--background-modifier-border);
                flex-shrink: 0;
            }

            .cdb-input-wrapper {
                position: relative;
                display: flex;
                align-items: flex-start;
                background: var(--background-secondary);
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                transition: border-color 0.12s ease, box-shadow 0.12s ease;
                overflow: visible;
            }

            .cdb-input-wrapper:focus-within {
                border-color: var(--interactive-accent);
                box-shadow: 0 0 0 2px rgba(124, 92, 191, 0.12);
            }

            .cdb-input {
                flex: 1;
                padding: 9px 12px;
                border: none;
                background: transparent;
                color: var(--text-normal);
                font-size: 13px;
                font-family: inherit;
                outline: none;
                resize: none;
                min-height: 36px;
                max-height: 80px;
                line-height: 1.4;
            }

            .cdb-input::placeholder { color: var(--text-faint); }

            .cdb-submit-btn {
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 0 12px;
                align-self: stretch;
                border: none;
                background: transparent;
                color: var(--text-muted);
                cursor: pointer;
                transition: color 0.12s ease, background 0.12s ease;
            }

            .cdb-submit-btn:hover {
                color: var(--interactive-accent);
                background: rgba(124, 92, 191, 0.08);
            }

            .cdb-submit-btn svg {
                width: 14px;
                height: 14px;
            }

            /* ── Options Row ───────────────────────────────────────────────── */

            .cdb-options {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-top: 8px;
            }

            .cdb-filters {
                display: flex;
                flex-wrap: wrap;
                gap: 4px;
            }

            .cdb-filter-pill {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 3px 8px;
                font-size: 11px;
                color: var(--text-muted);
                background: var(--background-secondary);
                border: 1px solid var(--background-modifier-border);
                border-radius: 100px;
                cursor: pointer;
                transition: all 0.12s ease;
                white-space: nowrap;
            }

            .cdb-filter-pill:hover {
                border-color: var(--text-faint);
                color: var(--text-normal);
            }

            .cdb-filter-pill.active {
                background: rgba(124, 92, 191, 0.12);
                border-color: var(--interactive-accent);
                color: var(--interactive-accent);
            }

            .cdb-pill-x {
                font-size: 12px;
                margin-left: 2px;
                opacity: 0.6;
                cursor: pointer;
            }

            .cdb-pill-x:hover { opacity: 1; color: var(--text-error); }

            .cdb-filter-option:hover {
                background: rgba(124, 92, 191, 0.08);
                border-color: var(--interactive-accent);
                color: var(--interactive-accent);
            }

            .cdb-filter-inline {
                width: 60px;
                padding: 0 4px;
                border: none;
                background: transparent;
                color: var(--text-normal);
                font-size: 11px;
                outline: none;
            }

            .cdb-mode-switch {
                display: flex;
                align-items: center;
                gap: 5px;
                margin-left: auto;
                font-size: 11px;
                color: var(--text-muted);
                cursor: pointer;
                user-select: none;
                transition: color 0.12s ease;
            }

            .cdb-mode-switch:hover { color: var(--text-normal); }
            .cdb-mode-switch.active { color: var(--interactive-accent); }

            .cdb-mode-dot {
                width: 7px;
                height: 7px;
                border-radius: 50%;
                border: 1.5px solid var(--text-faint);
                transition: all 0.12s ease;
            }

            .cdb-mode-switch.active .cdb-mode-dot {
                background: var(--interactive-accent);
                border-color: var(--interactive-accent);
                box-shadow: 0 0 6px rgba(124, 92, 191, 0.4);
            }

            /* ── Results Area ──────────────────────────────────────────────── */

            .cdb-results {
                flex: 1;
                overflow-y: auto;
            }

            .cdb-results::-webkit-scrollbar { width: 6px; }
            .cdb-results::-webkit-scrollbar-thumb {
                background: var(--background-modifier-border);
                border-radius: 3px;
            }

            /* ── Empty State ───────────────────────────────────────────────── */

            .cdb-empty {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                padding: 60px 30px;
                text-align: center;
                gap: 12px;
            }

            .cdb-empty-icon {
                color: var(--text-faint);
                opacity: 0.3;
            }

            .cdb-empty-icon svg {
                width: 32px;
                height: 32px;
            }

            .cdb-empty-text {
                font-size: 12px;
                color: var(--text-faint);
                line-height: 1.5;
                white-space: pre-line;
            }

            .cdb-empty-hint {
                font-size: 11px;
                color: var(--text-faint);
                font-family: var(--font-monospace);
                background: var(--background-secondary);
                padding: 4px 10px;
                border-radius: 4px;
            }

            /* ── Query Block ───────────────────────────────────────────────── */

            .cdb-query-block {
                border-bottom: 1px solid var(--background-modifier-border);
            }

            .cdb-query-block:last-child { border-bottom: none; }

            .cdb-qb-query {
                display: flex;
                align-items: flex-start;
                gap: 8px;
                padding: 10px 14px 6px;
                font-size: 12px;
            }

            .cdb-qb-label {
                font-size: 9px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.08em;
                color: var(--interactive-accent);
                padding: 2px 6px;
                background: rgba(124, 92, 191, 0.12);
                border-radius: 3px;
                flex-shrink: 0;
                margin-top: 1px;
            }

            .cdb-qb-text {
                color: var(--text-normal);
                font-weight: 500;
                line-height: 1.4;
                word-break: break-word;
            }

            .cdb-mention {
                color: var(--interactive-accent);
                font-family: var(--font-monospace);
                font-size: 11px;
            }

            /* ── Error ─────────────────────────────────────────────────────── */

            .cdb-qb-error {
                padding: 6px 14px 12px;
            }

            .cdb-error-text {
                padding: 10px 12px;
                background: var(--background-secondary);
                border-radius: 6px;
                border-left: 3px solid var(--text-error);
                font-size: 12px;
                color: var(--text-error);
                white-space: pre-line;
                line-height: 1.45;
            }

            /* ── Synthesis Answer ──────────────────────────────────────────── */

            .cdb-qb-answer { padding: 0 14px; margin: 6px 0 2px; }

            .cdb-answer-content {
                padding: 10px 12px;
                background: var(--background-secondary);
                border-radius: 6px;
                border-left: 3px solid var(--interactive-accent);
            }

            .cdb-answer-text {
                font-size: 12.5px;
                line-height: 1.55;
                white-space: pre-wrap;
            }

            .cdb-answer-meta {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-top: 6px;
                font-size: 10px;
                color: var(--text-faint);
            }

            .cdb-model-tag {
                font-family: var(--font-monospace);
                font-size: 10px;
                padding: 1px 5px;
                background: var(--background-modifier-border);
                border-radius: 3px;
            }

            /* ── Source Cards ──────────────────────────────────────────────── */

            .cdb-qb-sources { padding: 4px 14px 12px; }

            .cdb-sources-label {
                font-size: 9px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.08em;
                color: var(--text-faint);
                margin-bottom: 6px;
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .cdb-sources-count {
                font-family: var(--font-monospace);
                font-size: 10px;
                padding: 0 5px;
                background: var(--background-modifier-border);
                border-radius: 3px;
                color: var(--text-muted);
            }

            .cdb-source-card {
                display: flex;
                flex-direction: column;
                padding: 8px 10px;
                margin-bottom: 4px;
                background: var(--background-secondary);
                border: 1px solid transparent;
                border-radius: 6px;
                cursor: pointer;
                transition: all 0.12s ease;
            }

            .cdb-source-card:hover {
                border-color: var(--background-modifier-border);
                background: var(--background-secondary-alt, var(--background-modifier-hover));
            }

            .cdb-source-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                margin-bottom: 4px;
            }

            .cdb-source-file {
                display: flex;
                align-items: center;
                gap: 5px;
                font-size: 12px;
                font-weight: 500;
                color: var(--text-accent);
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .cdb-source-icon { font-size: 11px; opacity: 0.6; flex-shrink: 0; }

            .cdb-source-score {
                font-family: var(--font-monospace);
                font-size: 10px;
                color: var(--text-faint);
                flex-shrink: 0;
                padding: 1px 5px;
                border-radius: 3px;
                background: var(--background-modifier-border);
            }

            .cdb-source-score.high { color: var(--text-success); }
            .cdb-source-score.mid  { color: var(--text-muted); }
            .cdb-source-score.low  { color: var(--text-faint); }

            .cdb-source-section {
                font-size: 10.5px;
                color: var(--text-muted);
                margin-bottom: 4px;
                display: flex;
                align-items: center;
                gap: 4px;
            }

            .cdb-section-icon { font-size: 9px; opacity: 0.5; }

            .cdb-source-excerpt {
                font-size: 11.5px;
                color: var(--text-muted);
                line-height: 1.45;
                display: -webkit-box;
                -webkit-line-clamp: 3;
                -webkit-box-orient: vertical;
                overflow: hidden;
            }

            .cdb-source-tags {
                display: flex;
                gap: 3px;
                margin-top: 5px;
            }

            .cdb-source-tag {
                font-size: 9px;
                font-weight: 600;
                padding: 1px 5px;
                border-radius: 100px;
                background: rgba(85, 170, 153, 0.1);
                color: #5a9;
                letter-spacing: 0.02em;
            }

            /* ── Loading ───────────────────────────────────────────────────── */

            .cdb-loading {
                color: var(--text-muted);
                font-style: italic;
                font-size: 12px;
                padding: 4px 0;
            }

            /* ── Follow-up ─────────────────────────────────────────────────── */

            .cdb-query-block.cdb-followup {
                border-left: 2px solid var(--interactive-accent);
                margin-left: 8px;
            }

            .cdb-qb-label-followup {
                background: rgba(85, 170, 153, 0.12) !important;
                color: #5a9 !important;
            }

            .cdb-qb-footer {
                display: flex;
                justify-content: flex-end;
                padding: 2px 14px 8px;
            }

            .cdb-followup-btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 3px 8px;
                font-size: 10px;
                font-weight: 500;
                color: var(--text-muted);
                background: transparent;
                border: 1px solid var(--background-modifier-border);
                border-radius: 4px;
                cursor: pointer;
                transition: all 0.12s ease;
            }

            .cdb-followup-btn:hover {
                color: var(--interactive-accent);
                border-color: var(--interactive-accent);
                background: rgba(124, 92, 191, 0.08);
            }

            .cdb-followup-icon {
                display: flex;
            }

            .cdb-followup-icon svg {
                width: 12px;
                height: 12px;
            }

            /* ── Context Indicator ─────────────────────────────────────────── */

            .cdb-context-indicator {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 6px 10px;
                margin-top: 6px;
                font-size: 11px;
                color: var(--interactive-accent);
                background: rgba(124, 92, 191, 0.08);
                border: 1px solid rgba(124, 92, 191, 0.2);
                border-radius: 4px;
            }

            .cdb-context-indicator.hidden { display: none; }

            .cdb-context-icon {
                display: flex;
                flex-shrink: 0;
            }

            .cdb-context-icon svg {
                width: 12px;
                height: 12px;
            }

            .cdb-context-text {
                flex: 1;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .cdb-context-close {
                font-size: 14px;
                cursor: pointer;
                opacity: 0.6;
                flex-shrink: 0;
                line-height: 1;
            }

            .cdb-context-close:hover {
                opacity: 1;
                color: var(--text-error);
            }

            /* ── Sync Footer ───────────────────────────────────────────────── */

            .cdb-sync-footer {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 8px 14px;
                border-top: 1px solid var(--background-modifier-border);
                background: var(--background-secondary);
                flex-shrink: 0;
                font-size: 11px;
                color: var(--text-muted);
                cursor: pointer;
                transition: background 0.12s ease;
            }

            .cdb-sync-footer:hover { background: var(--background-modifier-hover); }

            .cdb-sync-dot {
                width: 7px;
                height: 7px;
                border-radius: 50%;
                flex-shrink: 0;
            }

            .cdb-sync-dot.ok {
                background: var(--text-success);
                box-shadow: 0 0 6px rgba(70, 167, 88, 0.4);
            }

            .cdb-sync-dot.off  { background: var(--text-faint); }

            .cdb-sync-dot.busy {
                background: #e5a100;
                animation: cdb-pulse 1.2s ease-in-out infinite;
            }

            @keyframes cdb-pulse {
                0%, 100% { opacity: 1; }
                50%      { opacity: 0.35; }
            }

            .cdb-sync-text { flex: 1; }

            .cdb-sync-badge {
                font-family: var(--font-monospace);
                font-size: 10px;
                padding: 1px 6px;
                border-radius: 100px;
                background: rgba(229, 161, 0, 0.12);
                color: #e5a100;
            }

            .cdb-sync-action-btn {
                padding: 3px 10px;
                font-size: 10px;
                font-weight: 500;
                border: 1px solid var(--background-modifier-border);
                border-radius: 4px;
                background: transparent;
                color: var(--text-muted);
                cursor: pointer;
                transition: all 0.12s ease;
            }

            .cdb-sync-action-btn:hover {
                background: var(--background-modifier-hover);
                color: var(--text-normal);
            }

            /* ── Sync Detail (expandable) ──────────────────────────────────── */

            .cdb-sync-detail {
                padding: 0 14px;
                border-top: 1px solid var(--background-modifier-border);
                background: var(--background-secondary);
                max-height: 0;
                overflow: hidden;
                transition: max-height 0.25s ease, padding 0.25s ease;
            }

            .cdb-sync-detail.expanded {
                max-height: 400px;
                padding: 10px 14px;
            }

            .cdb-sync-stat-row {
                display: flex;
                justify-content: space-between;
                padding: 3px 0;
                font-size: 11px;
            }

            .cdb-stat-label { color: var(--text-muted); }

            .cdb-stat-value {
                font-family: var(--font-monospace);
                font-size: 11px;
                color: var(--text-normal);
            }

            .cdb-sync-actions {
                display: flex;
                gap: 6px;
                margin-top: 8px;
            }

            .cdb-sync-detail-btn {
                flex: 1;
                padding: 5px 8px;
                font-size: 10px;
                font-weight: 500;
                border: 1px solid var(--background-modifier-border);
                border-radius: 4px;
                background: transparent;
                color: var(--text-muted);
                cursor: pointer;
                transition: all 0.12s ease;
            }

            .cdb-sync-detail-btn:hover:not(:disabled) {
                background: var(--background-modifier-hover);
                color: var(--text-normal);
            }

            .cdb-sync-detail-btn:disabled {
                opacity: 0.4;
                cursor: not-allowed;
            }

            .cdb-btn-warning { color: var(--text-error); border-color: var(--text-error); }

            .cdb-activity-header {
                font-size: 9px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.06em;
                color: var(--text-faint);
                margin: 10px 0 4px;
            }

            .cdb-activity-item {
                display: flex;
                gap: 8px;
                font-size: 10.5px;
                padding: 2px 0;
                color: var(--text-muted);
            }

            .cdb-activity-time {
                font-family: var(--font-monospace);
                font-size: 10px;
                color: var(--text-faint);
                flex-shrink: 0;
            }

            .cdb-activity-msg { flex: 1; }
            .cdb-activity-msg.error   { color: var(--text-error); }
            .cdb-activity-msg.success { color: var(--text-success); }

            /* ── History Drawer ─────────────────────────────────────────────── */

            .cdb-history-drawer {
                position: absolute;
                top: 0; left: 0; right: 0; bottom: 0;
                background: var(--background-primary);
                z-index: 50;
                display: none;
                flex-direction: column;
            }

            .cdb-history-drawer.visible { display: flex; }

            .cdb-history-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 14px;
                border-bottom: 1px solid var(--background-modifier-border);
            }

            .cdb-history-title {
                font-size: 13px;
                font-weight: 600;
            }

            .cdb-history-list {
                flex: 1;
                overflow-y: auto;
                padding: 8px;
            }

            .cdb-history-item {
                padding: 8px 10px;
                margin-bottom: 4px;
                border-radius: 6px;
                cursor: pointer;
                transition: background 0.12s ease;
            }

            .cdb-history-item:hover { background: var(--background-modifier-hover); }

            .cdb-history-query {
                font-size: 12px;
                font-weight: 500;
                margin-bottom: 2px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .cdb-history-meta {
                font-size: 10px;
                color: var(--text-faint);
            }

            /* ── Autocomplete Suggestions ──────────────────────────────────── */

            .cdb-suggestions {
                position: absolute;
                bottom: 100%;
                left: 0;
                right: 0;
                max-height: 200px;
                overflow-y: auto;
                background: var(--background-primary);
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                box-shadow: 0 -4px 12px rgba(0, 0, 0, 0.15);
                margin-bottom: 4px;
                z-index: 100;
            }

            .cdb-suggestions.hidden { display: none; }

            .cdb-suggestion-item {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 8px 12px;
                cursor: pointer;
                transition: background 0.1s ease;
            }

            .cdb-suggestion-item:hover,
            .cdb-suggestion-item.selected {
                background: var(--background-modifier-hover);
            }

            .cdb-suggestion-icon {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 18px;
                height: 18px;
                color: var(--text-muted);
                flex-shrink: 0;
            }

            .cdb-suggestion-icon svg { width: 16px; height: 16px; }

            .cdb-suggestion-text {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
                flex: 1;
            }

            .cdb-suggestion-label {
                font-size: 12px;
                font-weight: 500;
                color: var(--text-normal);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .cdb-suggestion-desc {
                font-size: 10px;
                color: var(--text-muted);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* ── Note Preview Tooltip ──────────────────────────────────────── */

            .cdb-note-preview {
                position: fixed;
                width: 300px;
                max-height: 250px;
                background: var(--background-primary);
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
                padding: 12px;
                z-index: 1000;
                display: none;
                overflow: hidden;
            }

            .cdb-preview-title {
                font-weight: 600;
                font-size: 13px;
                margin-bottom: 8px;
                padding-bottom: 6px;
                border-bottom: 1px solid var(--background-modifier-border);
                color: var(--text-normal);
            }

            .cdb-preview-content {
                font-size: 12px;
                color: var(--text-muted);
                line-height: 1.5;
                max-height: 180px;
                overflow: hidden;
                white-space: pre-wrap;
                word-wrap: break-word;
            }
        `;
        container.appendChild(style);
    }
}
