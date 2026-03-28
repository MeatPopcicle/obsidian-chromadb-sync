# TODO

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

## Multi-Tag Filtering

Not yet implemented. Currently queries filter by a single tag.

- [ ] Backend: `build_tag_where_clause` support for multiple include tags
- [ ] Backend: support for exclude tags (`$not_contains`)
- [ ] Plugin: filter pill multi-select (include/exclude/off states)
- [ ] MCP: expose multi-tag filtering in search/synthesize tools
