# Release notes

## 0.2.11

**DSH 0.4.0-rc.2 compatibility, quota & host hardening, and UI lifecycle fixes.** Tested on DSH 0.4.0-rc.2 (`cordis@4.3.0`, `@earendil-works/pi-ai@1.12.0`).

- **DSH 0.4.0-rc.2 compatibility:** `activeSessionCount` distinguishes `origin === 'subagent'` from `side`/`rewind` top-level sessions when falling back to `agents.list()`, subagent activity rows fall back to `child.name` (`subagent/catalog` v3), and DSH self-updates forward `DSH_HOME`, proxy, registry and custom CA environment variables to the out-of-process runner.
- **Host core & spend fixes:** isolated `cached-refresh` `clear()` from in-flight refreshes; fixed `host-update` `start()` TTL checks, transient `systemd-run` probe caching, update-log error output and failed-install rollback checks; fixed partial/spaced Node engine ranges in `enginesAllow`; tightened `provider-defaults` credential-ref filtering against `CRED_REF_RE`; fixed `today-spend` merge ordering, SQLite cold-cache keying and cross-midnight assistant filtering; ensured `git-status` aborts orphaned `git diff HEAD` children; hardened `http-route` body draining, `tps` SSE header writes and `session-model` SQLite fallthrough; fixed `pricing-verify` 2-digit discount and table scoping; and added expired-entry sweeping before LRU eviction in `ttl-map`.
- **Quota & transport reliability:** preserved explicit `'timeout'` errors and caller cancellations across `quota-http`, `quota-order`, Magpie, Antigravity and direct providers; awaited host proxy resolution on first non-loopback request; classified Antigravity 5xx as `'network'` with multi-account error priority; tightened Magpie numeric parsing, aggregate window preservation, forced refresh of errored rows and `ENOENT` binary cache reset; added `redirect: 'manual'`, `Object.hasOwn` path traversal guards, `undici` proxy TLS timeouts and dispatcher cleanup; raised `quotaPool` timeout to 25 s; and scoped `deepseek-account` cache/host flags strictly to DeepSeek account routes.
- **Browser UI & performance:** hardened dock drag cleanup on window `pointerup`/`pointercancel` and capture failure; fixed mobile/coarse-pointer touch-target specificity and MCP error/expanded styling; stopped redundant `stepRefresh` aborts; enabled `showDefault` on Codex/Antigravity and prioritized `sub.model` over `sub.provider` in subscription matching; marked 100%-used direct provider windows as exhausted on the model rail; consolidated `focus`/`online` listeners into `modelQuotaStore` with config-change invalidation; moved bottom-bar `.slp-row-break` markers out of React's reconciled children; fixed stale popovers, `ResetNoticeHost` polling races, `useRestartCaps(false)` reset, and `useSettingsForm` dirty-patch draining on failed saves.

## 0.2.10

**DSH 0.4.0-rc.1 compatibility and model catalog cleanup.** Tested on DSH 0.4.0-rc.1 (`cordis@4.3.0`, `@earendil-works/pi-ai@1.12.0`).

- **Worktree badge on 0.4+:** reads the `sessionWorktree` projection first, keeping
  `forgeWorktree` (older Hosts) and the `worktree` creation log as fallbacks.
- **Strict settings validation on 0.3+:** the `internal/config` hook accepts Cordis's
  `(fiber, next)` waterfall shape (DSH 0.3+ `fiber.resolveConfig`) as well as the older
  fiber-as-`this` shape, so `assertRawConfig` runs again before persistence.
- **Associated service keys:** model-catalog fallbacks try `remote:models` /
  `remote:session` before the legacy dotted names.
- **Model catalog audit:** removed the `gemini-4-hydrogen` `FALLBACK` card now that the
  host catalog (pi-ai 1.12.0 on DSH 0.4.0-rc.1) carries it. `qwen3.8-flash-next`,
  `MODEL_ALIASES`, `DEEPSEEK_CARD_FAMILIES` and the DeepSeek `RATES` remain manual because
  they are not in the host catalog or carry CNY peak/off-peak data.
- **Tests:** integration tests now use `fiber.resolveConfig` and also cover the old
  waterfall shape; the client tests cover the worktree projection fallbacks.

## 0.2.9

**Quota pace & Magpie freshness, DSH 0.3 / 0.4 compatibility, and Cost / Git / Settings upgrades.** Tested on DSH 0.3.0-rc.4 and 0.4.0-alpha.1 (`cordis@4.2.2-alpha.3`).

- **Quota pace, time markers & Magpie freshness:** added theme-adaptive elapsed-time vertical markers (`1.5px` `--dsw-alias-label-secondary` with cutout halo) on header and detail window bars, burn-rate pace & projected exhaustion ETA, explicit window durations for Claude, Kimi and Z.ai, Magpie upstream `dataAsOf` capture age and sanitized `readWarning` hints (never exposing raw `readError`), and manual **Refresh** linkage to `magpie quota refresh <provider> --json` on loopback Magpie (single-flight, 14 s timeout, disabled `Refreshing…` feedback). Reset countdowns remain anchored to `fetchedAt`.
- **DSH 0.3 / 0.4 compatibility & proxy support:** routed outbound quota requests through `@deepseek-ai/dsh-http-proxy` (with `EnvHttpProxyAgent` fallback on older Hosts and loopback bypass for Magpie), added SQLite session fallback for `session-model` and `today-spend` (with cold-record pre-filtering on activity timestamps), added non-local execution host & linked worktree indicators, added a `DSH 0.3+` complementary layout preset, added a zero-noise `MCP !N` alert badge (with 5 s focus throttling and abort-on-unmount), and guarded DSH self-updates on `engines.node` with dynamic `package.json#bin` resolution.
- **Cost, Git & Settings UX:** added current-turn spend, direct subagent cost overlay, optional daily budgets, 7-day spend sparkbar (with `AbortController` cleanup), Git changed-files popover with manual refresh, custom provider JSON template export/import, background reset notifications, reset-arm countdown bar, and modular `src/client/*` builds.

## 0.2.8

**Compatibility and update flow.** Tested on DSH 0.3.0-rc.4; DSH self-updates now report their real phases across the Host bounce.

- **DSH 0.3.0-rc.4 compatibility:** reset-alert auto mode reads the model catalog from `remote.models.catalog()` and keeps `remote.session.modelCatalog()` as a fallback for older Hosts. AIHOT reset notices for Codex/ChatGPT, Antigravity and Claude show again after the Host upgrade.
- **Upgrade flow:** the DSH update panel no longer sits on "Stop the service" while the Host is down. The stop is marked done, the install stays active with the offline explanation, and the recovered Host shows the runner's `starting`/`verifying` phases. The panel finishes only after the job is healthy and the new version is verified.
- **Restart button:** the power icon's breathing pulse during reload, restart and update flows is stronger and easier to notice.

## 0.2.7

- The StatusLine settings form is now also shown directly on the Plugins page (Plugins → dsh-statusline-plus) and stays in sync with Settings.
- Colours follow the Host theme tokens on dark and custom themes, including the restart update button and step marks; the TPS tooltip is now one concise line.
- DSH updates no longer drop warnings about official plugin compatibility from the runner output.

## 0.2.6

**Fixes.** The settings page shows the new version right after an in-place update, and the restart button no longer fails an update that already happened. Tested on DSH 0.3.0-rc.1, and CI now runs the tests on the newest DSH release too.

- After an in-place update, the settings title showed the old version until DSH restarted, through page reloads. DSH's hot reload re-evaluates only the files that changed, and 0.2.4 → 0.2.5 changed only the browser half, so the module that reports the running version kept the old number. The version this process swapped in is now reported as running, and the update button recognizes the swap from it instead of falling through to "Installed · Refresh to confirm".
- The restart button's "Update DSH" no longer fails with "Installing the new version failed" after DSH was already updated. The button read the update offer once, at page load, so tabs opened before an update kept offering the installed version, and the restarted DSH refused every request because it had not checked yet. Opening the dialog now checks again and clears a stale badge, DSH checks before refusing, and a refused stale offer says DSH is current and offers a page reload instead of a retry that would be refused again.
- The test suite runs on DSH 0.3.0, which moved the session services the integration tests drive. It passes on 0.2.0-rc.2, 0.2.1-rc.2 and 0.3.0-rc.1, and CI adds a Node 24 job on npm's latest DSH.

## 0.2.5

**Fixes.** The bottom status row lays out correctly on DSH 0.3.0 (including the Windows desktop client): the native context ring sits between the native stats and this plugin's row again, on one centre line, instead of falling to the far right and slightly off-height.

- DSH 0.3.0 wraps every list-slot entry in a `display:contents` `[data-slot-item]`. The selectors that flatten the Host's dock into one row only matched the 0.2 shape (`[data-slot] > .slp-root`), so on 0.3.0 the flattening silently stopped applying. They now match both shapes.
- Another plugin's bottom-row item that renders nothing is hidden again on 0.3.0, instead of keeping an empty place that the row's line budget then had to push out.
- The two-line budget for the native stats and this row now counts the Host's stat pills. They render into the same slot as this row, and the measurement skipped that slot wholesale, so only the ring was counted and two native lines never made the row yield on narrow screens. This affected DSH 0.2.2 as well.

## 0.2.4

- **DSH 0.2.2+ / 0.3.0-alpha compatibility:** Added official pricing namespaces for MiniMax, Xiaomi, Meta and Ant Ling; set `summary: false` and cached views on session projections; filtered subagents in `agents.list()` fallback; added `readEvents()` fallback for live sessions; and fixed prerelease semver checks in `enginesAllow` / `compareVersions`.
- **Update & restart fixes:** Forwarded `profile` on DSH self-updates so profile reconciliation runs, unlocked wedged updates on watchdog failure, and prevented stale update job files from hijacking Reload / Restart flows.
- **Quota & settings fixes:** Separated `deepseek` and `deepseek-account` client cache keys, fixed Reset Alerts `auto` mode selection and switching, kept a rejected settings edit from poisoning later saves, unified popover surfaces, and hardened CPA / Magpie / OpenCode / SSRF edge cases.
- **Performance & UI smoothness:** Made today-spend corpus walks async with per-session subtotal caching, added early-exit frame scanning for `session-model`, stopped redundant SSH `git rev-parse` parent walks, removed per-frame popover `rAF` polling, batched bottom-bar layout reads/writes, and moved the sidebar update pulse animation to the compositor.

## 0.2.3

**Fixes.** A plugin update no longer asks for a page reload, the cost line is only asked for while its panel is visible, and the model picker's wheel bridge survives hot updates. The `session-model` fallback no longer blocks the Host, a quota chip retracts its own reset-notice drawer, and the remaining data routes answer `disabled` when the plugin is switched off.

- A plugin update no longer asks for a page reload. `client-hmr` re-evaluates the browser bundle in place within about a second, so the button reports "Updated" and stops there; a reload is only needed when the DSH release itself changed. Where the Host cannot restart itself (Windows, a terminal launch) the prompt now reads "Reopen DSH to apply" instead of naming an action the reader cannot take from that button.
- Today's cost line is asked for only while its panel is open and the page is visible. It used to poll every 60 seconds from page load, and each poll made the Host walk the session corpus and replay up to 40 touched logs for a line nobody could see; an empty session or a background tab paid the same price. Opening the panel asks at once, closing it stops the poll.
- The model picker's wheel bridge no longer stacks up across hot updates. Its listeners sit on a menu node the Host owns, and the guard against double-binding was a module-level `WeakSet` that `client-hmr` recreated on every reload, so each update added another set to the same scroller and one wheel tick dispatched N synthetic mousemoves. The binding now parks its disposer on the node itself and a reload releases the previous one first.
- Three `today-spend` tests priced `Date.now()`, so they failed for six hours of every weekday — DeepSeek charges double inside its peak windows. They now price against an explicit off-peak schedule, so the expected unit count no longer depends on when the suite runs.
- The deferred hot swap after an in-place update keeps its timer handle, `unref()`s it and clears it on teardown, instead of leaving an unowned 80 ms timer that could drive a disposed context.
- The `session-model` fallback no longer blocks the Host. It used to read up to 8 MB from a session log's tail and decompress up to 128 zstd frames synchronously inside the route — 19 ms measured on a 4.7 MB log, stalling every in-flight SSE write and quota response behind it. The read and the decompression now run off the event loop; a miss costs a few more milliseconds of thread-pool latency (65 ms on the same log) and nothing else waits. The sync decoder stays for its pure-function tests, both apply the same caps, and a test asserts they agree frame for frame.
- Clicking a quota chip now retracts an open reset-notice drawer. Both hang under the same chip, so opening the details panel used to leave the drawer sitting underneath it — two panels overlapping. The drawer runs its own exit animation, and the notice stays marked as shown, so it does not slide out again.
- `session-model` and `peak-schedule` answer `disabled` when the plugin is switched off, like every other data route. They were the two exceptions, so a disabled plugin still read session logs from disk and still refreshed the official price page and the holiday feed.

## 0.2.2

**New.** The cost panel now answers "what has today cost" as well as "what has this session cost", summed across every session whose log was touched since midnight, each request priced at its own timestamp. The built-in rate cards are checked against the official page by number, not only by the wording of the peak rule, so a price cut or a changed discount can no longer pass unnoticed. Settings reports a browser bundle that does not match the host half, or one of our own slot entries that the Host retired. "Fill from DSH" copies a provider's credential reference and address from DSH's own model settings instead of asking for them again. Every quota failure now carries one sentence about what to do.

**UI.** The bottom row's chips explain themselves on hover, in place, instead of through a slow native tooltip. Every popover shares the Host's menu surface, so a tooltip no longer reads as a blue-grey card over a white composer. The model picker's quota rail is readable at 3px, and a missing reading no longer out-shouts a real one. The Subagents chip no longer reappears for children that settled hours ago.

**Fixes.** Today's total no longer includes yesterday for a session that ran past midnight. Session logs written by a current Host (`v4`) are read again, which silently disabled the model fallback. The offline holiday calendar covers 2027 and drops 2025, and the offline rate table no longer duplicates models the host catalogs already price.

## 0.2.1

- DSH 0.2.3-alpha compatibility: registered routes reuse the WebServer's admitted Peer instead of authenticating twice, with a fallback for older Hosts; plain-text 401/403 responses keep their status instead of becoming an invalid response.
- Quota chips name the actual failure (bad response, not found, disabled, sign-in needed, request rejected, cancelled, busy) and keep the raw Host code in the tooltip.
- New subscription reset notices: a drawer anchored to the quota chip, one line per event, linked to AIHOT, with one "Got it". Notices are keyed by subscription and event id, so a later confirmation updates in place and "Got it" suppresses that event in every session on the same origin; the drawer no longer returns during agent steps, closes on a session switch, and shows once per page load.
- Antigravity is `Agy` in the header chip and reset sentences, and estimated reset windows are marked `estimated`.
- Cost estimates resolve models by catalog identity with an OpenRouter fallback, and TPS skips sessions nobody is watching.

## 0.2.0

- The header chip and the model-seat rail now resolve a model to its subscription through one function (`modelQuotaSource`), so the two surfaces cannot disagree, and a switched-off source no longer reads as "subscription not found".
- The context chip no longer prints `1000K` at 999,999 tokens: the unit follows the rounded value.
- The Git request no longer crashes on a browser that has `AbortSignal.timeout` but not `AbortSignal.any`; it keeps the 10-second bound and its own abort signal instead.
- Removed the unused `intervalSec` setting: it was stored, validated and reset but nothing read it since quota refresh moved to steps, focus and manual refresh.
- The model button now carries the subscription's quota while the session is empty: a 3px rail along its bottom edge, tinted per subscription, so a new session shows the quota before the header exists. It disappears once the conversation starts, when the header chip takes over.
- Opening the model picker shows the same rail on every row, one request per subscription however many models share it. A balance source (DeepSeek wallet, OpenRouter credits) shows its amount instead of a ratio; only a low or unavailable balance becomes a full warning stripe. Both are settings, on by default.
- The "subscription not found" header chip now uses the same 13px chip metric as every other chip, and leaves after ten seconds: it stays readable for about eight, fades for the rest, and is then removed instead of sitting in the header forever. A different model starts a fresh ten seconds; reduced-motion users get the removal without the fade.
- A WorkBuddy-style credit pool now leads with its total. When Magpie reports parts plus a total (the total's limit is the sum of its parts, e.g. `Credits` + `Extra credits` = `Total credits`), the chip shows only the total, so spent free credits no longer read as an exhausted subscription while extra credits remain. The parts keep their own numbers in the details panel.

- Model rows now update their highlight when the wheel scrolls the picker under a stationary pointer. The Host sets the active row in `onMouseMove` and gives model rows no `:hover` rule, so the highlight used to stay on the old row until the mouse moved. The label re-dispatches the Host's own `mousemove` for the row under the pointer after a wheel-driven scroll (passive; the wheel is never prevented); a new scrollable fixture in `verify-ui --panel modelbar` fails without the bridge.
- The updater keeps no second DSH version: npm replaces the global package in place, so there is no old version folder to clean. The job/spec are overwritten each run and the update log is truncated at start, so repeated updates do not accumulate state. Rollback still reinstalls the previous version from npm; no local tarball backup is kept.
- Quota chips no longer POST on every agent step. A step now refreshes at most once per cache window (`max(15s, cacheTtlMs)`), an in-flight request coalesces into one trailing refresh, and a source that is failing keeps its retry ladder instead of being retried by every step. This removes the burst of quota requests — and the related re-renders — that made the model picker and header feel sluggish while an agent worked.
- The model picker's quota rows share one cache per subscription and now notify only the rows for the key that changed; `ModelQuotaLabel` is memoized against the Host's streamed-step re-renders, so an agent step no longer repaints every model row. Failed entries keep their 15 s/60 s backoff.
- The DSH update marker is a small green up-arrow badge on the power button instead of a grey dot. It is a child badge with its own success colour, so another footer plugin forcing the button's colour to the grey label token cannot recolour it; the power icon stays grey.
- A DSH update now runs in a transient systemd user service instead of the Host. It stops the unit, installs the pinned version, refreshes the profile dependencies with the new CLI, then starts and verifies the service; failure after the install stops the unit, reinstalls the previous version, reconciles the profile with the old CLI again and starts it, leaving the job `rolled-back` rather than down. `GET restart` reports the running `hostVersion` and the job, and the page accepts success only when the new pid reports the requested version.
- The static "updating" toast is gone. Choosing Update DSH opens a modal progress panel with four real steps (stop, install, reconcile, start), a spinning active marker, a moving indeterminate bar, elapsed time, the log command and a live hint, so a Host that is down for a stretch is visibly still working. A failure or rollback keeps the panel with Retry, Copy log command and Dismiss; the update deadline is 15 minutes.
- A full restart now accepts SIGTERM from the `systemctl` child it queued: systemd stops the unit's whole cgroup, and the old code reported that normal signal as a failed restart. A real non-zero exit still fails.

## 0.1.19

- Header quota and peak details now cap at 380px and wrap long text. On a wide window the peak rule used to run as one ~980px line, and a long quota note could stretch the panel the same way (#2). The sidebar peak popover also keeps its 240px cap instead of being widened to the viewport.
- The bottom row now enters together with the Host's own context meter: in a new session it waits for the first usage sample instead of showing a lone TPS while the model reasons. A Host without the `contextPressure` projection keeps the previous behaviour.
- DeepSeek cost estimates now use one tariff per request: the tariff in effect when its first stream record arrives. A request that starts just before a peak/off-peak switch no longer shows a range; it is estimated at the later tariff, so the figure can differ from the bill by that request's peak/off-peak difference.
- The CTX panel now shows how many requests missed the prompt cache after the "Cache read" row. It counts requests, not tokens, and follows the same session-only scope as the cost estimate.
- Upgrading from the settings page no longer falls back to "Restart to apply" after a successful hot swap. The Host records the version it reconciled, so the next settings visit sees no pending restart even when the module that reads the loaded version was cached.
- DeepSeek cost estimates now recognize the same Flash/Pro card across plan and snapshot spellings (`deepseek-v4-1-flash-1017`, `deepseek-v4p1-flash`, `deepseek-flash-latest`, a later V4.2/V5, and region codes such as `-sg`). Subscription tiers such as `-fast`, `-spot`, `-free` and `:batch` are estimated at the standard card, so the figure is a reference rather than a bill; the older V4 Flash stays unpriced.

- The sidebar button now checks for a new DSH version at most every ten minutes instead of every minute. A failed check is still retried after one minute.
- Other plugins can add their own items to the bottom row by registering a component into the `statusline-plus.dock.item` slot, or replace a built-in item by registering its id. Added items can be dragged, reordered and switched off in Settings like the built-ins, and are tagged there as "Extension" or "Replaced". The guide for plugin authors and their agents is in `docs/extending/README.md`.
- Bottom-row text now uses the same colour as DSH's own context meter beside it, a lighter grey, and brightens on hover or while its details are open. Coloured readings are unchanged.
- Bottom-row components can be reordered by dragging them in place, below the composer. While dragging, the row shows the result: the picked component, faint and outlined, moves into its new place and the others slide aside, and a smaller translucent copy of it stays under the pointer where it was grabbed. A short press still opens a chip as before, Escape cancels a drag, and the settings list follows the new order.
- Hovering a header chip or the sidebar peak dot no longer makes its tooltip blink while a countdown runs, including quota segments with a reset countdown, a chip waiting to retry and the "updated Ns ago" line in quota details. The tooltip keeps the text it opened with until the pointer leaves, and the next hover shows the current countdown and fetch age.
- Verified on DSH 0.2.2-rc.3: the full suite and host integration tests pass, and the settings-schema check reads the bundle's current export spelling.

## 0.1.18

- Clicking a header quota or peak chip on DSH 0.2.2-rc.2 or later no longer makes the chip disappear until reload. That DSH removed the panel-placement helper the details panel relied on; the plugin now places the panel itself, just below the chip, when the helper is missing (#1).

## 0.1.17

0.1.16 was tagged but never published; its changes ship here.

- A reload button in the sidebar footer applies plugin and config changes. It hot-reloads first, so sessions keep running, and restarts the Host only when a change needs it and the Host runs as a systemd user service; the page reloads once plugins and sessions are ready. It replaces the separate `dsh-restart-button` plugin. After a self-update, "Restart to apply" now restarts from the same dialog where possible.
- When a newer DSH is published, the same button glows and its dialog offers "Update DSH": it installs DSH with `npm install -g` and restarts. Offered only when the Host runs from a user-writable global npm install under a systemd user service; elsewhere nothing changes.
- Claude Code and Codex subagents now show a real state and duration. They have no child session, so the panel used to read them as "Status unknown · Mode unknown" forever and the chip stayed at `0/N · ?N` after every run finished. A new parent-session fold reads the child's discovery and settlement records, so a running child counts as running, a finished one as stopped with its elapsed time, and the chip disappears once the last child settles.
- The Git chip no longer dims on every background refresh. Only a click shows progress, so an agent turn no longer makes the chip flicker; a momentarily unresolved directory also keeps the last answer instead of blanking the chip.
- A directory below a stray empty `.git` folder no longer shows `⎇ ?`. Git reports "not a repository" there, so the chip hides; a repository Git really cannot read still shows the retryable `⎇ ?`.

## 0.1.15

- The Git chip now appears together with the context and cost chips after the first message settles, instead of sitting alone while the first reply streams.
- The Git chip follows the session's current working directory, including a `working_directory` change or a worktree, instead of staying on the workspace it started in.
- DeepSeek V4.1 Flash routes using a dated snapshot id (`deepseek-v4-1-flash-1017` or `deepseek-v4.1-flash-1017`) are now priced; unlisted variants stay unknown.
- The interface follows the Host's language setting through its locale service. Chinese and English dictionaries are registered there, a language switch repaints the plugin, and a missing key falls back to English. DSH still does not translate the plugin's text; other languages currently read English.

## 0.1.14

- **Updating to this version on DeepSeek Harness Desktop:** use the plugin market if you can. The update button in 0.1.13 and earlier still runs the old installer, which can fail on Windows. The fix below applies from this version on.
- The Git chip no longer disappears when Git cannot read a repository. It shows `⎇ ?` with the reason in its tooltip, and clicking it retries; a directory outside any repository still shows nothing. A repository refused by `safe.directory` or with a damaged `.git/HEAD` is no longer mistaken for no repository.
- A repository with too many untracked files keeps its branch, counts and line totals, and shows `??` for the untracked count.
- The update button on DeepSeek Harness Desktop now installs with the app's own pnpm. It no longer downloads pnpm through `npx`, which failed on Windows with "upgrade failed". With no installer available, it shows the `dsh plugin` command to run instead.
- After an install that needs a restart, the settings header keeps saying "Restart to apply" until you restart. It no longer offers the version you just installed.
- A live update that takes longer than 8 seconds now shows "Installed · Refresh to confirm" instead of wrongly asking for a restart.
- When the latest version needs a newer DSH, the settings header says which version it needs instead of showing nothing.

## 0.1.13

- Quota works without Magpie or CPA. Every subscription now reads in one order: your choice for that subscription (default none), then Magpie, CPA and similar tools, then the official tool's login file. Codex reads `~/.codex/auth.json`, Claude reads `~/.claude/.credentials.json`, and Antigravity reads its CLI token. Login files are only read: an expired token is reported, never refreshed or written back.
- Claude subscriptions are supported (`showClaudeQuota`).
- Everything your Magpie lists gets a chip, including subscriptions the plugin has no reader for.
- Settings can pin the source per subscription (`quotaSources`). This replaces the old `quotaSource` setting, which is now ignored: if you had set it, choose the source again in Settings.
- The Antigravity request no longer presents another client's identity. The service may then omit the Gemini group, and the panel says so.
- The subscription panel opens in a portal, so the DSH header no longer clips it. Chips fold by available width, and the panel footer names the source and the update time.
- Git line counts now compare against HEAD, using one `git diff` instead of two. A line both staged and edited counts once instead of twice. A repository with no commit yet counts its staged lines.
- The Git status fallback for porcelain v1 and the unused `/statusline/api/config` route are removed.
- Less background work: one refresh of several chips is one Magpie request, Git reuses the repository root for 60 seconds, a closed chip's clock ticks every 30 seconds, and TPS updates are coalesced to 200ms.
- All subscriptions share one result shape (`lib/quota-window.js`) and one chip component. Visible differences: Codex panels say "5 hours" instead of "5h", the Codex account address is no longer sent to the browser, and a Magpie Antigravity account reporting only one window of a pair reads as "unknown" instead of "available".

## 0.1.12

- The update button installs through the running host's own CLI (`dsh plugin --profile <name> add <pkg>@<version>`) before falling back to `pnpm` or `npx`. A desktop build carries its package manager inside DSH and has no `pnpm` on PATH, so the previous command could not run there at all.
- Fixed the installer command line: its first argument was the `add` verb rather than the executable, so every install failed with a spawn error instead of reaching a package manager.
- When no installer can start, the button now shows the exact `dsh plugin` command to run instead of a generic hint.

## 0.1.11

- The update button installs on one click. The previous two-step confirm was friction on an action that names its target and can be retried, and the release page already told you what 0.1.10 would do.
- A finished install is applied to the running profile instead of waiting for a restart: the Host calls the same HMR reconciliation the plugin manager uses, the page notices the new copy through an instance id, and the button reads "Updated · Refresh". A profile without HMR still falls back to "Restart to apply", so the two profiles no longer behave the same.

## 0.1.10

- Every hover and state change now runs on one motion ladder (70ms press, 120ms hover/state, 180ms panel) instead of snapping, and buttons press with a 2% scale. Radius, opacity and border steps collapsed to a small ladder: buttons and inputs 8px, panels 10px; dim text 0.6, disabled 0.4.
- Panels and tooltips drop the hard 1px border and the fixed black double shadow for a hairline ring plus a diffuse shadow that follows the theme. The tooltip waits 300ms and fades in, and the settings page paints skeleton rows while the form loads.
- The cost breakdown uses the theme accent plus neutral steps instead of four hard-coded hues, so input, cache and output stay distinguishable in light and dark themes.
- The settings page offers a self-update button when the registry publishes a newer version: the tooltip shows the installed and latest versions, the first click arms it and the second installs it, and it hides itself when there is nothing to install. The check reads npm directly (one request a minute at most, cached on the Host), skips a linked development checkout, and never offers a version the running DSH would refuse. The install is an in-place `pnpm add` overlay, so the button ends on "restart to apply" instead of unloading the plugin mid-request.

## 0.1.9

- Settings edits auto-save again on current DSH: the write precondition no longer requires the config form's removed `mode` field, so the Host accepts writes instead of the panel failing with "Settings are not writable on this connection". A successful save shows its "Saved" time in green.
- The header peak indicator reads "Peak" / "Off-peak" (峰 / 谷 in Chinese) without the "rate" suffix. The switch countdown remains a separate setting.

## 0.1.8

- A model's header quota chip no longer switches to another subscription kind. If the model's own subscription has no usable data (`no-credential`, `auth`, `invalid-response`, `not-found`), the chip shows "Subscription not found" and keeps the short reason in the tooltip; a Gemini model can no longer display Codex quota. Transient failures still retry the same subscription.
- Antigravity quota reads the local Magpie gateway with an 8-second deadline instead of 2.5 seconds. The first Antigravity read after a Magpie restart renews three accounts and can take over 3 seconds; the old deadline timed out, fell through to the stale CPA mirror and surfaced its `auth` failure as a missing subscription.
- In `quotaSource=auto`, a transient Magpie failure is no longer replaced by the CPA mirror's `auth` error. The retryable failure is kept so the chip recovers by itself when the gateway catches up.
- Session projections register through an awaitable handle when the host provides one (DSH 0.2.2+), while 0.2.1's synchronous disposer stays supported. Registration is awaited before the statusline routes serve data, and the handle is released with the plugin scope.

## 0.1.7

- Quota fetchers now read the local Magpie gateway (`GET http://127.0.0.1:3425/v1/magpie/quotas`) when it is reachable, and fall back to the CPA files otherwise. Antigravity maps Magpie's `Gemini · 5 hours / 7 days` and `Claude & GPT · 5 hours / 7 days` windows; Codex maps Magpie's `5 hours / 7 days` windows to primary/secondary. A new `quotaSource` setting (`auto` | `magpie` | `cpa`, default `auto`) pins one source for deployments that run both gateways or only CPA; an explicitly selected `codexAccount` / `antigravityAccount` keeps `auto` on CPA for that provider. `MAGPIE_GATEWAY_URL` overrides the default loopback address.
- The header quota chip now resolves the subscription from the model ID namespace first (`antigravity/...`, `codex/...`, `opencode/...`) and the provider name second. When that subscription has no usable data (`no-credential`, `auth`, `invalid-response`, `not-found`), it tries the other enabled subscription kinds before showing "Subscription not found" instead of hiding the chip. A new `quotaShowAll` switch (default off) shows every enabled subscription chip side by side for gateways where model names do not identify the subscription.

## 0.1.6

- Antigravity quota now identifies as the Antigravity Hub client when it asks Google for the subscription summary. Google keys that response on the caller's `User-Agent`: the previous bare `antigravity` identity was treated as a legacy client and returned only the Claude/GPT group, so an account that uses Gemini looked like an untouched pool frozen at 100% remaining (or 0% used). The Hub identity returns both groups, including measured Gemini five-hour and weekly windows. Each CPA account is still read independently and keeps its own priority and status.
- Kimi Code keeps the more-consumed reading when the `usages` ratio pools and the legacy `usage`/`limits` counts describe the same window. The ratio pools can lag an exhausted quota (upstream reports `used_ratio: 0` while requests already fail with 403); a pair is matched by cadence and reset time, and the higher used percentage wins instead of claiming untouched quota.

## 0.1.5

- Show the balance of DSH's signed-in DeepSeek account (`deepseek-account`) in the header. The source now matches that billing provider and reads topped-up plus granted wallets through the Host `deepseekAccount` service, so no `DEEPSEEK_API_KEY` is needed. API-key models (`deepseek`, `deepseek-official`) keep using `/user/balance`, and the two balances never share a cache entry. A signed-out account reports "DeepSeek account not signed in"; the DeepSeek peak indicator now recognises the account provider too. Older stored profiles that still list only the previous `providerExact` aliases keep working through a client-side fallback.
- Quota responses now carry the Host response time, and the browser converts `fetchedAt` into its own clock. A Host clock that is seconds or minutes ahead no longer freezes the details age at 0s until the clocks catch up; cached responses keep their real age, and an absent or absurd timestamp hides the label instead of showing "Update time unknown". Opening details no longer forces a refresh: the footer shows the last successful fetch age and ticks once per second, while the explicit Refresh button still forces a query. The same behaviour applies to every quota source.
- Gift credit in a balance chip reads `¥51.43+3.23` (no repeated currency symbol), zero gift credit is omitted, and a zero-balance currency wallet is hidden when another wallet is funded.
- Match reference prices by the model ID after gateway/provider namespaces, including Magpie's `workbuddy-ai/deepseek-v4.1-flash`. Apply the same rule to the offline DeepSeek fallback and invalidate old session checkpoints so they are repriced. Routing IDs, display names and actual account billing are unchanged; unknown model versions remain unpriced.

## 0.1.4

- Declare DSH compatibility by lower bound only: `engines.dsh` and the `@deepseek-ai/dsh-home-paths` peer are now `>=0.2.0-rc.2`. DSH skips a plugin at startup when its declared range excludes the running version, so the old `<0.3.0-0` cap would have disabled the status line on the first 0.3.0 build. DSH evaluates the range with prereleases included, so 0.2.1 and later alpha/rc builds match without the extra `||` clause.
- Tested on DSH 0.2.1-rc.2; CI still runs the suite on 0.2.0-rc.2, the oldest supported version.
- No runtime behaviour changes from v0.1.3.

## 0.1.3

- Accept DSH 0.2.1 prereleases (alpha, rc) in the declared compatibility and `dsh-home-paths` peer range. The old `>=0.2.0-rc.2 <0.3.0-0` silently excluded them under npm's prerelease rule; the range now adds `|| >=0.2.1-alpha.1 <0.3.0-0`.
- Test against DSH 0.2.1-rc.1 by default, and keep a CI run on 0.2.0-rc.2, the oldest supported version.

## 0.1.2

Each release now also carries a version-free `dsh-statusline-plus.tgz`, so `releases/latest/download/dsh-statusline-plus.tgz` always installs the newest release; versioned assets remain for pinned installs.

- Visual pass: every panel shares one shell (10px radius, hairline border, a softer two-layer shadow, 10×12px inset, 12px body and 13px titles) and a quicker ease-out entrance. Quota reset times are no longer amber; CTX keeps its green / amber / red pressure colour. Progress tracks are visible on light and dark surfaces.
- DSH 0.2.1 renders the native activity and usage pills straight into the composer dock with their own 8px inline padding, which doubled the spacing (32px) beside the shared 16px gap. The pills' inline padding is dropped while this row is present, so every item is 16px apart.
- TPS stays out of the bottom row until the session has a real reading, instead of showing `TPS —` before the native components appear.
- Cost details show the average spend per hour over the session's request span (first dispatch to latest reply, at least five minutes). Context details show how many times this session was compacted, once it has been.
- Details panels are shorter: the context estimate note moves behind an ⓘ next to the title, the tool timing note stays in the trigger tooltip only, and the cache-write row is hidden when the provider reports none. The session-metrics fold marker is bumped so checkpoints refold with the new span and compaction fields.

- Internal: the Host side is split from one 2,300-line `lib/index.js` into focused modules (settings, Git state, session log, one module per quota source, shared HTTP deadlines and route guards); dead code and duplicated helpers removed. Wire formats, settings keys and the UI are unchanged.
- Token-speed tracking returns immediately per streamed chunk when it is turned off (the default).
- `npm run check` syntax-checks every `lib/` and `scripts/` file instead of a hand-kept list.

- Antigravity: summaries that carry only the Claude/GPT group (no Gemini group, seen since 2026-10) now show its 5-hour and weekly windows in the chip, the details and account availability, instead of `Antigravity ?`. A single group reads plainly as "5 hours / this week"; the "third-party" qualifier appears only beside a Gemini group; a summary with only the weekly window no longer reads as an invalid response. A chip with no usable window says "unknown" rather than "?".
- Antigravity: account order follows the priority CPA writes as a string (`"100"`), instead of collapsing every account to priority 0.
- Click CTX for context details: occupancy bar and percentage, remaining room, and the session's uncached input / cache read / cache write / output tokens with the input cache-hit rate (from the Host's `tokenUsage` projection; hidden when the Host does not provide it).
- Give every quota chip one state: loading, fresh, stale (last good data), retrying with a live countdown and attempt number, exhausted (click to retry), or error with a short reason (auth failed, not set up, choose account). Error chips are no longer dimmed like loading chips, loading chips say "Loading quota…", and quota details state the failure and the next step.
- An expired quota cache now reads as a normal age ("Updated 2m ago"); only a failed refresh shows the warning colour and "Refresh failed".
- Long quota and tool lists scroll inside their panels with an edge fade, keeping the title and footer in place. Escape from inside a panel returns focus to its trigger; reduced-motion preferences disable panel animations and transitions.
- Give quota requests a plugin-owned HTTP connection pool with a 5-second address-attempt window, without changing Host defaults. Update quotas as soon as a query succeeds; the window does not delay refreshes. Release the pool when the plugin unloads.
- Allow Codex quota requests up to 15 seconds overall so a slower connection can still complete TLS and return usage.
- Resume exhausted quota recovery when the visible page regains focus; keep the three-retry limit and successful data, and explain network failures and exhausted retries in quota chips.
- Retry transient quota failures at most three times, with backoff and offline/online recovery. Preserve successful data while retrying; credential and invalid-response errors do not retry.
- Measure the input area's width for narrow-screen suppression, including sidebar resizes; hide only this plugin's bottom components and keep native statistics available.
- Log quota transport failures with elapsed time and allowlisted connection codes, without URLs, credentials or exception text.
- Report Host-refused settings resets as failures, preserving the accepted preferences.
- Apply the Host's Connection admission checks to all standalone plugin routes, including browser authentication and the Host/Origin fence.
- A changed or unreadable official peak-rule sentence is now a warning, not an invalidation: it no longer decides whether a message is priced, so pricing and the peak indicator stop disagreeing on that axis. Only a weekday inside a peak window in a year with no calendar stays unknown. Before this, an affected message was left unpriced while the indicator still showed a definite peak or off-peak state.
- Bump the session-metrics fold marker so checkpoints persisted under the old rule-invalidation policy refold instead of serving their old unpriced totals.
- Release the settings listener with the plugin scope, like every other listener and route, so repeated Harness reloads never leave a duplicate handler.

## 0.1.1

- Include the bundle patch in the public source checkout. The 0.1.0 tarball already contains it; use 0.1.1 for a source-tag installation.
- Check declared distribution entry files in CI before publishing.

## 0.1.0

First public release. Earlier private snapshots used a separate development version sequence.

- Account quota and balance panels for DeepSeek, Kimi, Z.ai, Codex, OpenCode, OpenRouter and Antigravity.
- Integrated DeepSeek peak/off-peak indicator and holiday calendar.
- Offline public API reference costs from the Host's model catalog, with Input/Cache/Output tokens, amounts and shares.
- Compact Subagents details with model and reasoning effort; finished/total progress, fade and expiry.
- Git state, context consumption, native tool activity and streaming speed.
- Native settings, component ordering and preview; bounded caches and visible-page timers.

Compatible manifest range: DSH `>=0.2.0-rc.2 <0.3.0-0`. Verified runtime: `0.2.0-rc.2`.
