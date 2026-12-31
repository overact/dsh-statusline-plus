'use strict'
/** Claude subscription quota: Magpie, then CPA, then the Claude Code login file. */
import { readAllCredentials } from './cpa-credentials.js'
import { fetchQuotaJson, providerErrorCode } from './quota-http.js'
import { readClaudeLogin } from './quota-login-files.js'
import { magpieTier, pickMagpieSubscription } from './quota-magpie.js'
import { quotaPinOf, readInOrder } from './quota-order.js'
import { quotaWindow, secondsUntil } from './quota-window.js'

const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const CLAUDE_WINDOWS = [
  ['five_hour', '5h', 300], ['seven_day', '7d', 10080],
  ['seven_day_opus', 'Opus 7d', 10080], ['seven_day_sonnet', 'Sonnet 7d', 10080],
]

/** Pure: `utilization` is already a used percentage (0–100). Absent is not 0%. */
function parseClaudeUsage(json, now) {
  const windows = []
  for (const [field, label, minutes] of CLAUDE_WINDOWS) {
    const bucket = json && json[field]
    const used = bucket && typeof bucket.utilization === 'number' && Number.isFinite(bucket.utilization) ? bucket.utilization : null
    if (used === null) continue
    windows.push(quotaWindow({ label, minutes }, used, secondsUntil(bucket.resets_at, now)))
  }
  return windows.length ? windows : null
}

async function readClaudeUsage(token, signal, dispatcher) {
  const { status, json } = await fetchQuotaJson(CLAUDE_USAGE_URL, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'anthropic-beta': 'oauth-2025-04-20' },
    redirect: 'manual',
    source: 'claude', dispatcher, signal, timeoutMs: 15000,
  })
  if (status !== 200) throw new Error(providerErrorCode(status))
  const now = Date.now()
  const windows = parseClaudeUsage(json, now)
  if (!windows) throw new Error('invalid-response')
  return { style: 'windows', label: 'Claude', windows, chipWindows: 2, fetchedAt: now }
}

function fetchClaudeQuota(config, signal, dispatcher) {
  return readInOrder([
    magpieTier(config, pickMagpieSubscription(['claude', 'claude-code', 'anthropic']), signal, dispatcher),
    { id: 'cpa', read: async () => {
      const token = readAllCredentials('claude')[0]?.access_token
      if (!token) throw new Error('no-credential')
      return readClaudeUsage(token, signal, dispatcher)
    } },
    { id: 'official', read: async () => readClaudeUsage(readClaudeLogin(), signal, dispatcher) },
  ], quotaPinOf(config, 'claude'), signal)
}

export { parseClaudeUsage, fetchClaudeQuota }
