881. **Paseo's lists come from the host** (`paseo-lists-come-from-the-host`). The client never lists a Paseo directory
   whole when the app opens. Its workspace and agent subscriptions open with one-row pages (`PASEO_FIRST_PAGE`,
   `AGENT_FIRST_PAGE`). Their updates still cover every entry, and they are the only way a plugin's `subscribe`
   listener gets updates. Which workspaces exist comes from Paseo's replica-backed client state, read through the
   public `useWorkspaces` by the first Follow-up surface inside the host's state provider (`HostWorkspaces`, `adopt` in
   `client/home-data.ts`). Outside the provider the hook throws, and that surface waits for another. Only a host
   without `useWorkspaces` lists, once. What the last client kept still draws first (invariant 213). The snapshot draws
   a row whole. What it lacks is read when a surface needs it, never on a timer: one row's archive facts when its row
   menu opens, and PRs when search opens. A phone that keeps nothing lists nothing. A first open with nothing kept and
   no surface on screen lists once after `PASEO_LIST_FALLBACK_MS`. 2026-12-15, the mobile
   perf measurements: on every open, five plugins' client bundles each re-listed what Paseo's replica already held.
   For Follow-up that was 190 KB of workspaces, on the phone's socket in the first seconds. 2026-12-16 harness, Paseo 0.21.3: the
   first build read a hook Paseo doesn't export to plugins and listed anyway. Guarded by
   `tests/paseo-lists-surface.test.ts` and `tests/paseo-lists.test.ts`, which holds every client `workspaces.list`/`agents.list` call to the reviewed
   one-row and fallback sites ([docs/client.md](docs/client.md#paseos-lists-at-open)).
   With several hosts in the app (`useHosts`), a copy that no surface told its host takes from that state only the host
   of a workspace its own connection named, and waits until there is one (`a-copy-adopts-only-its-own-host`). After
   `PASEO_LIST_FALLBACK_MS` it lists its own host once instead. It never goes by what its worker says it is
   (`fleet.here`): the app wrote that from its own placing. Only such proven workspaces place a copy on a host
   (`ids`, invariant 356), and a call about a workspace goes by the host Paseo names for it, else by what a copy's own host
   told it (invariant 363); one about an agent goes by its workspace the same way (`ownerOfAgent`). One nobody knows yet waits up to `PLACE_WAIT_MS` (`placed`, `client/fleet.ts`), then is refused.
   Before, such a copy took whatever had loaded if it was all one host's, which after a reload could be another host's.
   One host is unchanged. 2026-12-31, a two-host run on Paseo 0.22.4. Guarded by
   `tests/a-press-goes-to-its-own-host.test.ts`.
