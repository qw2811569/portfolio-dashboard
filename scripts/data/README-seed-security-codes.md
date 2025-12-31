# Seed security identity gate (#1407)

`npm run check:seed-security-codes` is an offline, read-only check in `verify:local:static`.
It enumerates every tracked `src/**/*.{js,jsx,json}` via Git (including newly
staged files). Direct-child `src/seed*.js` / `src/seed*.json` and
`src/data/events*.json` retain strict rules: code/name objects, underlying pairs,
stock descriptors, full literal name/code descriptors outside stocks, and security
map keys (`STOCK_META`, `INIT_TARGETS*`). Unsupported fields, nonliteral identities
and data spreads fail closed in these seeds.

Other src files use loose mode: only literal string `code`/`name` and
`underlyingCode`/`underlying` in the same object or JSX element are checked.
Numeric-looking code syntax is required before treating a literal pair as a
security identity; valid-but-unknown codes still fail. Missing/dynamic fields,
aliases, descriptors, keyed maps, computed/spread/duplicate shapes and unrelated
error codes are skipped without shape errors. JSX parsing supports both literal
attribute strings and literal expression containers. JSON must be strict JSON.
Modules are parsed without import or store writes.

`src/data/supplyChain.json` is checked like any other tracked JSON (no source
exclusions; [#1408](https://github.com/qw2811569/portfolio-dashboard/issues/1408)
corrected its 7 wrong codes and 8 name spellings). `"code": null` means
「未核實可對應的台股代號」: the gate skips it and does not verify why (e.g. 台塑集團 is a
group, not a single legal entity; 奇景光電 has no verified TW code in the snapshot).
Do not infer an overseas listing or any other status from null.
Narrative prose and runtime stores also remain outside the static contract.

`seed-security-names.json` contains official abbreviations from TWSE listed,
TPEx OTC and TPEx emerging company catalogs, with each URL, raw SHA256, count,
source date and fetch timestamp. TWSE also includes six-digit depositary receipts.
The older security-master fixture only covers TWSE; this snapshot adds the two
TPEx catalogs without changing the live security-master authority.

Run `npm run refresh:seed-security-codes` explicitly when adding securities or
reviewing official renames. The runner fetches and validates all three sources,
rejects duplicate identities and suspicious loss of more than 10% of source rows,
then atomically replaces this snapshot. Review and stage the diff, then run the
gate. Failed refresh leaves the old snapshot intact. CI never fetches the network
and does not reject snapshot age: these seeds include historical events and warrants.
An official rename, delisting or market transfer needs review; absence means
uncertified identity, not proof that a historical security never existed. Historical
company names require separately evidenced changes to the contract; do not silently
fuzzy-match or auto-rewrite source data. A refresh is a review candidate, not a timer
that automatically approves new names or historical migrations.

`seed-security-instruments.json` is a scoped declaration of non-company ETF and
historical warrant identities. Exact code, display names, class, permitted source
files, authority URLs and reason are mandatory. The existing abbreviated warrant
labels are preserved rather than presented as refreshed official full names.
039108 has code-only seed metadata plus a named constants entry. Its global
`names` remains empty; `namesByFile` certifies `禾伸堂元富57購` only in
`src/constants.js`. This does not allow any name in its seed metadata or reuse the
constants name in another file. Scoped names must reference a declared src file. Company underlyings always use the official company
snapshot. Four-digit nonzero company codes cannot be laundered through declarations;
0050 is the explicit four-digit ETF entry. Unused declarations fail the gate.
These declarations preserve existing static labels and do not certify live membership
or warrant terms; source authority links are not fresh instrument-level captures.

The three corrected 3026 identities keep their event IDs. Event consumers use IDs
for equality and review references; they use separate code fields for securities.
The importer generates IDs from code/date/index and deduplicates by ID, so reimporting
corrected input can create a new ID. No importer/store migration runs in this fix.
