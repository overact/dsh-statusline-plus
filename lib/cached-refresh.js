'use strict'
/** One async value, cached for a TTL and shared by concurrent readers. */
function createCachedRefresh({ read, ttlMs = 60000, now = Date.now }) {
  const lifetime = typeof ttlMs === 'function' ? ttlMs : () => ttlMs
  let cached = null, pending = null, generation = 0
  return {
    async read({ force = false } = {}) {
      if (!force && cached && now() < cached.until) return cached.value
      if (!pending) {
        const gen = generation
        const work = Promise.resolve().then(read).then(value => {
          if (gen === generation) cached = { value, until: now() + Math.max(0, lifetime(value)) }
          return value
        }).finally(() => { if (gen === generation) pending = null })
        pending = work
      }
      return pending
    },
    peek() { return cached ? cached.value : null },
    clear() { generation++; cached = null; pending = null },
  }
}
export { createCachedRefresh }
