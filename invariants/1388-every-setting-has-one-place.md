1388. **Every setting has one place, for a person and an agent** (`every-setting-has-one-place`). Each field an agent's
   tools can set has its row in Settings, and each row in Settings is one an agent can set, or
   `tests/support/settings-places.ts` says why not (a divider is dragged, a sign-in is a person's, a threshold is an
   agent's to tune). Both sides are read from the product, the tools' own schemas and Settings search's index, so a new
   field or row without a place fails. A redesign moves settings and loses none: each one Settings had before
   2.11's six pages is where it was or where `MOVED` says (or `REMOVED`, on the developer's word), and a page that went (Following) still opens where its
   settings are. 2026-12-22, the developer: "everything should be able to be configurable from the assistant". Guarded by
   `tests/settings-places.test.ts` ([docs/settings.md](docs/settings.md)).
