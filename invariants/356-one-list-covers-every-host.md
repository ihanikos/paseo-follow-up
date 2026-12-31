356. **One list covers every host** (`one-list-covers-every-host`, was `app-wide-surfaces-cover-every-host`). Each host
   runs its own copy of Follow-up (its own bundle, sources and RPCs), but Paseo mounts an app-wide surface, the sidebar
   view, from one copy, and its props name no host. With two hosts or more that view draws **one list**: every host's
   rows in the same groups and sort as one host's view, counts summed, no host headers. Every copy registers its fleet
   entry on `globalThis` (`registerSidebarSection` with `contract: FLEET_CONTRACT` and its stores and host-bound actions,
   `client/sidebar-view.tsx`); `assignHostSections` (`shared/sidebar-hosts.ts`) still says which copy is which host,
   the same whichever copy is mounted, and only on proof (`a-copy-is-placed-on-proof`, `client/copy-claims.ts`): a copy
   marks its list `proven` when it holds only what its own host told it; an older one's own Paseo connection is asked
   once, and until it answers that copy is on no host unless a surface was told its host;
   rows it kept of a host that has no copy placed yet are left out
   (`tests/a-copy-is-placed-on-proof.test.ts`); and `createFleetSources` (`client/fleet.ts`) merges every compatible copy into
   one `HomeSources` the unchanged list code reads. A host with no copy here (no Follow-up) adds its workspaces as plain
   Quiet rows that open on that host; one whose copy registered without the contract (2.8.0-beta.0) does the same, with
   one foot line saying it runs an older Follow-up. An offline host's rows stay as last seen, muted, with one foot line
   "Can't reach <label>. Showing what it had at <time>." One host draws exactly as before: `fleetSourcesFor` returns the
   copy's own sources object. 2026-12-08 (the multi-host audit): with two hosts, Needs you showed one arbitrary host's
   workspaces; 2026-12-10, #627's fix drew one section per host, each half the sidebar whatever it held. Guarded by
   `tests/sidebar-every-host.test.ts` and `tests/fleet-sidebar.test.ts`.
