# Plugin file-sync notes — for the redux Phase 5 agent

**What this is:** Reflections on what v1 did for file synchronization in the Obsidian plugin, what worked, what didn't, and what the redux plugin developer should think about before committing to a sync UX. Written by the agent that built v1, for whoever picks up Phase 5 (the redux plugin).

**What this is not:** A roadmap, a list of must-haves, or a code spec. The roadmap (`docs/roadmap.md`) and the data-model spec (`DESIGN.md` / `docs/data-model.md`) are still authoritative. This is supplementary context on the *sync* surface specifically.

**Status before reading:** v1's plugin parses files in TypeScript and posts pre-chunked data to the backend. Redux's hard invariant is the opposite — the plugin uploads raw files and the backend parses. Many v1 patterns below still apply; the parser-related ones don't.

---

## v1's sync surface, at a glance

v1's plugin exposed four sync commands:

| Command | Behavior |
|---|---|
| Sync entire vault | Full walk of all eligible files, batched, with progress. The "first sync" or "rebuild from scratch" trigger. |
| Sync current file | Single-file ad hoc sync — typically used after editing to immediately see results in queries. |
| Sync modified files | Incremental — only files marked dirty since last sync. The everyday operation. |
| Delete collection | Destructive, gated by a confirmation modal where the user must type the collection name. |

Sync state was driven by Obsidian's vault events: `create`, `modify`, `delete`, `rename`. Each event marked the file dirty (or, for delete, queued a removal). A `SyncManager` class held the dirty set in memory and orchestrated sync passes.

UI surfaces for sync state in v1:

- A **sync footer** at the bottom of the Vault Query side panel — collection name, chunk count, last sync time, quick sync button.
- A **status bar item** showing sync state ("idle", "syncing 47/2000", "error: 3 files failed").
- An expandable **sync detail drawer** with the per-file activity log.
- A **settings panel** for sync configuration (intervals, batch sizes, exclusions — most of which redux folds into the config file).

---

## Patterns worth carrying to redux

These survived contact with real use and would translate to the new plugin.

### Dirty tracking via Obsidian events

Right model. The plugin listens to `vault.on('create' | 'modify' | 'delete' | 'rename', ...)` and maintains an in-memory dirty set. Edge cases to be aware of:

- Modify events fire during Obsidian's autosave, which means typing produces a flurry of events. Debounce (v1 used a small delay, on the order of a couple of seconds, before considering a file "settled" enough to mark dirty).
- Some Obsidian versions/setups emit rename as `delete` + `create` instead of a single `rename`. Handle both. v1 detected this via a short-window match on the file contents.
- Events fire only for vault-side changes. Files moved by git, by an external script, or by another machine syncing the vault folder will not produce events. Periodic reconcile catches these (more below).

### Periodic sync as a backstop

Even with good event handling, a periodic sync (every N minutes, configurable, default off or low-frequency) is the safety net that catches dropped events, missed externals, and recovery from temporary backend outages. v1 had this; the redux plugin should too.

### Per-file error tolerance

A single corrupt PDF should not kill a 2000-file sync. v1 caught per-file errors, collected them in a list, and presented them at the end with a "retry failed" action. The user gets the sync they asked for, plus a clear list of what didn't work.

### Cancellation that actually cancels

Users *will* trigger "sync entire vault" on a 10,000-file vault and immediately regret it. The cancel control needs to interrupt mid-batch, not after the current batch finishes. v1 used an abort flag checked between files. Redux's CLI presumably has the same primitive — the plugin should respect the same signal.

### First-sync vs incremental flow

These deserve different UX. A first sync is slow, heavy, and worth warning about ("this will index ~2000 files, estimated 15 minutes"). An incremental sync of 3 dirty files needs no warning, just a tiny spinner. v1 lumped these together and the bulk-sync experience suffered for it.

### Reconcile-on-startup (or periodically)

The plugin should compare the vault's current file list against the backend's manifest (redux already exposes `/manifest` and `/reconcile`) and prune orphans — chunks for files that no longer exist. This catches external deletions, missed events, and renames the plugin didn't see. v1 didn't have this; it was on the TODO. Redux has the endpoint; the plugin should use it.

### Status visibility

The single most-requested improvement in v1 was richer sync status. Minimally:

| State | What to show |
|---|---|
| Idle, last sync time, collection name | Always visible somewhere (footer or status bar) |
| Syncing | Current file path, progress count (47/2000), elapsed time |
| Errored | Error count with expandable file list and reason |
| Backend unreachable | Distinct state — not "syncing", not "error", a clear "can't talk to backend" |

The user mentioned this explicitly: "sync says 'synced' and zero chunks" was not enough.

### Confirmation on destructive actions

v1 added "type the collection name to confirm" for purge. The same should gate any plugin action that loses data — collection switch (if any data is detached as a side effect), purge, full re-sync that bypasses hash dedup.

---

## Patterns NOT to carry

These were v1 mistakes the redux design or roadmap has already corrected. Don't accidentally bring them back.

| v1 pattern | Don't carry it |
|---|---|
| **TypeScript-side parsing** | The plugin uploads raw files. The backend has the parsers (markdown, PDF, XLSX, CSV, DOCX, plain text). No `parser.ts` in redux. |
| **Plugin-side content hashing** | Redux's backend owns the hash manifest. The plugin can short-circuit by asking the backend "what's the hash for this path?" or just upload and let the backend skip if unchanged. |
| **Settings UI as parallel state** | Redux's `ocsync.toml` is the source of truth. The settings UI is a file editor, not a separate config store. Reload-on-file-change in addition to write-on-UI-change. |
| **Single-collection assumption** | A vault has multiple collections in redux. The plugin needs to be collection-aware everywhere: sync routes per the mapping, status shows per-collection counts, the query panel picks a collection. |
| **"Include everything" default** | Privacy is opt-in. An unconfigured vault syncs nothing. The plugin should make this obvious in onboarding — "no folders mapped, nothing will sync" rather than silent zero-results. |
| **Whitelist/whole-vault toggle** | Doesn't exist anymore. The mapping IS the whitelist. |

---

## The plugin's advantages over the CLI

The CLI is canonical, but a few things the plugin can do *better* than the CLI specifically because it lives inside Obsidian:

1. **Real-time event-driven sync.** The CLI walks the filesystem; the plugin gets explicit notification of every change. Cheaper, faster, more accurate.

2. **Rename detection without similarity heuristics.** Obsidian emits a rename event with both old and new paths. The plugin can tell the backend "this is a rename, here's the new path, keep the chunks" — assuming the backend grows a rename endpoint that preserves chunk continuity (currently M1 = delete + add, listed as an open decision in the roadmap).

3. **In-editor feedback.** Click a query result in the panel → open the file at the right heading. The CLI can only print paths.

4. **Modal confirmations and per-file context menus.** "Right-click this file, sync now." "Right-click this folder, exclude from sync." All natural in a GUI, awkward in a CLI.

5. **Onboarding.** First-time setup can be a guided modal that walks the user through creating their first collection mapping, rather than a config file they have to write from scratch.

---

## Open UX questions for the plugin agent to think about

Things the spec is silent on that affect the sync flow specifically:

1. **What does "sync all" mean in a multi-collection vault?** All collections sequentially, all in parallel, or prompt the user to pick? v1's "sync all" was unambiguous because there was one collection.

2. **Per-collection or unified sync state?** If three collections are syncing simultaneously, does the UI show one combined progress bar, three separate bars, or just the aggregate count? v1 had one — redux has three (or N).

3. **Auto-sync interval — global or per-collection?** Probably global, but worth confirming. Different collections might have different freshness needs (work-logs sync hourly, archive collections weekly).

4. **What happens when the config file changes externally?** User edits `ocsync.toml` in another editor — does the plugin reload? Warn? Refuse to sync until reload?

5. **Backend connection state lifecycle.** When does the plugin check backend health? On every sync? Periodically? On-demand? v1 was haphazard about this; redux should commit to a pattern.

6. **Onboarding for an empty config.** New vault, no `ocsync.toml`. Does the plugin generate one from detected top-level folders (with confirmation), or refuse to do anything until the user runs `ocsync init`?

7. **Conflict between plugin sync and a CLI run.** User runs `ocsync sync` while the plugin's auto-sync timer fires. Are both safe to run concurrently against the backend? (Probably yes — the backend dedupes by hash — but worth verifying and documenting.)

---

## A verification punchlist

When the redux plugin reaches a usable state, sanity-check these behaviors against v1 to catch regressions:

- [ ] Edit a file, save, wait for debounce, confirm chunks updated in backend.
- [ ] Delete a file in Obsidian, confirm chunks removed from backend.
- [ ] Rename a file, confirm chunks reflect new path (preserving continuity if the backend supports it; otherwise delete + add).
- [ ] Move a file between two mapped collections — confirm it leaves the old collection and appears in the new one.
- [ ] Move a file from a mapped collection to an unmapped folder — confirm it is removed from the backend entirely.
- [ ] Trigger sync-all on a vault with hundreds of files, confirm progress UI reasonable and cancellation works mid-batch.
- [ ] Kill the backend mid-sync; confirm plugin shows a distinct "backend unreachable" state, not a generic error.
- [ ] Restart the plugin with backend manifest out of sync with vault; confirm reconcile catches the drift.
- [ ] Edit `ocsync.toml` externally; confirm plugin reloads (or warns) appropriately.
- [ ] Run `ocsync sync` from the terminal while the plugin's interval sync is running; confirm no corruption.

---

## TL;DR

The plugin's sync code should be **dramatically simpler** in redux than it was in v1, because the parsing burden moves to the backend. The remaining work is event handling, batch orchestration, status visibility, multi-collection awareness, and good UX around first-sync vs incremental. Everything else is the backend's problem.

The biggest open question that the plugin will force is rename handling: the plugin knows old + new path explicitly via Obsidian's event, where the CLI has to guess. If the backend grows a rename endpoint that preserves chunk continuity, that's a real plugin-only feature.
