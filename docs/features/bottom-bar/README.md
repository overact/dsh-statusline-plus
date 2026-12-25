# Bottom status row

The row beside the composer holds six components, each with its own switch: Git, context,
TPS, cost, subagents and tools. This page covers the row itself. Each component has a page
in this folder.

## Code

| Part | Location in `lib/client.js` |
| --- | --- |
| Mount and narrow check | `StatusPanel` |
| Row, Git refresh | `LiveStatusPanel` |
| Component list and order | `COMPONENTS`, `componentOrder`, `dockComponents` |
| Presets | `layoutPreset`, `matchingPreset` (`balanced`, `native`, `minimal`, `activity`) |
| Zero-noise MCP alert | `McpAlertRow` (rendered outside `COMPONENT_ORDER`) |
| Settings editor | `LayoutEditor`, `LayoutPreview` |
| Drag in the live row | `useDockDrag`, `dockDropTarget`, `.slp-dock-item` |
| Wrap markers | `useWrapMarkers` |

Settings: `componentOrder`, `hideBottomOnNarrow`, and each component's `show*` switch.

## Behavior

- **Wrapping.** All groups sit in one flex row and wrap whole. `useWrapMarkers` sets
  `data-line-start` so separators can follow the actual lines.
- **Empty groups.** A component with no real reading renders nothing rather than a
  placeholder. A failure is different from having nothing to show: Git reports a repository it
  cannot read as `⎇ ?`. See [Git](git.md#errors).
- **Entry timing.** The live row waits for the same first usage sample as the Host's
  `ContextMeter`: a new session knows its context window but has no usage yet, so the row
  stays out instead of showing a lone TPS. A Host without `contextPressure` keeps the row
  ungated.
- **Narrow screens.** With `hideBottomOnNarrow`, the row unmounts at an input width of
  480 px or less, which also stops its client activity. It measures the sibling
  `[data-composer-card]`, because the dock shrinks to its contents and would latch the
  row hidden. `StatusPanel` stores only the threshold boolean `narrow` (`<= 480`) rather
  than pixel width, so continuous resizing does not re-render the dock per pixel. A hidden
  probe survives suppression so a resize can restore the row. Header quotas and native
  stats stay.
- **Two lines for the whole area.** The plugin row and the Host's official stats share one
  two-line budget; the plugin never hides host content. The official area is measured from
  its text line boxes. The Host's stat pills are entries of the same list slot as this row,
  so the measurement steps into the row's ancestors and every `display:contents` wrapper
  (the slot anchor, and on 0.3 each `[data-slot-item]`) instead of skipping the anchor; an
  older version counted only the context ring and never let two native lines hide the row. With two or more official lines the plugin row stands down, so the
  area stays at two lines. With one official line the plugin row gets one line. With no
  official stats it gets two. The plugin row marks groups past its allowance with
  `data-overflow="true"` and removes them from flow, and a zero-height flex break balances a
  lone second-line group when two plugin lines are allowed (if rebalancing would push past
  two lines, the break hides without marking the group overflowed). `useWrapMarkers`
  coalesces `ResizeObserver` callbacks into one `requestAnimationFrame`, batches DOM reads
  before attribute writes, and lazily measures `charAdvance()` only when a child declares
  `data-min-columns > 0`. At ≤480px it also reserves 76px for a direct native `<span>` so a
  one-line official reading can share the plugin's first line.
- **One row with the native ring.** The Host's dock holds the
  `conversation.composer.dock` anchor (native stat pills and this row) and, after it, the
  native context ring. CSS flattens that dock when it contains `.slp-root`, so the order is
  native stats, ring, plugin row, all on one centre line. DSH 0.3.0 wraps every list-slot
  entry in a `display:contents` `[data-slot-item]`; 0.2.x does not. Every selector that
  walks from the anchor to `.slp-root` or a native pill must accept both shapes. A
  direct-child-only selector stops matching on 0.3: the ring then falls to the far right
  and sits off the row's centre line (seen on the Windows desktop client). The plugin's
  own `statusline-plus.dock.item` slot is a list too, so on 0.3 an extension that renders
  `null` leaves an empty `[data-slot-item]`; the hide rule matches that shape, or the empty
  item keeps a flex place and the line budget pushes it out as overflow instead.
- **Git on narrow screens.** At ≤480px the repository path shrinks to 5em and fades its
  right edge; branch and counts keep priority. At ≤360px the path is hidden entirely.
- **Touch targets.** On coarse pointers and ≤480px, small buttons get a 32px minimum and
  row links a 28px minimum; settings check rows are 32px tall.
- **Hidden pages.** Components stop live work through `usePageVisible`.
- **Order.** `componentOrder` drops unknown ids and appends missing built-ins, so a
  component added in a new version appears for users with a saved order. Namespaced
  extension ids (`plugin.item`) are kept even while their plugin is absent, so the place
  survives an uninstall and reinstall; `layoutOrder` appends loaded extensions not yet
  saved. The list is capped at 48 ids; when a new extension would pass it, ids of
  extensions that are not loaded give way, last saved first, so every shown item stays
  movable. Reset clears `hiddenComponents` with the other layout keys.
- **Extension budget.** A registered item may declare `maxCells` (default 24, 0 turns it
  off), `minColumns` and `detail`. The row applies them, because only the row knows how
  much room is left: `maxCells` caps the wrapper width in `ch` with a faded right edge,
  `minColumns` takes the item out of flow (`data-budget="hidden"`) when the dock cannot
  give it that many digit-widths, and `detail` becomes the item's tooltip. One column is
  the measured advance of a digit in the row's own font, not a fixed pixel guess. The
  measurement reads the dock's width, never the row's, so hiding an item cannot change
  the measurement that hid it.
- **Extensions.** Other plugins register into the child slot `statusline-plus.dock.item`
  ([guide](../../extending/README.md)). `useDockExtensions` follows the slot through
  `subscribe`/`getVersion` and reads winners from `entriesOfSlot` only when the slot
  version or language changes; each item renders with `renderSlot(slot, {}, { only: id })`
  inside its `.slp-dock-item`, through a memoized `DockExtensionItem`. The row re-renders
  on every streamed step, and the Host's `renderSlot` is stable per entry and its outlet
  follows the slot itself, so other plugins' items do not re-render with it. Built-ins still render
  directly, since Git needs internal state and the preview needs samples. An extension
  registered under a built-in id replaces that built-in and uses its `show*` switch;
  others hide through `hiddenComponents`. Settings tags them "Extension" or "Replaced",
  and the preview shows a dashed label. The Host wraps the slot output in a
  `display:contents` `span[data-slot]`, so an item is hidden when that anchor is empty
  (the component rendered `null`) or holds only the `[data-slot-error]` crash marker.
  A crashed entry is retired by the Host and leaves `entriesOfSlot`, so it drops out of
  Settings and a crashed replacement gives the place back to the built-in. A label
  function runs outside the Host's entry guard, so `dockExtensionsOf` catches it and
  falls back to the id.
  On a Host without those slot methods no child slot is declared and only built-ins show.
- **Hover peek.** The chips that open a details panel (context, cost, subagents, tools)
  carry their headline in `data-peek`, not in a `title`: a styled, instantly visible
  line above the chip, with no layout change and no panel. The same sentence is the
  chip's accessible name. A native `title` would draw the browser's own tooltip a
  second later on top of it, so these triggers do not have one. The peek is suppressed
  while the chip's panel is open (the panel says more) and while a drag is running, and
  it is not rendered at all without a hover-capable pointer — touch users get the panel
  from the same tap. The Git chip keeps its native `title`: its ≤480px rule clips the
  trigger, which would cut a CSS peek.
- **Text colour.** The row matches the Host's own dock stat (`ContextMeter`): plain
  text is `--dsw-alias-label-tertiary`, and a trigger turns `--dsw-alias-label-secondary`
  on hover or while its panel is open. Coloured readings (Git counts, context and cost
  colours) keep their own colours. `.slp-muted` in the row is a step fainter than
  tertiary so it still reads as muted. The settings preview uses the same colour.
- **Drag in the row.** Each live component sits in a `.slp-dock-item` named by its id;
  the settings preview has no wrappers. A press that moves under 6 px stays a click, so
  chips still open; a drag swallows the click that ends it, and Escape cancels (the `keydown` listener exists only while a drag is live).
  While dragging, the row previews the result: the picked item, faint with a dashed
  outline, takes its new place through CSS `order` and the others slide aside
  (`previewDockOrder`, a 160 ms FLIP animation; none under reduced motion). Hit
  testing uses layout boxes (`dockLayoutBox`), not the moving ones, so a target cannot
  flip mid-slide. A translucent copy (`.slp-dock-ghost`, no pointer events, as wide as
  its content) is scaled to `DOCK_GHOST_SCALE` around the grabbed point, so that point
  stays under the pointer and nothing jumps when the drag starts; it stays within the
  row's height. Outside the row it loses every rule scoped to it, so each element takes
  its original's text longhands (`DOCK_GHOST_TEXT`); the computed `font` shorthand is
  empty once tabular figures are set, so it cannot be copied. (Moving it above-right of the pointer
  was tried and lost the sense of position.) On drop the order is written to
  `componentOrder` and shown at once; the preview's `order` styles stay until React
  renders that order, so nothing jumps. A refused write restores the saved order. The
  settings list follows through the same config. Empty items are `display:none`, and
  `useWrapMarkers` skips them; separators hide while dragging.
- **Zero-noise MCP alert.** `McpAlertRow` sits in the row outside `COMPONENT_ORDER` (not
  draggable and not part of layout presets). When `enabled` and `showMcpAlert` are true and
  the page is visible, it polls `GET /statusline/api/mcp-status` on mount, on window focus,
  and every 60 s. It renders nothing when disabled, unsupported, healthy, or on transient
  fetch errors; when one or more configured MCP servers are unhealthy it shows `MCP !N`,
  opening a popover listing sanitized server names, states, reasons and a Refresh button.
- **Presets** change only bottom components: `balanced`, `native` (`DSH 0.3+`
  complementary: `showGit`, `showCost`, `showTps`, `showActivity` on; `showContext`,
  `showTools` off), `minimal` and `activity`. Any other combination reads as `custom`.

## Preview

`LayoutPreview` builds the row with the same `dockComponents` from local samples. Preview
hooks must stay local: they never acquire a session or a quota resource, so a component
needing a new projection also needs a sample there.

## Adding a component

1. Add it to `COMPONENTS` and `COMPONENT_ORDER`, and a factory to `dockComponents`.
2. Add the `show*` default to `DEFAULT_CONFIG` in `lib/config.js`; the key lists and the
   boolean schema follow from it. Add the key to `RESET_KEYS`.
3. Add a preview sample and locale strings.
4. Add a page in this folder and a row in [the index](../../README.md).

## One floating surface

Every popover here — the hover peek, a details panel, the reset drawer and settings ⓘ
hints (`.slp-hint::after`) — is painted from three variables declared on `.slp-root`:

```
--slp-surface        var(--dsw-specific-menu, var(--dsw-alias-bg-overlay))
--slp-surface-blur   var(--dsw-menu-backdrop-filter, none)
--slp-surface-shadow var(--dsw-elevation-prominent, 0 4px 12px rgba(0,0,0,.08))
```

`--dsw-alias-bg-overlay` is the **neutral bluish overlay scale** (`#e9ecf2` in the light
theme), not a popover surface; the Host paints its own menus with
`--dsw-specific-menu` (`rgba(248,249,250,.94)`) plus a 40px backdrop blur and
`--dsw-elevation-prominent`. Using the overlay token made a tooltip read as a blue-grey
card over a white composer. The variables chain to the Host tokens so a surface rendered
outside `.slp-root` (a portal, a test mount) still resolves the same material.

The UI fixture used to set both tokens to the same white, which hid the difference; it
now carries the real values and `verify-ui --panel cost` asserts the peek is painted with
the menu surface and has a backdrop.

## Theme tokens

Every colour comes from the Host's `--dsw-alias-*` tokens, `color-mix` over them,
`currentColor`, or the menu surface variables above. Nothing paints a literal light/dark
surface or foreground, so the built-in dark theme and custom DSH themes that override the
Host tokens on `body` repaint the row, header chips, sidebar toggles, settings switches
and detail panels together.

- Brand fills take their text from `--dsw-alias-label-primary-foreground` (it flips to
  dark in the dark theme); status fills use `--dsw-alias-label-on-color`. A literal `#fff`
  made the restart dialog's update button invisible when `brand-primary` is near-white.
- Resolve `--dsw-alias-brand-primary` directly where it is used. A `:root` alias such as
  `--slp-accent: var(--dsw-alias-brand-primary)` resolves before the Host's `body` tokens
  are visible and freezes the light fallback, so cost tints and the settings update button
  ignored custom themes.
- Popovers and the reset drawer follow `--dsw-specific-menu`, matching the Host's own
  menus. The restart dialog and toast mount on `body` outside `.slp-root`, so they use
  `--dsw-alias-bg-layer-2` and the Host's elevation/mask tokens.


## Tests

`npm run verify -- --files lib/client.js --ui responsive` covers responsive layout,
in-row dragging (`dock-drag`), the Host dock order, alignment, empty extension items and the native-pill
line budget on the 0.2 and 0.3 slot shapes (`host-dock`), other plugins' items (`dock-extension`: render, crash,
`null`, replace, hide, drag, late and removed registrations) and
resource cleanup. `tests/client-lifecycle.test.js` covers the component logic.
