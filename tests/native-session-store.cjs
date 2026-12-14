'use strict'
/**
 * The Host's session services, from whichever packages the DSH under test has.
 *
 * DSH 0.3.0 moved the store implementation to `@deepseek-ai/dsh-session-store`
 * (`dsh-session` keeps only its type) and made the projection registry inject a
 * `sessionData` service. Its persisted implementation keeps events in memory when
 * no `sessionPersistence` is mounted, which is what a test wants. Older releases
 * export the store from `dsh-session` and have no `sessionData`.
 * `dsh` is a test's loader, resolving from the DSH under test.
 */
const MISSING = new Set(['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'])

async function optional(dsh, name) {
  try { return await dsh(name) } catch (error) {
    if (MISSING.has(error.code)) return null
    throw error
  }
}

/** Mount the store (and, where the Host has one, session data) on `ctx`. */
async function installSessionServices(ctx, dsh) {
  const store = await optional(dsh, 'dsh-session-store')
  const { SessionStore } = store && typeof store.SessionStore === 'function' ? store : await dsh('dsh-session')
  new SessionStore(ctx)
  const data = await optional(dsh, 'dsh-session-data-persisted')
  if (data && typeof data.PersistedSessionDataService === 'function') new data.PersistedSessionDataService(ctx)
}

/**
 * Create a live Session with `{meta, seed}`. Before 0.3.0 the store created it
 * in one call; 0.3.0 creates the data first, then prepares, enters and
 * announces a Session over it, as the Host does.
 */
// 0.3.0 Sessions keep their data private; forking needs it.
const dataOf = new WeakMap()

function publish(ctx, data) {
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  dataOf.set(session, data)
  return session
}

async function createSession(ctx, id, options = {}) {
  if (typeof ctx.sessions.create === 'function') return ctx.sessions.create(id, options)
  return publish(ctx, await ctx.sessionData.create(id, options.meta, options.seed === undefined ? {} : { seed: options.seed }))
}

/** Fork `session` at `at` (default: its last event) into `childId`, closing an open turn as the Host does. */
async function forkSession(ctx, session, at, childId) {
  if (typeof ctx.sessions.fork === 'function') return ctx.sessions.fork(session, at, childId)
  const data = dataOf.get(session)
  if (!data) throw new Error('forkSession needs a session made by createSession')
  const events = session.snapshotEvents()
  return publish(ctx, await data.fork(childId, { at: at === undefined ? events[events.length - 1].seq : at }))
}

/** Whether the projection registry still exposes 0.2.x checkpoints (0.3.0 persists through its projection cache). */
function hasCheckpoints(ctx) {
  return typeof ctx.sessionProjections.checkpoint === 'function'
}

module.exports = { installSessionServices, createSession, forkSession, hasCheckpoints }
