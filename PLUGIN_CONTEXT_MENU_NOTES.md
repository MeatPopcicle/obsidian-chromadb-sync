# Plugin context-menu notes — for the redux Phase 5 agent

**What this is:** A short reference on adding right-click context menus to the Obsidian file explorer and editor, written from v1's experience. Covers the API mechanics (which are simple but have a few non-obvious bits), what v1 actually shipped, and what to think about for the redux plugin.

**What this is not:** A spec, a list of must-have menu items, or a code recipe. The redux agent will decide the final menu inventory. This is context so they don't have to learn the Obsidian API from scratch and don't have to guess what worked or didn't in v1.

---

## API mechanics, in one paragraph

Register a listener via `this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => { ... }))`. The handler is passed a `Menu` object and the file (loosely typed). Discriminate with `file instanceof TFile` or `file instanceof TFolder`. For each entry, call `menu.addItem(item => item.setTitle("...").setIcon("...").onClick(async () => { ... }))`. Use `menu.addSeparator()` to visually group your items from Obsidian's native ones. That's the entire API.

`registerEvent` (not bare `.on()`) is mandatory — it ties the listener to plugin lifecycle so Obsidian removes it on unload. Forgetting this leaves dangling listeners after reload.

---

## The three menu events

| Event | Fires on | Signature |
|---|---|---|
| `file-menu` | Right-click on a single file or folder in the file explorer | `(menu: Menu, file: TAbstractFile, source: string)` |
| `files-menu` | Right-click on a multi-selection in the file explorer | `(menu: Menu, files: TAbstractFile[], source: string)` |
| `editor-menu` | Right-click inside an open editor | `(menu: Menu, editor: Editor, view: MarkdownView)` |

v1 only used `file-menu`. The other two are worth knowing about for redux — `files-menu` would let users bulk-sync or bulk-exclude a selection, and `editor-menu` is the natural home for "search vault for selection" or "find backlinks to this note."

The `source` parameter on `file-menu` / `files-menu` tells you where the click came from (e.g., `"file-explorer-context-menu"` vs `"link-context-menu"` for a right-click on a wikilink in rendered markdown). v1 didn't use it; redux probably won't need to either, but it's there.

---

## v1's menu inventory — for context, not as requirements

### On folders (`file-menu` + `instanceof TFolder`)

| Item | When shown | Notes |
|---|---|---|
| Add to ChromaDB sync | In whitelist mode, not already included, not excluded | Opened a modal to optionally tag the folder. v1-specific — redux uses collection mapping instead. |
| Remove from ChromaDB sync | When folder is in the include list | Followed by a separate purge-confirmation modal. |
| Add tag rule | Always (added late in v1) | Reused the same modal as the settings panel's tag rules list. |
| Exclude from ChromaDB sync | Not currently excluded | Adds the folder path to `excludeFolders`. |
| Remove from exclusions | Currently excluded | Inverse of above. |

### On files (`file-menu` + `instanceof TFile`, gated by `isSupportedFile()`)

| Item | Notes |
|---|---|
| Sync this file now | Calls `syncFile(file)` directly, bypasses dirty tracking. |
| Force re-sync | Same but flags ignore-hash so backend re-embeds. Useful when settings changed. |
| AI actions | Summarize, find related, ask about — these opened modals or routed to the query panel. |

### In the editor (`editor-menu`)

v1 had limited editor-menu wiring — mostly "find related to selection." The pattern is the same as `file-menu`; the discrimination is on `editor.getSelection()` vs. cursor context.

---

## What redux's menu inventory might look like

Driven by the data model (database / collection / tag / exclude) rather than v1's whitelist semantics:

**Folder menu (top-level folders):**
- "Set as collection..." — only on top-level (or near-top, per the depth limit). Opens a modal to name the collection and optionally seed initial tag rules.
- "Unmap collection" — if the folder is currently a collection root. Confirms data loss.
- "Add tag rule" — applies a tag rule to this folder within its collection. Disabled if the folder is unmapped.
- "Exclude from sync" — adds to the collection's exclude list. Only meaningful within a mapped collection.

**Folder menu (non-top-level, within a mapped collection):**
- "Add tag rule"
- "Exclude from sync"
- (no collection actions — those are top-level only)

**Folder menu (unmapped folder):**
- A single "Map to collection..." action, or nothing. Make it obvious *why* nothing else is available — the privacy model means unmapped folders are intentionally inert.

**File menu:**
- "Sync this file now"
- "Force re-sync (ignore hash)"
- "Show in graph" — opens the graph view scoped to this file's incoming/outgoing links (since redux has the graph endpoints).
- "Find related" — runs a query for semantic neighbors.
- Maybe: "Add tag rule from this file's folder" as a convenience.

**Multi-file selection (`files-menu`):**
- "Sync selected files now"
- "Force re-sync selected"
- "Exclude selected from sync"

**Editor menu:**
- "Search vault for selection" — runs a query against the active collection (or all collections in the vault) with the selected text.
- "Find backlinks to this note" — uses `/graph/incoming`.
- "Find notes related to this one" — semantic, not graph.

None of these are required. Pick what you'll actually build, and write the rest off as future additions rather than placeholders.

---

## Patterns worth carrying

### Conditional menu items based on current state

v1 only showed "Remove from sync" when the folder was actually in the include list. This is the right pattern — menus shouldn't show items that would no-op. Read the relevant config state inside the handler and gate `addItem` calls accordingly.

### Confirmation for destructive actions

v1's "Remove from ChromaDB sync" optionally purged the data after a confirmation modal. Same pattern fits redux: any menu item that deletes chunks, drops a collection, or detaches a folder mapping needs a confirmation step. Reuse the same modal/prompt across menu and settings — don't write per-call confirmations.

### Icons that match the action

Use Lucide names consistently. v1 used `folder-plus` / `folder-minus` for include/exclude (semantically reasonable), `file-check` for "sync now," `tag` for tag rules. Pick a vocabulary and stick to it — users learn it quickly.

### Reuse modals across surfaces

v1's "Add tag rule" menu item reused the same `FolderAddModal` the settings panel used. Single modal, single set of validation logic, two entry points. Avoid the trap of writing parallel modals for menu vs. settings.

### Separator before your group

`menu.addSeparator()` once at the top of your block keeps your items visually grouped against Obsidian's native ones. If multiple plugins add items, they stack — the separator helps users see which group is yours.

---

## Patterns NOT to carry

| v1 pattern | Don't carry it |
|---|---|
| "Whitelist mode" menu items | The concept doesn't exist in redux. Collection mapping replaces the whitelist. |
| Include/exclude pairs on every folder | Most folders won't be eligible for either in redux (unmapped folders are inert). Show menu items only when they apply. |
| AI "summarize this file" as a menu action | Probably better as a query-panel feature, not a hidden right-click. v1's placement was unobvious; users didn't find it. |
| Adding 5+ items to the menu | v1's folder menu got crowded. Redux should aim for 2–3 items per folder context, with overflow into a submenu or modal if needed. |

---

## Open UX questions

1. **Discoverability of "Set as collection."** First-time users won't know to right-click a folder. Does this need a fallback in the onboarding modal (or even the settings UI as the canonical place to map collections, with the menu as a shortcut)?
2. **Depth limit enforcement at the menu layer.** Should "Set as collection..." appear on non-top-level folders at all? Show-and-warn, or hide entirely?
3. **What about files in unmapped folders?** Right now they're inert. Should the file menu show *something* (e.g., "Map containing folder...") or stay quiet for consistency?
4. **Multi-select scope.** If the user selects 50 files and chooses "Sync now," and they span multiple collections, do you sync each to its correct collection silently, or warn? v1 didn't have to think about this.
5. **Editor-menu performance.** `editor-menu` fires on every right-click in an editor. The handler runs synchronously. Heavy logic (DB calls, etc.) must be deferred to the `onClick` callback, not done at handler time.
6. **Right-click on a wikilink.** Obsidian fires the menu for the resolved file. If you want a specific action for wikilinks (e.g., "find backlinks to this note"), you'll get it for free — but check `source` if you need to differentiate.

---

## Quick verification punchlist

When the redux plugin's context menus reach a usable state:

- [ ] Right-click a top-level folder → "Set as collection" appears.
- [ ] Right-click a deep subfolder → "Set as collection" does NOT appear (or shows a disabled state).
- [ ] Right-click a mapped folder → mapping-related actions appear (unmap, add tag rule, exclude).
- [ ] Right-click an unmapped folder → minimal options, with privacy model evident.
- [ ] Right-click a synced file → "Sync now" and "Force re-sync" work and update backend state.
- [ ] Right-click an unsynced file (in an unmapped folder) → no destructive options shown.
- [ ] Select 5 files in the explorer, right-click → `files-menu` actions present.
- [ ] Right-click selected text in an open note → `editor-menu` search action present.
- [ ] Plugin disable/enable → menu items disappear/reappear cleanly (verifies `registerEvent`).
- [ ] Reload Obsidian → no duplicate menu items (also verifies cleanup).

---

## TL;DR

The Obsidian context-menu API is straightforward: one `registerEvent` call per menu event, conditional `addItem` calls based on state. v1's menu code was simple where it touched the API and complicated where it touched business logic — redux's cleaner data model means even the business logic should be lighter. Focus on showing only items that apply to current state, gating destructive actions behind confirmations, and reusing modals across surfaces. The three events worth knowing about are `file-menu`, `files-menu`, and `editor-menu` — v1 only used the first.
