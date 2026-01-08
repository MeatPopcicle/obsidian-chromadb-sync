// ════════════════════════════════════════════════════════════════════════════
// ChromaDB Assistant View
// Right sidebar panel with Search, Chat, and Sync tabs
// ════════════════════════════════════════════════════════════════════════════

import { ItemView, WorkspaceLeaf, Setting, TFile, Notice } from "obsidian";
import type ChromaDBSyncPlugin from "./main";

export const VIEW_TYPE_CHROMADB = "chromadb-assistant-view";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type TabType = "search" | "chat" | "sync";

interface ChatMessage {
    id:        string;
    role:      "user" | "assistant";
    content:   string;
    timestamp: number;
    sources?:  Array<{ source: string; filename: string; distance: number }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// View Implementation
// ─────────────────────────────────────────────────────────────────────────────

export class ChromaDBView extends ItemView {
    plugin:         ChromaDBSyncPlugin;
    activeTab:      TabType = "search";
    contentEl:      HTMLElement;
    inputEl:        HTMLInputElement | null = null;
    filterInputEl:  HTMLInputElement | null = null;
    resultsEl:      HTMLElement | null = null;
    chatMessages:   ChatMessage[] = [];
    synthesizeMode: boolean = false;
    filterTag:      string = "";

    constructor(leaf: WorkspaceLeaf, plugin: ChromaDBSyncPlugin) {
        super(leaf);
        this.plugin = plugin;
    }

    getViewType(): string {
        return VIEW_TYPE_CHROMADB;
    }

    getDisplayText(): string {
        return "ChromaDB Assistant";
    }

    getIcon(): string {
        return "brain";
    }

    async onOpen(): Promise<void> {
        // ─────────────────────────────────────────────────────────────────────
        // Header Actions
        // ─────────────────────────────────────────────────────────────────────
        this.addAction("settings", "Settings", () => {
            // Open plugin settings
            const setting = (this.app as any).setting;
            if (setting) {
                setting.open();
                setting.openTabById(this.plugin.manifest.id);
            }
        });

        this.addAction("refresh-cw", "Refresh", () => {
            this.renderContent();
        });

        // ─────────────────────────────────────────────────────────────────────
        // Main Container
        // ─────────────────────────────────────────────────────────────────────
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass("chromadb-view-container");

        // ─────────────────────────────────────────────────────────────────────
        // Tab Bar
        // ─────────────────────────────────────────────────────────────────────
        const tabBar = container.createEl("div", { cls: "chromadb-tab-bar" });
        this.renderTabBar(tabBar);

        // ─────────────────────────────────────────────────────────────────────
        // Content Area
        // ─────────────────────────────────────────────────────────────────────
        this.contentEl = container.createEl("div", { cls: "chromadb-content" });

        // ─────────────────────────────────────────────────────────────────────
        // Render active tab
        // ─────────────────────────────────────────────────────────────────────
        this.renderContent();

        // ─────────────────────────────────────────────────────────────────────
        // Styles
        // ─────────────────────────────────────────────────────────────────────
        this.addStyles(container);
    }

    async onClose(): Promise<void> {
        // Cleanup if needed
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Tab Bar
    // ─────────────────────────────────────────────────────────────────────────

    private renderTabBar(tabBar: HTMLElement): void {
        tabBar.empty();

        const tabs: Array<{ id: TabType; label: string; icon: string }> = [
            { id: "search", label: "Search",  icon: "search" },
            { id: "chat",   label: "Chat",    icon: "message-circle" },
            { id: "sync",   label: "Sync",    icon: "refresh-cw" },
        ];

        for (const tab of tabs) {
            const tabBtn = tabBar.createEl("button", {
                cls: `chromadb-tab ${this.activeTab === tab.id ? "active" : ""}`,
                text: tab.label,
            });

            tabBtn.addEventListener("click", () => {
                this.activeTab = tab.id;
                this.renderTabBar(tabBar);
                this.renderContent();
            });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Content Rendering
    // ─────────────────────────────────────────────────────────────────────────

    private renderContent(): void {
        this.contentEl.empty();

        switch (this.activeTab) {
            case "search":
                this.renderSearchTab();
                break;
            case "chat":
                this.renderChatTab();
                break;
            case "sync":
                this.renderSyncTab();
                break;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Search Tab
    // ─────────────────────────────────────────────────────────────────────────

    private renderSearchTab(): void {
        const wrapper = this.contentEl.createEl("div", { cls: "chromadb-search-wrapper" });

        // Results area (scrollable)
        this.resultsEl = wrapper.createEl("div", { cls: "chromadb-results" });
        this.resultsEl.createEl("div", {
            cls:  "chromadb-placeholder",
            text: "Enter a query to search your vault semantically.",
        });

        // Input area
        const inputArea = wrapper.createEl("div", { cls: "chromadb-input-area" });

        // Filter row
        const filterRow = inputArea.createEl("div", { cls: "chromadb-filter-row" });
        filterRow.createEl("span", { cls: "chromadb-filter-label", text: "Filter:" });
        this.filterInputEl = filterRow.createEl("input", {
            type:        "text",
            placeholder: "Folder tag (e.g., BCM11)",
            cls:         "chromadb-filter-input",
            value:       this.filterTag,
        });
        this.filterInputEl.addEventListener("input", () => {
            this.filterTag = this.filterInputEl?.value.trim() || "";
        });

        // Synthesis toggle
        const toggleContainer = inputArea.createEl("div", { cls: "chromadb-toggle-row" });
        const toggleLabel = toggleContainer.createEl("label", { cls: "chromadb-toggle-label" });
        const toggle = toggleLabel.createEl("input", { type: "checkbox" });
        toggle.checked = this.synthesizeMode;
        toggle.addEventListener("change", () => {
            this.synthesizeMode = toggle.checked;
        });
        toggleLabel.appendText(" AI Synthesis");

        // Search input row
        const inputRow = inputArea.createEl("div", { cls: "chromadb-input-row" });
        this.inputEl = inputRow.createEl("input", {
            type:        "text",
            placeholder: "Search your vault...",
            cls:         "chromadb-input",
        });

        const sendBtn = inputRow.createEl("button", {
            cls:  "chromadb-send-btn",
            text: "Search",
        });

        this.inputEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                this.performSearch();
            }
        });

        sendBtn.addEventListener("click", () => {
            this.performSearch();
        });

        this.inputEl.focus();
    }

    private async performSearch(): Promise<void> {
        if (!this.inputEl || !this.resultsEl) return;

        const query = this.inputEl.value.trim();
        if (!query) return;

        this.resultsEl.empty();
        this.resultsEl.createEl("div", {
            cls:  "chromadb-loading",
            text: this.synthesizeMode ? "Generating answer..." : "Searching...",
        });

        try {
            const filterTag = this.filterTag || undefined;

            if (this.synthesizeMode) {
                const model = this.plugin.settings.ollamaModel || undefined;
                const result = await this.plugin.chromaClient.synthesize(query, 5, model, filterTag);
                this.renderSynthesizedResult(result);
            } else {
                const results = await this.plugin.chromaClient.query(query, 10, filterTag);
                this.renderSearchResults(results);
            }
        } catch (error) {
            this.resultsEl.empty();
            this.resultsEl.createEl("div", {
                cls:  "chromadb-error",
                text: `Error: ${error.message}`,
            });
        }
    }

    private renderSearchResults(results: any[]): void {
        if (!this.resultsEl) return;
        this.resultsEl.empty();

        if (results.length === 0) {
            this.resultsEl.createEl("div", {
                cls:  "chromadb-placeholder",
                text: "No results found.",
            });
            return;
        }

        for (const result of results) {
            const item = this.resultsEl.createEl("div", { cls: "chromadb-result-item" });

            const source   = (result.metadata?.source as string) || "Unknown";
            const fileType = (result.metadata?.file_type as string) || "markdown";
            const heading  = (result.metadata?.heading as string) || "";
            const pageStart = result.metadata?.page_start as number | undefined;
            const pageEnd   = result.metadata?.page_end as number | undefined;

            // ─────────────────────────────────────────────────────────────
            // Header row with filename and score
            // ─────────────────────────────────────────────────────────────
            const header = item.createEl("div", { cls: "chromadb-result-header" });
            header.createEl("span", { cls: "chromadb-result-source", text: source.split("/").pop() });
            header.createEl("span", {
                cls:  "chromadb-result-score",
                text: `${(1 - result.distance).toFixed(3)}`,
            });

            // ─────────────────────────────────────────────────────────────
            // Section info (heading for markdown, page for PDF)
            // ─────────────────────────────────────────────────────────────
            if (heading) {
                const sectionEl = item.createEl("div", { cls: "chromadb-result-section" });
                sectionEl.createEl("span", { cls: "chromadb-section-icon", text: "§" });
                sectionEl.createEl("span", { text: heading });
            } else if (fileType === "pdf" && pageStart !== undefined) {
                const pageInfo = pageStart === pageEnd
                    ? `Page ${pageStart}`
                    : `Pages ${pageStart}–${pageEnd}`;
                const sectionEl = item.createEl("div", { cls: "chromadb-result-section" });
                sectionEl.createEl("span", { cls: "chromadb-section-icon", text: "📄" });
                sectionEl.createEl("span", { text: pageInfo });
            }

            // ─────────────────────────────────────────────────────────────
            // Content preview
            // ─────────────────────────────────────────────────────────────
            const preview = result.document.substring(0, 150) + (result.document.length > 150 ? "..." : "");
            item.createEl("div", { cls: "chromadb-result-preview", text: preview });

            // ─────────────────────────────────────────────────────────────
            // Click handler with section navigation
            // ─────────────────────────────────────────────────────────────
            item.addEventListener("click", async () => {
                await this.navigateToResult(source, fileType, heading, pageStart);
            });
        }
    }

    private async navigateToResult(
        source:    string,
        fileType:  string,
        heading?:  string,
        pageStart?: number
    ): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(source);

        if (!(file instanceof TFile)) {
            new Notice(`File not found: ${source}`);
            return;
        }

        // ─────────────────────────────────────────────────────────────────
        // Navigate based on file type
        // ─────────────────────────────────────────────────────────────────
        if (fileType === "pdf" && pageStart !== undefined) {
            // PDF: Open with page parameter
            // Obsidian supports opening PDFs to specific pages via subpath
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file, {
                eState: { page: pageStart }
            });
        } else if (heading) {
            // Markdown: Navigate to heading using subpath
            // Use openLinkText which handles heading navigation
            await this.app.workspace.openLinkText(
                `${source}#${heading}`,
                "",
                false
            );
        } else {
            // Fallback: Just open the file
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file);
        }
    }

    private renderSynthesizedResult(result: any): void {
        if (!this.resultsEl) return;
        this.resultsEl.empty();

        // Answer box
        const answerBox = this.resultsEl.createEl("div", { cls: "chromadb-answer-box" });
        answerBox.createEl("div", {
            cls:  "chromadb-answer-header",
            text: `AI Answer (${result.model})`,
        });
        answerBox.createEl("div", {
            cls:  "chromadb-answer-text",
            text: result.answer,
        });

        // Sources
        if (result.sources && result.sources.length > 0) {
            const sourcesEl = this.resultsEl.createEl("div", { cls: "chromadb-sources" });
            sourcesEl.createEl("div", { cls: "chromadb-sources-header", text: "Sources:" });

            for (const src of result.sources) {
                const srcItem = sourcesEl.createEl("div", { cls: "chromadb-source-item" });
                srcItem.createEl("span", { text: src.filename });
                srcItem.createEl("span", {
                    cls:  "chromadb-result-score",
                    text: `${(1 - src.distance).toFixed(3)}`,
                });

                srcItem.addEventListener("click", async () => {
                    const file = this.app.vault.getAbstractFileByPath(src.source);
                    if (file instanceof TFile) {
                        await this.app.workspace.getLeaf(false).openFile(file);
                    }
                });
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Chat Tab
    // ─────────────────────────────────────────────────────────────────────────

    private renderChatTab(): void {
        const wrapper = this.contentEl.createEl("div", { cls: "chromadb-chat-wrapper" });

        // Messages area (scrollable)
        const messagesEl = wrapper.createEl("div", { cls: "chromadb-messages" });

        if (this.chatMessages.length === 0) {
            messagesEl.createEl("div", {
                cls:  "chromadb-placeholder",
                text: "Ask questions about your vault. Context from relevant documents will be included automatically.",
            });
        } else {
            for (const msg of this.chatMessages) {
                this.renderChatMessage(messagesEl, msg);
            }
        }

        // Input area
        const inputArea = wrapper.createEl("div", { cls: "chromadb-input-area" });
        const inputRow = inputArea.createEl("div", { cls: "chromadb-input-row" });

        this.inputEl = inputRow.createEl("input", {
            type:        "text",
            placeholder: "Ask a question...",
            cls:         "chromadb-input",
        });

        const sendBtn = inputRow.createEl("button", {
            cls:  "chromadb-send-btn",
            text: "Send",
        });

        this.inputEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                this.sendChatMessage(messagesEl);
            }
        });

        sendBtn.addEventListener("click", () => {
            this.sendChatMessage(messagesEl);
        });

        this.inputEl.focus();

        // Scroll to bottom
        messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    private renderChatMessage(container: HTMLElement, msg: ChatMessage): void {
        const msgEl = container.createEl("div", {
            cls: `chromadb-message chromadb-message-${msg.role}`,
        });
        msgEl.createEl("div", { cls: "chromadb-message-text", text: msg.content });

        if (msg.sources && msg.sources.length > 0) {
            const srcEl = msgEl.createEl("div", { cls: "chromadb-message-sources" });
            srcEl.createEl("span", { text: "Sources: " });
            srcEl.createEl("span", {
                text: msg.sources.map((s) => s.filename).join(", "),
            });
        }
    }

    private async sendChatMessage(messagesEl: HTMLElement): Promise<void> {
        if (!this.inputEl) return;

        const query = this.inputEl.value.trim();
        if (!query) return;

        // Add user message
        const userMsg: ChatMessage = {
            id:        Date.now().toString(),
            role:      "user",
            content:   query,
            timestamp: Date.now(),
        };
        this.chatMessages.push(userMsg);
        this.renderChatMessage(messagesEl, userMsg);

        // Clear input
        this.inputEl.value = "";

        // Show loading
        const loadingEl = messagesEl.createEl("div", {
            cls:  "chromadb-message chromadb-message-assistant chromadb-loading",
            text: "Thinking...",
        });
        messagesEl.scrollTop = messagesEl.scrollHeight;

        try {
            const model = this.plugin.settings.ollamaModel || undefined;
            const result = await this.plugin.chromaClient.synthesize(query, 5, model);

            // Remove loading
            loadingEl.remove();

            // Add assistant message
            const assistantMsg: ChatMessage = {
                id:        (Date.now() + 1).toString(),
                role:      "assistant",
                content:   result.answer,
                timestamp: Date.now(),
                sources:   result.sources,
            };
            this.chatMessages.push(assistantMsg);
            this.renderChatMessage(messagesEl, assistantMsg);
        } catch (error) {
            loadingEl.remove();

            const errorMsg: ChatMessage = {
                id:        (Date.now() + 1).toString(),
                role:      "assistant",
                content:   `Error: ${error.message}`,
                timestamp: Date.now(),
            };
            this.chatMessages.push(errorMsg);
            this.renderChatMessage(messagesEl, errorMsg);
        }

        messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Sync Tab
    // ─────────────────────────────────────────────────────────────────────────

    private renderSyncTab(): void {
        const wrapper = this.contentEl.createEl("div", { cls: "chromadb-sync-wrapper" });

        // Status section
        const statusSection = wrapper.createEl("div", { cls: "chromadb-sync-status" });

        const syncEnabled = this.plugin.settings.syncEnabled;
        const isSyncing = this.plugin.syncManager.isCurrentlySyncing();
        const dirtyCount = this.plugin.syncManager.getDirtyCount();

        // Status indicator
        const statusRow = statusSection.createEl("div", { cls: "chromadb-status-row" });
        const statusDot = statusRow.createEl("span", {
            cls: `chromadb-status-dot ${isSyncing ? "syncing" : syncEnabled ? "enabled" : "disabled"}`,
        });
        statusRow.createEl("span", {
            text: isSyncing
                ? "Syncing..."
                : syncEnabled
                    ? "Sync enabled"
                    : "Sync disabled",
        });

        // Pending count
        if (dirtyCount > 0) {
            statusSection.createEl("div", {
                cls:  "chromadb-pending-count",
                text: `${dirtyCount} file(s) pending sync`,
            });
        }

        // Actions
        const actionsSection = wrapper.createEl("div", { cls: "chromadb-sync-actions" });

        // Sync Modified button
        const syncModifiedBtn = actionsSection.createEl("button", {
            cls:  "chromadb-action-btn",
            text: "Sync Modified",
        });
        syncModifiedBtn.disabled = !syncEnabled || dirtyCount === 0;
        syncModifiedBtn.addEventListener("click", async () => {
            await this.plugin.runManualSync();
            this.renderContent();
        });

        // Sync All button
        const syncAllBtn = actionsSection.createEl("button", {
            cls:  "chromadb-action-btn",
            text: "Sync All",
        });
        syncAllBtn.disabled = !syncEnabled;
        syncAllBtn.addEventListener("click", async () => {
            await this.plugin.runFullSync();
            this.renderContent();
        });

        // Stop button
        if (isSyncing) {
            const stopBtn = actionsSection.createEl("button", {
                cls:  "chromadb-action-btn chromadb-action-btn-warning",
                text: "Stop Sync",
            });
            stopBtn.addEventListener("click", () => {
                this.plugin.syncManager.requestCancel();
                new Notice("Stopping sync...");
                setTimeout(() => this.renderContent(), 500);
            });
        }

        // Collection info
        const infoSection = wrapper.createEl("div", { cls: "chromadb-sync-info" });
        infoSection.createEl("div", {
            cls:  "chromadb-info-label",
            text: `Collection: ${this.plugin.getCollectionName()}`,
        });

        // Fetch and display chunk count
        this.plugin.chromaClient.getCollectionCount().then((count) => {
            infoSection.createEl("div", {
                cls:  "chromadb-info-label",
                text: `Indexed chunks: ${count}`,
            });
        }).catch(() => {
            // Ignore errors
        });

        // Settings link
        const settingsLink = wrapper.createEl("div", { cls: "chromadb-settings-link" });
        const link = settingsLink.createEl("a", {
            text: "Open Settings",
            href: "#",
        });
        link.addEventListener("click", (e) => {
            e.preventDefault();
            // Open settings tab and scroll to ChromaDB Sync
            (this.app as any).setting.open();
            (this.app as any).setting.openTabById("chromadb-sync");
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Styles
    // ─────────────────────────────────────────────────────────────────────────

    private addStyles(container: HTMLElement): void {
        const style = document.createElement("style");
        style.textContent = `
            .chromadb-view-container {
                display: flex;
                flex-direction: column;
                height: 100%;
                padding: 0;
            }

            .chromadb-tab-bar {
                display: flex;
                gap: 4px;
                padding: 8px;
                border-bottom: 1px solid var(--background-modifier-border);
            }

            .chromadb-tab {
                flex: 1;
                padding: 6px 12px;
                border: none;
                border-radius: 4px;
                background: var(--background-secondary);
                cursor: pointer;
                font-size: 13px;
            }

            .chromadb-tab:hover {
                background: var(--background-modifier-hover);
            }

            .chromadb-tab.active {
                background: var(--interactive-accent);
                color: var(--text-on-accent);
            }

            .chromadb-content {
                flex: 1;
                overflow: hidden;
                display: flex;
                flex-direction: column;
            }

            .chromadb-search-wrapper,
            .chromadb-chat-wrapper,
            .chromadb-sync-wrapper {
                display: flex;
                flex-direction: column;
                height: 100%;
            }

            .chromadb-results,
            .chromadb-messages {
                flex: 1;
                overflow-y: auto;
                padding: 12px;
            }

            .chromadb-input-area {
                padding: 8px 12px;
                border-top: 1px solid var(--background-modifier-border);
            }

            .chromadb-filter-row {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-bottom: 8px;
            }

            .chromadb-filter-label {
                font-size: 12px;
                color: var(--text-muted);
                white-space: nowrap;
            }

            .chromadb-filter-input {
                flex: 1;
                padding: 4px 8px;
                border: 1px solid var(--background-modifier-border);
                border-radius: 4px;
                background: var(--background-primary);
                font-size: 12px;
            }

            .chromadb-toggle-row {
                margin-bottom: 8px;
                font-size: 12px;
                color: var(--text-muted);
            }

            .chromadb-toggle-label {
                cursor: pointer;
            }

            .chromadb-input-row {
                display: flex;
                gap: 8px;
            }

            .chromadb-input {
                flex: 1;
                padding: 8px;
                border: 1px solid var(--background-modifier-border);
                border-radius: 4px;
                background: var(--background-primary);
            }

            .chromadb-send-btn {
                padding: 8px 16px;
                border: none;
                border-radius: 4px;
                background: var(--interactive-accent);
                color: var(--text-on-accent);
                cursor: pointer;
            }

            .chromadb-placeholder {
                color: var(--text-muted);
                font-style: italic;
                text-align: center;
                padding: 24px;
            }

            .chromadb-loading {
                color: var(--text-muted);
                font-style: italic;
            }

            .chromadb-error {
                color: var(--text-error);
                padding: 12px;
            }

            .chromadb-result-item {
                padding: 10px;
                margin-bottom: 8px;
                background: var(--background-secondary);
                border-radius: 6px;
                cursor: pointer;
            }

            .chromadb-result-item:hover {
                background: var(--background-modifier-hover);
            }

            .chromadb-result-header {
                display: flex;
                justify-content: space-between;
                margin-bottom: 4px;
            }

            .chromadb-result-source {
                font-weight: bold;
            }

            .chromadb-result-score {
                color: var(--text-muted);
                font-size: 12px;
            }

            .chromadb-result-section {
                display: flex;
                align-items: center;
                gap: 4px;
                font-size: 12px;
                color: var(--text-accent);
                margin-bottom: 4px;
            }

            .chromadb-section-icon {
                opacity: 0.7;
            }

            .chromadb-result-preview {
                font-size: 13px;
                color: var(--text-muted);
            }

            .chromadb-answer-box {
                background: var(--background-secondary);
                border: 1px solid var(--background-modifier-border);
                border-radius: 6px;
                padding: 12px;
                margin-bottom: 12px;
            }

            .chromadb-answer-header {
                font-weight: bold;
                color: var(--text-accent);
                margin-bottom: 8px;
            }

            .chromadb-answer-text {
                white-space: pre-wrap;
                line-height: 1.5;
            }

            .chromadb-sources {
                margin-top: 12px;
            }

            .chromadb-sources-header {
                font-weight: bold;
                margin-bottom: 6px;
            }

            .chromadb-source-item {
                display: flex;
                justify-content: space-between;
                padding: 6px 8px;
                background: var(--background-secondary);
                border-radius: 4px;
                margin-bottom: 4px;
                cursor: pointer;
            }

            .chromadb-source-item:hover {
                background: var(--background-modifier-hover);
            }

            .chromadb-message {
                padding: 10px 12px;
                border-radius: 8px;
                margin-bottom: 8px;
                max-width: 85%;
            }

            .chromadb-message-user {
                background: var(--interactive-accent);
                color: var(--text-on-accent);
                margin-left: auto;
            }

            .chromadb-message-assistant {
                background: var(--background-secondary);
            }

            .chromadb-message-sources {
                font-size: 11px;
                color: var(--text-muted);
                margin-top: 6px;
            }

            .chromadb-sync-wrapper {
                padding: 16px;
            }

            .chromadb-sync-status {
                margin-bottom: 20px;
            }

            .chromadb-status-row {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-bottom: 8px;
            }

            .chromadb-status-dot {
                width: 10px;
                height: 10px;
                border-radius: 50%;
            }

            .chromadb-status-dot.enabled {
                background: var(--color-green);
            }

            .chromadb-status-dot.disabled {
                background: var(--color-red);
            }

            .chromadb-status-dot.syncing {
                background: var(--color-yellow);
                animation: pulse 1s infinite;
            }

            @keyframes pulse {
                0%, 100% { opacity: 1; }
                50% { opacity: 0.5; }
            }

            .chromadb-pending-count {
                color: var(--text-muted);
                font-size: 13px;
            }

            .chromadb-sync-actions {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                margin-bottom: 20px;
            }

            .chromadb-action-btn {
                padding: 8px 16px;
                border: none;
                border-radius: 4px;
                background: var(--background-secondary);
                cursor: pointer;
            }

            .chromadb-action-btn:hover:not(:disabled) {
                background: var(--background-modifier-hover);
            }

            .chromadb-action-btn:disabled {
                opacity: 0.5;
                cursor: not-allowed;
            }

            .chromadb-action-btn-warning {
                background: var(--background-modifier-error);
                color: var(--text-on-accent);
            }

            .chromadb-sync-info {
                color: var(--text-muted);
                font-size: 12px;
            }

            .chromadb-info-label {
                margin-bottom: 4px;
            }

            .chromadb-settings-link {
                margin-top: 16px;
                padding-top: 12px;
                border-top: 1px solid var(--background-modifier-border);
            }

            .chromadb-settings-link a {
                color: var(--text-accent);
                text-decoration: none;
                font-size: 13px;
            }

            .chromadb-settings-link a:hover {
                text-decoration: underline;
            }
        `;
        container.appendChild(style);
    }
}
