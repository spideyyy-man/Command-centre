---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/app.css","src/components/ui.tsx"]
---

# Surface brief: Command Center app shell (all seven sections)

Scope: the whole desktop app (shell, rail, page headers, shared components, every section). Visitor mode: Operate.
Audience and job: a developer on their own Windows PC, beside an editor and terminals, reading what the machine is doing and acting safely. Long sessions in ordinary indoor light, so the ground is dark.
Constraints: product truth in PRODUCT.md and CLAUDE.md (provenance, identity, safety, performance). Metric channel colours stay fixed per channel; status colours only for state; user-selectable accent stays.
Decided without a decision round: the owner asked for no questions (2026-11-21). The assigned direction was built; challengers were weighed in-thread.

## Direction contract

THESIS: Command Center is a living register of the machine. Every application, project and drive is a catalogued record with an identity number and a provenance mark on every reading. It refuses the category default: a near-black neon dashboard with glowing edges, gradient buttons and glass panels.

OWN-WORLD: Archive board slate (#13181b ground, #1a2024 board, #222a2f raised) with warm card-stock ink (#ece5d8). Pigment inks for metrics (ochre CPU, teal memory, madder GPU, sage disk, iris network), vermilion only for alarm. Hairline 1px rules, 4-6px radii, flat surfaces, no gradients, glows or blur. Schibsted Grotesk for everything readable, weights 400-800, large confident readouts; JetBrains Mono for identity numbers, paths and ports. Provenance marks: solid square = measured, open square = derived, dotted square = estimate, struck = unavailable.

STORY: The visitor sees the machine's state first, then the responsible record (app, project, drive), then its evidence. Picking a record pulls its card from the drawer. They act from that card knowing exactly what it will touch.

FIRST VIEWPORT: Rail on the left as drawer fronts: section name, a live readout, a coloured label tab, the current drawer pulled out by 6px. Page header: a large title with the section's coloured drawer tab beside it (no label above it), a summary line with provenance, controls right-aligned. Work area: flat board panels on a hairline grid. The selected record (app card, project card, table row, storage card) inverts to card stock with dark ink.

FORM: Museum and archive collection register (accession numbers, provenance marks, catalogue drawers, the pulled card), candidate 6 of 7 on the ordered list (transit diagram, technical drawing, Swiss information graphics, horology dial, topographic survey, collection register, synoptic chart). seed:0e9e0882e1c16c1d
Raises: from the split-flap board, columns never move and only their values change (tabular figures, fixed cells, no reflow on live updates). From the orienteering map, one reserved colour for the active path: the accent marks selection and focus only. From centre-rail reference setting, states are printed marks, not light: hairline at rest, filled when pressed, struck when disabled, a bracket ring on focus. From the warm consumer surface, the saturated action colour appears only on things that can be pressed. From the streaming wall, a pulled card quiets its neighbours. From the Crouwel specimen, readouts set at monumental size against small neutral labels.
Signature move: the pulled record card. Selecting or opening a record slides it 4px toward the viewer and turns it from slate board to card stock, with an accession line (PID and start time, or path) in mono.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
