# Workspace state in Paseo's metadata

On a Paseo host with workspace metadata (Paseo 0.19, `entityMetadata` in server_info), Follow-up publishes the word
its sidebar shows for each workspace as that workspace's metadata, so any other surface (another plugin, a script
reading Paseo's workspace list) can show the same word without asking Follow-up. It is a public, generic output:
Follow-up doesn't know or name who reads it.

## The key

Workspace metadata key **`follow-up.state`**:

```json
{ "v": 1, "label": "Merge", "tone": "success" }
```

| Field | Meaning |
| --- | --- |
| `v` | Shape version. Always `1` for this shape; a reader ignores any other. |
| `label` | The word Follow-up's sidebar shows for the workspace's row, 1 to 40 characters: the row's own word in Needs you ("Permission", "Question", "Merge", "Review", "Finished", "Answer"; "Needs you" when the row has none), an Older row's word, or its group ("Sending", "Waiting on others", "Later"), and "Done" for a workspace done and ready to archive. Plain English, for display only: never parse it. |
| `tone` | The colour the sidebar paints it with: `attention` (amber), `danger` (red), `success` (green), `accent` (the host accent), `muted`. |

A workspace with nothing to say has no key: quiet, not followed, or only working (Paseo's own status ring already
shows a running agent, and a turn's start and end would otherwise rewrite the key every turn). The row that speaks for
a workspace is its first row in Home's group order, so Needs you wins over Working (invariant 240).

Read it from `metadata["follow-up.state"]` on Paseo's workspace descriptors (the workspace list, `workspace_update`
pushes). Paseo itself treats it as opaque plugin data.

## The presence marker

While Follow-up's client bundle is loaded in an app, it sets

```js
globalThis[Symbol.for("paseo.follow-up.state")] = { v: 1 }
```

and removes it in its client cleanup (the plugin disabled, uninstalled or reloaded; a reload's new bundle sets its own
before the old one's cleanup, which then leaves the new marker alone). A reader shows `follow-up.state` only while the
marker is there, so a key left on a workspace after Follow-up was disabled or uninstalled never shows.

## How it is written (`server/workspace-state.ts`)

Every metadata write is a `workspace_update` to every connected client, and Paseo bumps the workspace's `updatedAt`,
so Follow-up writes only a real change (invariant 261, `workspace-state-writes-only-a-change`):

- **Built from what the sidebar is built from.** `workspaceStates` (`shared/workspace-state.ts`) reads the Home model
  (`buildHome` over the worker's inbox rows, tracked workspaces and Your questions). The build runs when the worker's
  feeds change (a store save, an inbox or home change: the same calls that push to clients), coalesced
  `COALESCE_MS` (0.5 s); no timer of its own and no periodic rewrite. A time-based move (a snooze ending) shows on the
  next change.
- **Settled.** A workspace's new word is written only once it has been the wanted word for `SETTLE_MS` (4 s); a word
  that flaps back inside that time writes nothing.
- **Only a change.** A word equal to what the workspace already carries is never written.
- **Reconciled from the list.** Every full read of Paseo's workspace list (`DaemonDirectory.onWorkspacesRead`: start,
  then the directory's own re-reads) tells the publisher what each workspace carries. Nothing is written before the
  first one, so a start never rewrites a key that already matches; a stale or unknown-shape key is fixed or removed. A
  workspace a Transfer brings from another host shows up on a re-read carrying that host's word and is fixed the same
  way. A list read that started before one of the worker's own writes doesn't undo it. A followed
  background workspace is told from its own answer; one that wasn't answered, or was just unfollowed, keeps what it was
  known to carry, so nothing is written twice and an unfollowed one's key still comes off.
- **Removed when it no longer applies.** Quiet, unfollowed or archived: the key is set to `null` (removed).
- **Never on an older host.** Without `entityMetadata` (or a client without `setWorkspaceMetadata`) nothing is read
  for it and nothing is written. A failed write (a workspace gone) isn't retried until the next list read.
- **Never wakes an agent.** It reads only state the worker holds: no timeline, no agent load.

Measured on a harness daemon: writes at start, per hour under churn, after a
reload, and the bytes of each `workspace_update`.
