raw: 900
gzip: 900

Menu items with children open a real submenu beside the menu (client/submenu.tsx, shared/submenu.ts): hover with a safe
area, both sides, the keys and type-ahead, since Paseo's plugin API offers no menu. Measured +4,654 raw / +2,045 gzip
over main on 2026-12-22, after the row menu's own key handling moved into it; this file's numbers plus the allowance
cover that with a little room for the merge.
