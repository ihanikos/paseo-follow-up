453. **Settings name their host** (`settings-name-their-host`). Each host runs its own copy of Follow-up, and its
   settings (the host settings documents, the plugin-data files) are that host's alone; Paseo opens a plugin's settings
   per host. When two hosts or more on the page have Follow-up, every settings screen (each of Paseo's tabs, 0.15's
   own tabs and the phone's category list) starts with "Settings for <host>", says each host keeps its own, and links
   to every other host's settings on the same category ("Open settings for laptop"), opened by that host's own copy
   (`registerSettingsCopy`, `client/settings-copies.ts`; `SettingsHostBar`, `client/settings-host.tsx`). Which hosts have Follow-up is every copy
   registered on the page placed on its host (`followUpHosts`, `shared/settings-hosts.ts`, over
   `assignHostSections`), this copy always on the host its screen was given; a host without a copy gets no link. With
   one host nothing is drawn. 2026-12-14, the developer: a teammate with Follow-up on a laptop and a VM couldn't tell
   whose settings were on screen ("each host had separate plugin configs"). Once two copies or more keep settings the
   same (invariant 481) the line says so instead, and only a host on an older Follow-up keeps its link. Guarded by
   `tests/settings-name-their-host.test.ts` and `scripts/check-multi-host.mjs` (step 7).
