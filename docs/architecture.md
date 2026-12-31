# Architecture

The package is one dual-face Cordis row, `statusline-plus`, declared in
`cordis.patch.yml`. The host half (`lib/index.js`) serves routes and registers session
projections. The browser half (`lib/client.js`) is loaded through `dsh.client` in
`package.json` and renders into Host slots.

## Module map

`lib/index.js` holds only `apply()`, routes, listeners and pools.

| Area | Modules |
| --- | --- |
| Settings | `config.js` |
| Quota | `quota-order.js`, `quota-window.js`, `quota-magpie.js`, `quota-codex.js`, `quota-antigravity.js`, `quota-claude.js`, `quota-providers.js`, `provider-presets.js`, `quota-deepseek-account.js`, `quota-login-files.js`, `cpa-credentials.js`, `quota-http.js`, `quota-transport.js` |
| Git | `git-status.js` |
| Session | `session-log.js`, `session-metrics.js`, `model-pricing.js`, `tool-activity.js`, `subagent-activity.js`, `session-fold.js` (shared fold invariants), `tps.js`, `session-records.js` (shared session-id spelling and stream usage record) |
| Peak | `peak-schedule.js` |
| Reset notices | `reset-feed.js` |
| Update | `update.js` |
| Reload / restart, DSH update | `restart.js`, `host-update.js`, `host-update-runner.js` |
| Shared | `request-pool.js`, `http-route.js`, `ttl-map.js`, `json-store.js`, `cached-refresh.js` |

`src/client/*` holds 11 ordered part files (`00-dock-layout.js` through `90-settings.js`).
`scripts/build-client.mjs` (`npm run build:client`) concatenates them in order inside the
module-loader wrapper to produce the shipped `lib/client.js`; `npm run check` runs
`scripts/build-client.mjs --check` to keep the built bundle in sync. Find a component by
searching `src/client/` (or `lib/client.js`) for its name; the feature pages name the ones
they own.

Two tables are the single source for the data that used to be copied around:
`SUBSCRIPTIONS` in `lib/client.js` (labels, tint, settings switch, model/provider
match, reset coverage and aliases), and `RESTART_PHASES`/`RESTART_ERRORS` (the
probe step, progress step and error sentence for one Host job phase). The
quota cache lifetime and retry delays are `quotaTtlMs`/`quotaRetryMs`; the Host's
bounded caches share `lib/ttl-map.js`, its JSON state files share `lib/json-store.js`,
and its single-flight refresh gates share `lib/cached-refresh.js`. Add a row there
instead of a parallel list.

Three modules sit beside the older ones: `lib/pricing-verify.js` reads the official
rate table numerically (the rule check reads wording) and only ever reports;
`lib/provider-defaults.js` answers what DSH already knows about a provider's connection;
`lib/today-spend.js` sums today's spend across sessions through the Host's replay.

## Browser slots

| Slot | Content |
| --- | --- |
| `conversation.composer.dock` | `StatusPanel`, the bottom row. Declares the child slot `statusline-plus.dock.item` when the Host's slots have `entriesOfSlot`, `subscribe` and `getVersion` |
| `statusline-plus.dock.item` | Owned by this plugin, filled by others: see [extending/README.md](extending/README.md) |
| `conversation.session.header.actions` | `HeaderChip`: quotas and the peak chip |
| `conversation.input.model.label` | `ModelQuotaLabel`: the quota rail on the model button (empty session) and on each picker row |
| `sidebar.footer.action` | `PeakFooterDot`, `RestartFooterButton` |
| `settings.section` | `SettingsPage`, listed in Settings and claimed by the plugin row's Configure control |
| `plugins.bundle.config` | The same `SettingsPage` embedded on the `dsh-statusline-plus` bundle page (key = package name) |

`dsh.client.inject` in `package.json` lists the Host client modules the bundle needs.
The two settings registrations share one `configForms` scope and `configSnapshot`, so an
edit saved in either place updates the other. See [features/settings.md](features/settings.md).

## Routes

All live under `/statusline/api/`.

| Route | Method | Purpose |
| --- | --- | --- |
| `usage` | POST | OpenCode Go quota |
| `codex-quota`, `antigravity-quota`, `claude-quota` | POST | Subscription quota |
| `magpie-quota` | POST | One Magpie subscription by `id`, or all without it |
| `provider-quota` | POST | One `providers[]` entry |
| `session-model` | POST | Provider and model of a session |
| `git` | POST | Git status for a `cwd` |
| `tps` | GET | Server-sent speed events for one session |
| `peak-schedule` | GET | Holiday calendar and official-rule check |
| `reset-notices` | GET | Provider-wide reset notices for `kinds` (AIHOT, 10 min + ETag) |
| `version` | GET, POST | Update check, and install |
| `restart` | GET, POST | Reload/restart capability and progress; start one |
| `wire` | GET | The host/client contract number (constant, no I/O) |
| `provider-defaults` | POST | A route's connection, read from DSH's own model settings |
| `today-spend` | GET | Today's cross-session spend (async corpus walk, per-session cache, single-flight 60 s TTL); optional `?days=1..7` adds `history[]` oldest→today while top-level figures remain today's |
| `mcp-status` | GET | Sanitized unhealthy configured MCP servers from `ctx.mcpManager` (name, state, reason; never `lastError`, URLs, stacks or credentials) |

`session-model` is the only route that decodes a session log, and it does so off the
event loop: `findSessionLogAsync` / `selectSessionLogAsync` locate the log with
`fs/promises.readdir`, plain `.jsonl` reads are capped at `RECENT_SESSION_MAX_OUTPUT_BYTES`,
and `.zstd` logs use `scanSessionTailModel` to read at most 8 MB from the tail and
decompress frames backwards with `zlib.zstdDecompress` (async, through libuv's pool),
stopping as soon as a frame yields a `request/header` model instead of decoding every frame.
`decodeRecentSessionTextAsync` and the sync decoder remain for pure-function tests and
apply the same frame/output caps, including torn last frames, so the route cannot stall SSE
writes, quota responses or session folds while it answers. A cache miss is also rare — the
result is kept for 10 s and a resident session answers from memory before any disk read.

`session-model` and `peak-schedule` answer `{"ok":false,"error":"disabled"}` when
`config.enabled` is false, like every other data route. They were the two exceptions: a
plugin switched off still read session logs off disk and still refreshed the official
price page and the holiday feed.

Named routes bypass the built-in `/api` transport and its authentication. DSH
0.2.3-alpha admits registered WebServer routes itself (their `auth` defaults to
`required`) and passes the admitted Peer as the handler's third argument; `register`
reuses that Peer instead of admitting the same request twice. Older Hosts pass only
`(req, res)`, so the same wrapper falls back to `connection.admit`. Handlers then call
`guardRequest` from `http-route.js`, which checks the method, the same-origin fence for
every method (GET included) and the JSON content type. Quota routes answer HTTP 200 with
`{ ok: false, error }`, and `quotaRoute` turns any error outside its allow-list into
`network`, so raw exception text stays on the Host. A new stable error code must be
added to `ACCOUNT_QUOTA_ERRORS` or `PROVIDER_QUOTA_ERRORS` and to the client's reason
table (`QUOTA_REASON_KEYS`); codes the table does not know fall back to "unavailable"
while their raw value stays in the tooltip. The `git` route has its own list,
`GIT_ERRORS`. All quota error lists (`ACCOUNT_QUOTA_ERRORS`, `PROVIDER_QUOTA_ERRORS` and
`USAGE_QUOTA_ERRORS`) pass `timeout` and `busy` through so pool deadlines and saturation
keep their dedicated labels and advice.

Every quota source makes its request through `fetchQuotaJson` (`quota-http.js`): one
deadline joined with the caller's signal, the logged fetch, and a bounded JSON read that
always reads or releases the body. A new source uses it instead of its own fetch.

Outbound quota fetches select their dispatcher via `selectQuotaDispatcher` in
`lib/quota-transport.js`: loopback hosts (e.g. local Magpie) always bypass proxies;
otherwise it defers to the Host's `@deepseek-ai/dsh-http-proxy` `proxyRouteFor(parsed)`
(DSH 0.3.0+), falling back on older Hosts to one lazily created `EnvHttpProxyAgent` when
`http_proxy`/`https_proxy` is set, and finally to the plugin-owned direct dispatcher.
The Host's shared dispatcher is never destroyed on plugin unload.

## Request pools

`RequestPool` shares in-flight requests, caches results, and aborts a request only when
all its subscribers have gone. Errors are cached for at least 15 s even on `force`, which
is why a manual refresh cannot hammer a failing service.

| Pool | Deadline | Used for |
| --- | --- | --- |
| `quotaPool` | 25 s | Quota results, TTL `max(15000, cacheTtlMs)` (fits Magpie fetch + refresh) |
| `accountPool` | 15 s | One CPA account read |
| `magpiePool` | 10 s | The local Magpie read, TTL 3 s, shared by all chips |
| `gitPool` | 8.5 s | Git status, TTL 1 s |

`settings/document-updated` clears only the pools that the changed keys affect. A new
setting that changes a request's result must join the matching key list there, and the
client's `requestConfigKey` in `useQuotaResource` if it is a quota setting.

## Session projections

`statuslineMetrics` (`session-metrics.js`, `stateVersion` 19, exposing both `current` turn
and `session` aggregates), `statuslineToolActivity` (`tool-activity.js`) and
`statuslineSubagents` (`subagent-activity.js`) are folds over session events, checkpointed
natively by the Host. All three set `wire.summary: false` (they are read only for the open
session, not sidebar list rows) and cache `state.view` so `Object.is` suppresses redundant
wire frames.

- Changing what a fold computes or its state shape requires a `stateVersion` bump, or old
  checkpoints keep the old result. For `statuslineMetrics`, see
  [cost](features/bottom-bar/cost.md#when-prices-change).
- `registerSessionProjection` accepts both registration results: a disposer on DSH 0.2.1
  and an awaitable handle on 0.2.2 and later.

## Host version differences

`engines.dsh` has a floor and no ceiling, so a Host upgrade never disables the plugin.
Code against both sides of a known boundary.

- **Fiber config cells.** Since DSH 0.2.2, `fiber.config` is raw and the volatile cells
  are in `fiber.effectiveConfig`; earlier they are in `fiber.config`.
  `tests/native-settings-fixture.mjs` supports both.
- **Anchored panels.** `@deepseek-ai/dsh-client-ui-primitives` 0.2.2-rc.2 removed
  `useAnchoredPosition` with no public replacement. Calling it threw on click and the
  Host dropped the whole header chip until reload (issue #1). `AnchoredPanel` uses the
  Host hook when it exists and otherwise `useBelowAnchorPosition`, which always opens
  below the anchor and batches `place()` into a single `rAF` driven by `scroll` (ignoring
  unrelated scroll containers), `resize` and `ResizeObserver` on the anchor, panel and
  `anchor.parentElement` (never a continuous `rAF` loop). Feature-detect every primitives
  export used here; `verify-ui --panel responsive` runs the fallback through
  `hostAnchor: false`.
  A fixed surface shrink-wraps to its content up to the viewport, so header details cap
  their own width (380px): a long rule sentence or error note must wrap in a reading
  column, not stretch across the window (issue #2). The cap has to outrank the base
  `.slp-panel` max-width.
- **List-slot entry wrappers.** DSH 0.3.0 wraps every entry of a `list` slot in its own
  `display:contents` `[data-slot-item]`; 0.2.x renders entries straight into the
  `[data-slot]` anchor. `single` and `keyed` slots gain no wrapper. Every slot this plugin
  fills except `conversation.input.model.label` is a list, and so is its own
  `statusline-plus.dock.item`. A selector that walks from the anchor to an entry must match
  both shapes, and DOM code that measures Host content must step into `display:contents`
  wrappers, which have no client rects. Only the bottom row relied on the 0.2 shape; see
  [the bottom row](features/bottom-bar/README.md). `verify-ui --panel responsive` runs both
  shapes through `hostDock`.
- **Session reads and agent counts.** `readLiveSessionModel` reads `session.snapshotEvents()`
  when present and falls back to `session.readEvents(from)` (DSH 0.3.0 `SessionData`).
  `readSessionModel` (`lib/session-log.js`) falls back to `sessionQuery.readSession` when a
  disk log is missing (SQLite-persisted sessions), and `todaySpend` (`lib/today-spend.js`)
  supplements its disk scan with `sessionQuery.filterSessions([])` while skipping untouched
  disk-backed JSONL sessions via `knownDiskIds`.
  `activeSessionCount` (`lib/restart.js`) prefers `agents.roots()` and, when falling back
  to `agents.list()`, excludes `origin === 'subagent'` (keeping `side` and `rewind`
  top-level sessions) and falls back to `delegationDepth > 0 || parentSession` when
  `origin` is absent.
- **DSH 0.3 / 0.4 workspace projections.** The bottom row reads `workingDirectoryHost` from
  the open Session binding (skipping local `git` on non-local execution hosts unless
  `gitCwd` overrides), `sessionWorktree` on 0.4+ / `forgeWorktree` on older Hosts / the
  `worktree` creation log as the linked worktree badge, and unwraps multi-directory
  workspace values via `unwrapWorkspacePath`. `WorkspaceView.path` remains the main folder
  of the default environment in 0.4.
- **DSH 0.4.0 verified.** Tested against `@deepseek-ai/dsh@0.4.0-alpha.1`
  (`cordis@4.2.2-alpha.3`), `@deepseek-ai/dsh@0.4.0-rc.1`, and
  `@deepseek-ai/dsh@0.4.0-rc.2` (`cordis@4.3.0`): the full
  unit and integration suite passes; `dsh-auxiliary-model` keeps task-level auxiliary
  routes outside session `modelSelection` / `request/header`; and
  `plugins.bundle.config` (`PluginDetailShell`), `conversation.input.model.label`
  (alongside the new `teamIcon` slot), `dsh-session-query`, `dsh-http-proxy`, and
  `dsh-mcp-manager` keep compatible contracts. 0.4.0-rc.1 moved the worktree projection to
  `sessionWorktree`, removed `agents.roots()` (the plugin falls back to `agents.list()`),
  changed associated service keys to `remote:models` / `remote:session` (the old dotted
  form remains as a fallback), and calls `internal/config` with the fiber first and no
  `this` (the strict validator accepts both the old and new shapes). 0.4.0-rc.2 updates
  `subagent/catalog` to version 3 with a unique `name` (used as fallback when `label` is
  absent), keeps `parentSession` on `origin: 'side' | 'rewind'` top-level sessions (handled
  by `activeSessionCount`), forwards proxy/`DSH_HOME` env vars to the update runner, and
  preserves explicit quota `timeout` errors in `fetchQuotaJson` / `readInOrder`.
- **Test versions.** `package.json` pins an older DSH devDependency than a developer's
  local `node_modules` may hold, and CI installs without a lockfile. A suite can pass
  locally and fail on the tag, so run the fresh-install check in
  [releasing.md](development/releasing.md). CI runs the suite three times: on the pinned
  version, on the oldest supported one (0.2.0-rc.2), and in its own Node 24 job on npm's
  `latest` DSH, because 0.3.0 needs Node ^24.22.3.
- **Session services in tests.** 0.3.0 moved `SessionStore` to `dsh-session-store`
  (`dsh-session` keeps only the type), made the projection registry inject a `sessionData`
  service, replaced `sessions.create`/`fork` with data creation followed by `prepare`,
  `enter` and `announce`, and dropped the registry's `checkpoint`/`restore` (state now
  persists through its projection cache). `tests/native-session-store.cjs` mounts and
  creates sessions on either shape; the checkpoint assertions run only where the Host has
  checkpoints. The plugin's own code uses none of these.
- **Optional services.** Reach `deepseekAccount`, `hmr` and `clientModules` through
  `ctx.get()` inside `try`, and treat them as possibly absent. `sshRemoteHostBridge` is
  negotiated through `ctx.inject`.

## Lifecycle

Harness HMR can reload the plugin repeatedly. Release every route, listener, pool, cache (`todaySpendRefreshes`, `todaySessionCache`) and
projection through `ctx.effect` or the `disposers` list so no handler is duplicated; if
registering a later projection in `apply()` throws, the already registered ones are rolled
back immediately. Before advising a Host restart, run `npm run dev:runtime`.

`SLP_TEST=1` exposes only the index-local `hotApplyUpdate` as `__test`; other tests
import module internals through `tests/test-api.js` instead of a real Host, except the
integration tests, where `DSH_PACKAGE_DIR` selects an installed runtime.
