# TODO

## [PRIORITY] CLI as Primary Development Path

The plugin is currently the only client. This couples development to UI iteration cycles
(Obsidian reload, manual testing) and ties feature work to GUI complexity. Inverting
this: build the CLI as the canonical client, then adapt the plugin to consume the same
primitives.

Why:
- Faster dev cycles — no Obsidian reload loop
- Scriptable — cron, git hooks, pipelines
- Testable — assert on ChromaDB state directly
- Plugin becomes a thin GUI layer over CLI primitives
- MCP tools already cover read/query — CLI fills the sync gap

Scope:
- [ ] CLI tool for vault sync (walk directory, parse, POST to backend)
- [ ] Feature parity with plugin sync: markdown, PDF, XLSX, CSV, DOCX
- [ ] Folder includes/excludes, tag rules, auto-derive — same config schema as plugin
- [ ] Content hashing for incremental sync (matches plugin behavior)
- [ ] Dry-run mode — preview what would sync without writing to ChromaDB
- [ ] Config file format (TOML/YAML) shared between CLI and plugin
- [ ] Plugin refactored to call shared sync logic (or shell out to CLI binary)
- [ ] Decide: separate Python tool? Node CLI? Backend endpoints accepting paths?

## Settings Reset

- [ ] "Reset to defaults" button in settings (for testing / fresh vault onboarding)
- [ ] Confirmation dialog before resetting
- [ ] Consider: reset all vs reset-per-section (tagging, folders, sync, etc.)

## Collection Switching

- [ ] Confirmation dialog when changing collection name (warn about detaching from current data)
- [ ] Show previous vs new collection name in the confirmation
- [ ] Consider: offer to copy/migrate data to new collection, or just detach

## Sync Status Detail

The sync footer currently shows minimal info ("Synced" + chunk count).
Needs richer status reporting:

- [ ] Active collection name displayed
- [ ] Connected/disconnected backend state
- [ ] Last sync timestamp
- [ ] Files synced / files pending / files errored counts
- [ ] Current sync progress (x of y files)
- [ ] Per-file-type breakdown (markdown, PDF, XLSX, CSV, DOCX)
- [ ] Collection switch awareness (detect name change, reflect immediately)

## Tagging

Testing and validation for the tag rules decoupling (`feature/tag-rules`):

- [ ] Verify auto-derive tags from top-level folder names
- [ ] Verify manual tag rules override auto-derived tags
- [ ] Verify tag rules settings UI (add/edit/remove rules)
- [ ] Verify "Add tag rule" folder context menu
- [ ] Verify filter pills in query panel show new tags
- [ ] Verify backward compat with existing `includeFolders` tags

## Multi-Collection Per Vault

Current model: one vault = one collection. For vaults with mixed domains (work docs,
personal files, documentation sets), this leaks sensitive data into a shared index and
adds noise to queries.

Proposed: folder-to-collection mapping. Each folder (or folder tree) routes to a named
collection. Files without a mapping don't get synced — safe by default.

Design constraints:
- Collections are top-level domain boundaries, not nestable
- One folder tree = one collection, no overlapping or nesting
- Restrict collection mapping to top-level folders (or max 2 levels deep)
- Tags handle organization *within* a collection, excludes handle skipping within one
- Hierarchy: Collection (domain) → Tags (scope) → Excludes (skip)

- [ ] Folder-to-collection mapping in settings (top-level folders only)
- [ ] Enforce no nesting: reject mapping if parent or child already mapped
- [ ] Sync routes files to correct collection based on mapping
- [ ] "Sync all" only syncs files that have a destination collection (no mapping = no sync)
- [ ] Query panel: collection picker (dropdown or pills) to choose search scope
- [ ] MCP tools: already accept collection param, should work as-is
- [ ] Unmapped files never touch ChromaDB — skip silently
- [ ] Context menu: "Set as collection" on top-level folders only

## Multi-Tag Filtering

Not yet implemented. Currently queries filter by a single tag.

- [ ] Backend: `build_tag_where_clause` support for multiple include tags
- [ ] Backend: support for exclude tags (`$not_contains`)
- [ ] Plugin: filter pill multi-select (include/exclude/off states)
- [ ] MCP: expose multi-tag filtering in search/synthesize tools
