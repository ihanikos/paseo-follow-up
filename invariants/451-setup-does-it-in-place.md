451. **Setup does it in place** (`setup-does-it-in-place`). What setup offers, it sets up on its own page rather than
   linking to Settings: after Choose, In your sidebar (`SidebarSetup` in `client/sidebar-rows.tsx`: the sidebar picture
   with a switch per Follow-up row, Paseo's reorder line, and on a Paseo with sidebar views the place to make Follow-up
   the whole sidebar) and Send to Paseo (what it is, why, and what it installs, then `SendToPaseoCard`, each state
   saying what's next through `sendToPaseoNext`). Both are the components Settings → Display renders, defined
   once; setup never copies them. The steps count 1 of 4 to 4 of 4 (1 of 5 while Works well with, invariant 917, has a
   plugin to show), each saves as it changes, and moving on from Send to Paseo without it installs nothing and says so
   (`SEND_SKIP_LINE`). Done's More you can turn on keeps Dispatch, the
   Assistant and Sources; Send to Paseo appears on Done only as a fact once it works. Every choice has its agent tool
   (`set_display` for the rows, `set_up_send_to_paseo`), and `set_onboarding` reaches both steps; older saved steps
   still resume on Connect. 2026-12-14, the developer: "I want this to be actually in the setup, not just route to it in
   the Finished page, also the send to paseo should have its own page properly". Guarded by `tests/setup-steps.test.ts`
   and `scripts/screenshots.mjs --only setup-popup`.
