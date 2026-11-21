---
name: System Command Center
description: A living register of the machine. Archive-board slate, card-stock ink, pigment metric inks, flat hairline boards.
colors:
  ground: "#13181b"
  deep: "#0e1214"
  panel: "#192024"
  raised: "#222a2f"
  hover: "#2b353b"
  line: "#2b353b"
  line-strong: "#46535b"
  ink: "#ece5d8"
  dim: "#b3ad9f"
  faint: "#8b918c"
  cpu-ochre: "#e3aa4c"
  ram-teal: "#5db8cc"
  gpu-madder: "#df7f98"
  disk-sage: "#9cc77f"
  net-iris: "#a195e0"
  ok: "#6cc79c"
  warn: "#e8b64e"
  alarm: "#ec6a55"
  accent: "#7fd0bf"
  sec-overview: "#6cc7b5"
  sec-resources: "#e3aa4c"
  sec-dev: "#a195e0"
  sec-storage: "#9cc77f"
  sec-insights: "#5db8cc"
  sec-settings: "#c9b99a"
  paper: "#ece5d8"
  paper-ink: "#14191c"
typography:
  display:
    fontFamily: "Schibsted Grotesk Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "40px"
    fontWeight: 760
    lineHeight: "42px"
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Schibsted Grotesk Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 720
    lineHeight: "28px"
    letterSpacing: "-0.022em"
  readout:
    fontFamily: "Schibsted Grotesk Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 680
    lineHeight: "32px"
    letterSpacing: "-0.025em"
  heading:
    fontFamily: "Schibsted Grotesk Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 640
    lineHeight: "18px"
    letterSpacing: "-0.005em"
  body:
    fontFamily: "Schibsted Grotesk Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.45
  small:
    fontFamily: "Schibsted Grotesk Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 400
    lineHeight: "15px"
  path:
    fontFamily: "JetBrains Mono Variable, Cascadia Mono, Consolas, monospace"
    fontSize: "11.5px"
    fontWeight: 400
    fontFeature: "\"zero\""
rounded:
  badge: "3px"
  ctl: "5px"
  panel: "8px"
spacing:
  tab-gap: "2px"
  sm: "8px"
  md: "16px"
  page-x: "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.paper-ink}"
    rounded: "{rounded.ctl}"
    height: "32px"
    padding: "0 14px"
  button-quiet:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.ctl}"
    height: "32px"
    padding: "0 14px"
  button-danger:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.alarm}"
    rounded: "{rounded.ctl}"
    height: "32px"
    padding: "0 14px"
  icon-btn-danger:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.alarm}"
    rounded: "{rounded.ctl}"
    height: "30px"
    padding: "0 9px"
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
  record-pulled:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.paper-ink}"
    rounded: "{rounded.panel}"
  badge-neutral:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.dim}"
    rounded: "{rounded.badge}"
    padding: "0 6px"
  tabs:
    backgroundColor: "{colors.deep}"
    textColor: "{colors.dim}"
    rounded: "{rounded.ctl}"
    height: "28px"
    padding: "0 12px"
---

# Design System: System Command Center

## Overview

**Creative North Star: "The Collection Register"**

Command Center is a living register of the machine. Every application, project and drive is a catalogued record with an identity number and a provenance mark on every reading. The ground is archive-board slate, cool and green-grey, and the ink is warm card stock. It is built for a developer in long sessions beside an editor and terminals, so it stays dark, flat and quiet, and it lets numbers be large and labels be small.

The system reads in a fixed order: machine state first, the responsible record second, its evidence third, the action last. Surfaces are flat boards with 1px hairline rules. State is printed as marks (a filled square, an open square, a dotted underline, a struck line, a bracket ring on focus), not as light. The category default of neon edges, gradient buttons and glass panels is refused.

Colour carries meaning only. Metric channels have fixed pigment inks, status colours are reserved for state, the accent marks focus and the one primary action, and card stock marks the record that is selected or open.

**Key Characteristics:**
- Flat slate boards, hairline rules, 3 to 8px radii.
- Large confident readouts (28px and up) against small plain labels (11.5px).
- One signature move: the pulled record, which turns to card stock with dark ink.
- Each section has an identity colour shown as a small label tab, never as a fill.
- Columns never move and only values change; live updates do not reflow the layout.

## Colors

A cool slate board with warm paper ink and a small set of pigment inks, each with one job.

### Primary
- **Mint Accent** (#7fd0bf): focus ring, caret, the single primary action, the "open" affordance. User-selectable (amber #e3aa4c, violet #a195e0, lime #9cc77f, cyan #5db8cc through `data-accent`). It never marks a metric or a status.

### Secondary (metric channels, fixed everywhere a metric appears)
- **Ochre** (#e3aa4c): CPU.
- **Teal** (#5db8cc): memory.
- **Madder** (#df7f98): GPU.
- **Sage** (#9cc77f): disk.
- **Iris** (#a195e0): network.

### Tertiary (status, only for state)
- **Verdigris Ok** (#6cc79c), **Amber Warn** (#e8b64e), **Vermilion Alarm** (#ec6a55). Alarm is also the resting colour of force actions.

### Neutral
- **Ground** (#13181b) page; **Deep** (#0e1214) recessed wells, tab trays, the storage board; **Panel** (#192024) boards; **Raised** (#222a2f) controls and wells inside panels; **Hover** (#2b353b).
- **Line** (#2b353b) hairlines; **Line Strong** (#46535b) control edges and open-card edges.
- **Card Stock Ink** (#ece5d8) text; **Dim** (#b3ad9f) secondary text; **Faint** (#8b918c) tertiary text.
- **Card Stock** (#ece5d8) with **Paper Ink** (#14191c): the pulled record surface.
- Section identity tabs: overview #6cc7b5, resources #e3aa4c, dev #a195e0, storage #9cc77f, insights #5db8cc, settings #c9b99a.
- A higher-contrast theme (`data-theme="contrast"`) darkens the board and brightens ink and lines; all values stay tokens.

### Named Rules
**The Fixed Channel Rule.** A metric channel colour never changes between screens, charts, meters or the 3D scenes, and is never reused for status or section identity decoration on a metric.

**The Reserved Status Rule.** Ok, warn and alarm appear only to state a condition. Nothing is coloured red or green for style.

**The Pulled Record Rule.** A selected or opened record turns to card stock by redefining colour tokens on the element (`.pulled`, selected tabs, open app cards, focused storage cards, the active rail tab). Everything inside re-inks automatically: channel, status, accent and section colours are all remapped to darker values that keep contrast on paper. Never hard-code colours inside a record that can be pulled.

## Typography

**Display and Body Font:** Schibsted Grotesk Variable (with Segoe UI, system-ui)
**Label/Mono Font:** JetBrains Mono Variable (with Cascadia Mono, Consolas), used for identity numbers (PID and start time), paths and ports, with the slashed-zero feature and ligatures off.

**Character:** A grotesque that is confident at weight 640 to 760 and plain at 400. Both faces are self-hosted via fontsource. Weight and size, not colour or caps, make the hierarchy.

### Hierarchy
- **Display** (760, 40px, 42px line, -0.03em): largest type step (defined in the scale).
- **Title** (720, 24px, 28px, -0.022em): page headers and dialog titles.
- **Readout** (680, 28px, 32px, -0.025em): the large live numbers.
- **Heading** (640, 14px, 18px): panel titles, record names.
- **Body** (400, 13.5px, 1.45): everything else; Fact labels and dim text.
- **Small** (400, 11.5px, 15px): badges, captions, footers.
- **Path** (mono, 11.5px): accession lines, paths, ports.
- Storage cards add their own sizes: card name 16px/650, size 26px/700, hero name 44px/760.

### Named Rules
**The No Tabular-Nums Rule.** Do not set `tabular-nums` globally. This face's tabular set widens the period and comma and breaks values like "3.6 GB". Fixed columns come from fixed-width cells, and mono is used where digits must align.

**The Weight Does the Work Rule.** No uppercase tracked labels as hierarchy. Readouts are large, labels are small and plain.

## Layout

A desktop Windows form factor. A fixed rail of drawer tabs on the left (44px wide at rest inside a 52px zone, 232px when pointed at or tabbed into, opening over the page, never pushing it). The page header sits above a work area of flat board panels on a hairline grid. Page padding is 24px horizontally; panel headers use 16px by 10px; the type scale and 8px, 16px steps carry the rhythm.

The page header is a large title with a 6px by 18px section-coloured tab beside it, a summary line with provenance below, controls right-aligned, and a 1px rule along the bottom with a 48px by 3px section-coloured tab on it. Expanding cards are drawn over the row below so the grid does not reflow while live numbers update. Large lists are virtualized. The app clips overflow at the body, so each page scrolls its own region. The `.space` board for the storage Explore view uses CSS perspective (1600px) with levels receding in depth.

## Elevation & Depth

Flat by default, with tonal steps (ground, panel, raised, hover) and hairlines doing the layering. A real, dark, offset-down soft shadow appears only as a response to state: an openable card lifts 3 to 5px on hover, focus or open and gains a shadow beneath it (about `0 14px 28px -16px rgb(0 0 0 / 0.85)`); the open rail, dialogs and toasts sit on a deeper one. There are no gradients, glow, glass or blur anywhere, including the 3D scenes, which use flat and basic materials and a background-coloured depth fade for recession.

### Named Rules
**The Lift Is Earned Rule.** Resting surfaces carry no shadow. Elevation is the answer to pointing at, focusing or opening a record.

**The Printed State Rule.** States are marks: hairline at rest, filled when pressed (a 1px downward shift), struck when disabled (opacity 0.4), a bracket ring on focus (2px accent outline, 2px offset; inputs take an accent inset hairline). Never glow.

## Shapes

Small, hard-edged, archival. Controls are 5px radius, panels and cards 8px, badges 3px, meters and bars 1px. Status and live marks are small squares (7px with 1.5px radius), never circles: a solid square is measured, an open square derived, a dotted underline estimated, a struck line unavailable. Open storage cards switch to a dashed border. A 22px by 3px label tab in the category colour sits on the top edge of each storage record, like an index tab. Icons are drawn with a single 1.6px square-capped stroke on a 16px box.

## Components

### Buttons
- **Shape:** 5px radius, 32px high (28px small), 14px side padding.
- **Primary:** flat accent fill with paper-ink text, semibold; only one per decision. Hover mixes toward paper (80% accent). Pressed shifts 1px down.
- **Quiet:** raised fill, ink text. **Outline:** line-strong border, ink border on hover. **Ghost:** dim text, raised on hover.
- **Danger:** transparent with a 70% alarm border and alarm text at rest, tinted on hover. The icon-button variant `.icon-btn.danger` is marked the same way at rest. Force actions are visibly different from graceful ones before any hover.
- **Disabled:** opacity 0.4.

### Badges
- 3px radius, 1px border at about 35% of the tone, 10% tone fill, small text. Tones: neutral, ok, warn, alarm, info (teal), accent. Attribution is shown as a badge: Confirmed (ok), Name only (warn), Started by it and Project folder (neutral, inferred), each with a tooltip stating the evidence.

### Cards / Containers
- **Panel:** 8px radius, panel fill, 1px line border, optional header row with heading left and actions right over a 70%-line rule. 
- **Record card (app card, dev card, storage card):** panel fill; hover or focus-within lifts 3 to 4px, strengthens the border and reveals details in place. Opened, it turns to card stock (the pulled record).
- **Meter:** 4px high, raised track, 1px radius, channel-coloured fill.

### Inputs / Fields
- 5px radius, raised fill, faint placeholder. Focus replaces the outline with an accent inset hairline plus 1px outer ring. Checkboxes use the accent.

### Navigation
- **Rail:** drawer fronts, each with a 8px section-coloured square tab, the label and a live readout. The current drawer is pulled out 6px and turns to card stock; others shift 4px and show a hairline on hover. Opens on hover or focus-within after a short delay; text fades in after the width. Footer shows a live square mark and the update interval or "Preview data".
- **Tabs (segmented):** a deep tray with a hairline; the selected tab is a pulled card at weight 650.

### Dialogs and Toasts
- Modal `dialog`, 8px radius, line-strong border, backdrop `rgb(6 8 9 / 0.74)`, pops 8px up over 240ms. Destructive confirmations can require typed text; the confirm button stays disabled until it matches. Toasts are raised boards with a status square, bottom right, polite live region.

### The Pulled Record (signature)
- Selecting or opening a record slides it toward the viewer and turns it to card stock with dark ink, with an accession line (PID and start time, or path) in mono. Neighbours stay slate.

### Motion
- One easing (`cubic-bezier(0.16, 1, 0.3, 1)`), three durations: 140ms, 240ms, 460ms. Page entry slides in 14px once, with the title set across by a clip reveal; it never replays on data updates. `data-motion="reduced"` collapses all animation and transition durations. The live mark does not pulse. The only looping animation is the indeterminate search sweep for work of unknown length.

## Do's and Don'ts

### Do:
- **Do** give every reading a provenance mark; render an estimate with the dotted underline (`.is-estimate`) and never show unavailable data as 0.
- **Do** use the fixed channel inks for CPU, memory, GPU, disk and network wherever they appear, including charts and the 3D scenes.
- **Do** keep the accent for focus and the one primary action only.
- **Do** mark force and destructive actions in alarm colour at rest, separate from graceful close.
- **Do** build record variants by redefining tokens on the element so the pulled record re-inks itself.
- **Do** keep text in Schibsted Grotesk and identity numbers, paths and ports in JetBrains Mono.
- **Do** keep a visible 2px accent focus ring on every keyboard stop.

### Don't:
- **Don't** use gradients, glow, glass panels or blur on any surface, including the 3D scenes.
- **Don't** colour anything red, green or amber unless it states a condition.
- **Don't** apply `tabular-nums` globally.
- **Don't** add a shadow to a resting surface or pulse, bounce or loop decorative motion.
- **Don't** use circles for status marks; use the small square.
- **Don't** hard-code a colour inside a component that can be pulled to card stock; use the tokens.
- **Don't** add a section's identity colour as a fill; it appears only as a label tab, mark or hairline.
