# Cost estimate

Shows an estimate of this session's cost at the model vendor's public API prices, with an
OpenRouter reference for models the vendor does not price. Its panel breaks it down into
input, cache and output, with an hourly average and coverage notes.

**It is a reference, not a bill.** Subscriptions, gateways and local deployments use the
same reference prices, and the view states `billingVerified: false`. Keep that framing in
any wording.

## Code

`createSessionMetricsProjection`, `quoteUsage` in
`lib/session-metrics.js`; `loadPricingCatalog`, `pricingModelId`, `pricingModelIdentity`,
`pricingModelAlias`, `quoteCatalogUsage`, `FALLBACK` and `REFERENCE_PROVIDER` in
`lib/model-pricing.js`; `CostRow`, `subagentCostSummary`, `budgetProgress`, `estimateCost`,
`costPerHour`, `costReasons`, `costBreakdownTables` in `lib/client.js`
(`src/client/80-bottom-bar.js`). Settings: `showCost`, `dailyBudgetCny`, `dailyBudgetUsd`.

## How a price is chosen

The model identity selects the card, whatever the route provider, gateway prefix or display
name. Two catalogs are indexed by identity:

- **official** — the vendor namespaces in `OFFICIAL_PROVIDERS` (OpenAI, Anthropic, Google,
  Z.ai, Moonshot, DeepSeek, xAI, Mistral, MiniMax, Xiaomi, Meta and Ant Ling). A vendor
  namespace is trusted for its own models only: a model whose vendor is known and different
  (Mistral listing GLM or DeepSeek, Bedrock listing Claude) is skipped, because that card is
  a channel price.
- **openrouter** — a resale reference for models without a first-party card.

Every other pi-ai namespace (cloud marketplaces, coding plans, token plans) is a channel
price and is never indexed.

Resolution order:

1. Official card, when the vendor prices the model.
2. `openrouter` reference, when the vendor publishes no card for it.
3. `FALLBACK` for models both catalogs lack. An offline table, never an online query; each
   entry records `kind` (`official` or `reference`), `asOf` and `url`. It holds models an
   older bundled catalog can lack: today `gemini-4-hydrogen` (official card) and
   `qwen3.8-flash-next` (OpenRouter reference). The engine range starts at `dsh 0.2.0-rc.2`,
   so the newest pi-ai snapshot is not the only one in use — a model the *newest* snapshot
   prices still needs a card for the hosts behind it, and this table is only consulted after
   both catalogs decline. Whether an entry has become fully redundant is a judgement about
   which hosts are still in use, not something a test can decide. Adding a model means adding
   one entry with its source and date, never a guess, and never editing the bundled catalog,
   which belongs to the Host.
4. `RATES` for DeepSeek, by peak and off-peak tariff, in CNY.

An unrecognized model stays unpriced. When the vendor lists the model with an all-zero
placeholder, the answer is unknown, not a resale price: a vendor listing without a price is
still a verdict.

`pricingModelIdentity` only does mechanical cleanup: the route prefix after the final `/`,
Bedrock's `<region>.<vendor>.` prefix and `-v1:0` revision suffix, `_`/`:` separators and the
fireworks `v4p1` spelling. It never drops a trailing qualifier, so `:batch` keeps its own
identity and a non-DeepSeek variant is priced only by its own card; the explicit DeepSeek
family rule below is the one place that folds qualifiers.

`MODEL_ALIASES` keeps the verified non-DeepSeek aliases, and `pricingModelAlias` folds
DeepSeek's plan and snapshot spellings to the vendor card: `deepseek-v4.1-flash`,
`deepseek-v4-1-flash-1017`, `deepseek-v4p1-flash`, `deepseek-v4.1-flash-sg`,
`deepseek-flash-latest` and a later `deepseek-v4.2-flash`/`deepseek-v5-flash` all use
`deepseek-flash`; `deepseek-v4-pro`, `deepseek-v4.1-pro` and `deepseek-pro-latest` use
`deepseek-v4-pro`. Every DeepSeek trailing qualifier is ignored, including tiers such as
`-fast`, `-spot`, `-free`, `:batch`, `-vision` and `-exp`; those can cost 2x or 0.7x, so the
result stays a reference estimate rather than a bill.

The version stays in the identity. V4 Flash (no minor) is the previous generation at a lower
price, so the version gate keeps it out of the V4.1 Flash card; it is not collapsed into
`deepseek-flash`, and therefore still reaches its own V4 card in the reference catalog.

Local and self-hosted routes are not special-cased: the model identity decides the price, so
a `llamacpp/...` route is estimated the same way and marked with the source it used.

## Scope

Only this session's own requests count: no child sessions, no inherited fork history
(`event.seq < inheritedEventCount`) and no extra fees.

## Rules

- **Money is integers.** Amounts are stored in 1e-8 units, so no floating-point error
  accumulates in the fold. USD and CNY stay separate and are never converted.
- **Billing instant.** The first compact stream record fixes the tariff for the whole
  request: a request dispatched just before a peak/off-peak switch and answered after it is
  priced at the tariff in effect when the stream starts, so one request always gets one
  amount. Quotes, totals and the view therefore carry a single amount per currency
  (`units`, `cnyUnits`/`usdUnits`, `amountCny`/`amountUsd`); there is no min/max range.
  The hourly span still starts at `step/start` or `llm/retry-started`. No generated
  content is inspected.
- **Unknown stays unknown.** Each unpriced message records a reason, and the panel lists
  them. A reason added to `quoteUsage` also needs a label in `costReasons`. A vendor
  namespace that lists a model with an all-zero placeholder counts as unknown, not as
  permission to use a resale card.
- **One ladder, labelled.** Every quote names its `source` (`official`, `openrouter`,
  `fallback`, `fallback-reference`) and its `vendor` (the model owner, not the channel), the
  fold counts both separately, and the panel's priced count lists the vendors in parentheses
  while the ⓘ details keep the per-source lines. `vendorNames` maps `openai`, `anthropic`,
  `google`, `zai`, `moonshotai`, `deepseek`, `xai`, `mistral`, `qwen`, `minimax`, `xiaomi`,
  `meta`, `ant-ling` and `openrouter`. Amounts from different sources are never merged into
  one "official" figure.
- **Current turn & direct subagents.** `statuslineMetrics` (`stateVersion` 19) exposes a
  `current` turn aggregate alongside `session`, shown inside the cost panel when the current
  turn has priced messages. `subagentCostSummary` also reads direct children from
  `subagentCatalog` and `projectionsBySession[id].values.statuslineMetrics.session` to show
  an overlay line (`+ N subagents ... (total ...)`), keeping the primary session total
  separate.
- **No cache-write guess.** The DeepSeek card has no cache-creation rate, so a request with
  cache writes stays unpriced rather than being priced as a read.
- **Coverage start.** `RATES` applies from `PRICING_AS_OF`, a verified snapshot date rather
  than a historical effective date. A request whose first stream record predates it reads
  `historical-price-unknown`.
- **Stable calendar.** The fold uses the peak snapshot taken at `apply()`, so a refresh
  during a run cannot change money already folded. A different snapshot at the next load
  changes `stateVersion`, and sessions refold once. See [peak hours](../peak-hours.md).
- **Short spans.** The hourly average needs at least 5 minutes of request span, because
  shorter ones swing too much.
- **Breakdown shares.** `costBreakdownTables` computes the Input / Cache / Output
  percentage shares with `largestRemainderPct` so the share column sums to 100 %.

## When prices change

`stateVersion` is a hash of a hand-written number, the catalog revision and the peak
snapshot, so new catalog or calendar data refolds by itself. The hash does not see `RATES`,
`FALLBACK`, the fold's code, the DeepSeek alias rules or the source labels. After changing
those, raise the hand-written number in `createSessionMetricsProjection` and say why in its
comment, or native checkpoints keep the old semantics.

Update the as-of date with the table. `viewSchema` pins `PRICING_AS_OF`, and the preview
sample in `LayoutPreview` carries the date too.

## Today's total

The chip and the panel price **this session**. "What has today cost" cannot come from
the same projection: it keeps no day bucket, and adding one would invalidate every
stored row on the next start.

So the Host answers it separately, in `lib/today-spend.js`, through
`GET /statusline/api/today-spend` (with optional `?days=1..7`):

- Only logs touched since local midnight (or the start of the `days` window) are read. A
  session's log is append-only, so a file untouched inside the window holds no event from
  it. The corpus here has a few such files, not a thousand. A file that *was* touched still
  holds every earlier day, so the filter is applied twice: the file by mtime, and each event
  by its own timestamp. A session that ran past midnight must not carry yesterday's spend
  into today — that was a real defect, worth $3.35 against $2.26 on one machine.
- When `sessionQuery.filterSessions` is available (SQLite / live-only persistence),
  `todaySpend` supplements its disk scan with returned sessions while skipping untouched
  disk-backed JSONL sessions via `knownDiskIds` (collected during the same directory scan
  with zero extra syscalls).
- The route scan still walks the whole log even though billing starts at midnight: a
  `request/header` older than the window still describes the first request after it, and
  a retry before midnight must not become "unpriced" because its header fell outside.
- Each log is replayed by the Host (`sessionQuery.readSession`), not by a decoder of
  ours, and the fork prefix (`inheritedEventCount`) is skipped: a fork is not charged
  for yesterday's events a second time.
- Each request is priced at **its own** timestamp, with the tariff in force then, and a
  retry (`assistant/attempt` with no message for the same step) is charged once.
- An unpriceable request is counted as unpriced (shown on the line), an unreadable log as
  skipped (tooltip only), and the figure is a lower bound exactly when either exists.
- Both id forms are tried: a session's directory is named `session-<id>`, and the Host's
  corpus keys some of them with that prefix and some without. The lookup tries the on-disk
  directory spelling (`dirName`) first, falls back to the alternate form, and checks
  `Array.isArray(candidate.events)`. `observedAtOf` falls back from `chunk.time` to compact
  `chunk.time0`, and `routeOf` requires both `provider` and `model` to be non-empty strings.

The line reads `Today ¥1.23 · 3 sessions · (1 unpriced)` and is hidden when nothing could be
counted: a confident `¥0.00` for a day with unknown models would be a lie.

It stays **one line**, and the split is deliberate: a count (`1 unpriced`) is short enough
to read without hovering, while the prose that explains it — unread sessions, "the total is
a lower bound" — is the line's `title`. A wrapped second line costs more panel height than
that sentence is worth. `data-complete="false"` marks the incomplete case for tests.

- Limit: at most 40 logs per refresh, found via an async corpus walk (`touchedLogsAsync`,
  concurrency 8) and replayed with bounded concurrency (4). Unchanged logs are cached per
  session in `sessionCache` (keyed by `(file, mtime, bytes, start)`, capped at
  `SESSION_CACHE_LIMIT = 128`, cleared on dispose), behind `createCachedRefresh` (60 s TTL,
  single-flighted), so two tabs never walk the same files and completed earlier sessions
  are not re-replayed every minute.
- **Asked only while the panel is open and the page is visible.** The figure is one line
  inside that panel, and a refresh walks the session corpus and replays the touched logs,
  so a poll that runs with the panel shut spends that work on a line nobody can read. The
  effect is gated on the panel's own open state and on `usePageVisible`; opening the panel
  asks immediately for `GET /statusline/api/today-spend?days=7`, and closing it clears the
  interval. It used to poll every 60 s from mount for the whole life of the page, including
  empty sessions and background tabs.
- **7-day trend sparkbar.** When `days=2..7` is passed, the response adds `history[]`
  (`{ date, cnyUnits, usdUnits, counted }`) ordered oldest to today while top-level
  figures remain today's. The panel draws a compact bar sparkline (`.slp-cost-spark`) when
  at least two days exist and any day has non-zero spend, highlighting today's bar.
- **Daily budget soft indicator.** `dailyBudgetCny` and `dailyBudgetUsd` (`0` = disabled)
  drive `budgetProgress` progress bars inside the panel, flagging `warn` at `>= 80%` and
  `over` at `>= 100%`. Budgets are soft visual indicators only and never block requests.
- The day boundary is the local midnight of the machine running the Host, which is the
  same machine as the browser for every supported setup.

## Rate verification

The built-in cards are compared to the official page numerically — not only the
wording. A price cut or a changed discount leaves the peak sentence intact, so the
wording check alone would never see it. Results appear in the peak panel, next to the
rule warning, because that is the surface that already reports official-page drift. See
[peak-hours](../peak-hours.md#the-numbers-not-only-the-wording).

Tests: `tests/today-spend.test.js`, `tests/pricing-verify.test.js`.

## Tests

`npm run verify -- --files lib/session-metrics.js --ui cost`.
`tests/session-metrics.test.js`, `tests/model-pricing.test.js`,
`tests/dsh-integration.test.js`.
