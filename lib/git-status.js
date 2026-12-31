'use strict'
/** Git workspace status through the Host subprocess service (local or SSH-routed). */
import { existsSync, statSync } from 'node:fs'
import { join, dirname, resolve, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { sanitizeCwd } from './config.js'
import { createTtlMap } from './ttl-map.js'

async function resolveExecutable(subprocess, name, fallbacks) {
  if (subprocess === undefined) return null
  try {
    return await subprocess.resolveExecutable(name)
  } catch (e) { /* fall through */ }
  for (const p of fallbacks) {
    try {
      return await subprocess.resolveExecutable(p)
    } catch (e) { /* try next */ }
    if (existsSync(p)) return p
  }
  return null
}

async function runCollect(subprocess, argv, cwd, maxBytes, timeoutMs, signal) {
  const controller = timeoutMs !== undefined && timeoutMs > 0 ? new AbortController() : null
  const timer = controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    signal?.throwIfAborted()
    const handle = subprocess.spawn({
      argv,
      cwd,
      // Failures are told apart by Git's wording, which follows the user's locale.
      env: { LC_ALL: 'C' },
      stdio: {
        stdin: 'ignore',
        stdout: { collect: true, maxBytes },
        stderr: { collect: true, maxBytes: 65536 },
      },
      graceMs: 500,
      signal: signal && controller ? AbortSignal.any([signal, controller.signal]) : signal || controller?.signal,
    })
    const outcome = await handle.done
    signal?.throwIfAborted()
    const collected = handle.collected.stdout?.readFrom(0)
    if (collected?.lossy) throw new Error('git-output-too-large')
    const stdout = collected?.text || ''
    const stderr = handle.collected.stderr ? handle.collected.stderr.readFrom(0).text : ''
    // 超时信号触发的终止：以 aborted 标记返回给调用方分类，避免浏览器端超时后宿主进程仍占用资源。
    const aborted = controller !== null && controller.signal.aborted && (outcome.exitCode !== 0 || outcome.signal !== null)
    return { exitCode: outcome.exitCode, signal: outcome.signal, stdout, stderr, aborted }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

function parseNumstat(stdout) {
  let added = 0
  let deleted = 0
  for (const line of String(stdout || '').split('\n')) {
    if (!line) continue
    const fields = line.split('\t')
    if (fields.length < 3) continue
    if (/^\d+$/.test(fields[0])) added += Number(fields[0])
    if (/^\d+$/.test(fields[1])) deleted += Number(fields[1])
  }
  return { added, deleted }
}

function emptyGitStatus() {
  return {
    branch: '',
    ahead: 0,
    behind: 0,
    counts: { staged: 0, unstaged: 0, untracked: 0, conflict: 0 },
    files: [],
    fileEntries: [],
  }
}

function addGitStatusEntry(result, xy, path, kind) {
  const x = String(xy || '.')[0] || '.'
  const y = String(xy || '.')[1] || '.'
  const isConflict = kind === 'unmerged' || x === 'U' || y === 'U' ||
      (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
  if (kind === 'untracked') {
    result.counts.untracked += 1
  } else if (isConflict) {
    result.counts.conflict += 1
  } else {
    if (x !== '.') result.counts.staged += 1
    if (y !== '.') result.counts.unstaged += 1
  }
  const filePath = String(path || '')
  if (result.files.length < 50) result.files.push(filePath)
  if (result.fileEntries.length < 50) {
    const entryKind = kind === 'untracked' ? 'untracked'
      : isConflict ? 'conflict'
        : x !== '.' && y !== '.' ? 'both'
          : x !== '.' ? 'staged'
            : 'unstaged'
    result.fileEntries.push({
      path: filePath,
      kind: entryKind,
      xy: kind === 'untracked' ? '??' : x + y,
    })
  }
}

// Porcelain v2 records are NUL-delimited. This keeps filenames containing
// spaces, arrows, quotes, and newlines out of the status protocol parser.
function parseGitStatusV2(stdout) {
  const result = emptyGitStatus()
  const records = String(stdout || '').split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record) continue
    if (record.startsWith('# ')) {
      const space = record.indexOf(' ', 2)
      const key = space === -1 ? record.slice(2) : record.slice(2, space)
      const value = space === -1 ? '' : record.slice(space + 1)
      if (key === 'branch.head') result.branch = value
      else if (key === 'branch.ab') {
        const ahead = value.match(/\+(\d+)/)
        const behind = value.match(/-(\d+)/)
        if (ahead) result.ahead = Number(ahead[1]) || 0
        if (behind) result.behind = Number(behind[1]) || 0
      } else if (key === 'branch.oid' && value === '(initial)') {
        result.noCommits = true
        if (!result.branch) result.branch = '(initial)'
      }
      continue
    }
    const type = record[0]
    if (type === '?') {
      addGitStatusEntry(result, '..', record.slice(2), 'untracked')
      continue
    }
    const parts = record.split(' ')
    if (type === '1' && parts.length >= 9) {
      addGitStatusEntry(result, parts[1], parts.slice(8).join(' '), 'ordinary')
      continue
    }
    if (type === '2' && parts.length >= 10) {
      // The destination is inline; the original path is the following NUL record.
      if (i + 1 < records.length && records[i + 1] !== '') i += 1
      addGitStatusEntry(result, parts[1], parts.slice(9).join(' '), 'rename')
      continue
    }
    if (type === 'u' && parts.length > 10) addGitStatusEntry(result, parts[1], parts.slice(10).join(' '), 'unmerged')
  }
  return result
}

function candidateGitDirs(value) {
  let path = String(value || '').trim()
  if (!path) return []
  if (path.startsWith('~/')) path = join(homedir(), path.slice(2))
  if (!isAbsolute(path) || path.length > 1024 || path.indexOf('\0') !== -1) return []
  const out = []
  let current = resolve(path)
  while (current && current !== dirname(current)) {
    if (existsSync(current)) {
      try {
        if (statSync(current).isDirectory()) out.push(current)
        else out.push(dirname(current))
        break
      } catch (e) { /* continue to the nearest existing parent */ }
    }
    current = dirname(current)
  }
  if (out.length === 0 && existsSync(current)) out.push(current)
  return out
}

function remoteCandidateGitDirs(value, bridge, workspace) {
  const normalized = sanitizeCwd(value)
  if (!normalized) return []
  const out = []
  let current = normalized
  while (current) {
    const mapping = bridge.mapLocalPath(current)
    if (!mapping || mapping.anchorPath !== workspace.anchorPath || mapping.target.transport !== 'ssh' ||
        mapping.target.alias !== workspace.target.alias) break
    out.push(current)
    if (current === workspace.anchorPath) break
    const parent = dirname(current)
    if (!parent || parent === current) break
    current = parent
  }
  return out
}

function gitCommand(execution, cwd, args) {
  args = ['--no-optional-locks', '-c', 'core.fsmonitor=false'].concat(args)
  if (execution.remote) return runCollect(execution.subprocess, [execution.gitPath].concat(args), cwd, execution.maxBytes, execution.timeoutMs, execution.signal)
  return runCollect(execution.subprocess, [execution.gitPath, '-C', cwd].concat(args), '/', execution.maxBytes, execution.timeoutMs, execution.signal)
}

function pathWithinAnchor(path, anchorPath) {
  return path === anchorPath || path.startsWith(anchorPath.endsWith('/') ? anchorPath : anchorPath + '/')
}

// The stable code for a failed Git command, or null when it only means "no repository
// here". Being outside a repository is normal; anything else is worth telling the user.
function gitFailureCode(result) {
  if (result.aborted) return 'git-timeout'
  const text = String(result.stderr || '')
  if (result.exitCode === 127 || /command not found/i.test(text)) return 'git-not-found'
  if (/safe\.directory/i.test(text)) return 'git-unsafe-repo'
  return /not a git repository/i.test(text) ? null : 'git-failed'
}

// Git also says "not a repository" when `.git/HEAD` is damaged. A `.git` entry on the
// way up tells that apart. A remote workspace has no cheap way to look, so there the
// same message keeps meaning no repository.
// A `.git` entry alone is not enough: a stray empty `.git` directory above the
// directory (common in home folders) makes Git say "not a repository" while it is
// not a damaged repository either. A worktree pointer is a file; a real gitdir still
// holds at least one of these entries.
const GIT_DIR_MARKERS = ['HEAD', 'config', 'objects', 'refs']
function hasGitEntry(dir) {
  for (let current = dir; ; current = dirname(current)) {
    const entry = join(current, '.git')
    if (existsSync(entry)) {
      try {
        if (!statSync(entry).isDirectory()) return true
        if (GIT_DIR_MARKERS.some(name => existsSync(join(entry, name)))) return true
      } catch (e) { return true }
    }
    if (current === dirname(current)) return false
  }
}

async function resolveGitRepo(subprocess, cwd, gitPath, bridge, workspace, signal) {
  if (subprocess === undefined) throw new Error('git-failed')
  const remote = bridge !== undefined && workspace !== undefined
  // The current cwd is authoritative; never infer a different repo from history.
  const dirs = remote ? remoteCandidateGitDirs(cwd, bridge, workspace) : candidateGitDirs(cwd)
  for (const candidate of dirs.slice(0, 32)) {
    signal?.throwIfAborted()
    const result = await gitCommand({ subprocess, gitPath, remote, maxBytes: 8192, timeoutMs: 5000, signal }, candidate, ['rev-parse', '--show-toplevel'])
    if (result.aborted || result.exitCode !== 0) {
      const code = gitFailureCode(result)
      if (code) throw new Error(code)
      if (!remote && hasGitEntry(candidate)) throw new Error('git-failed')
      // `git rev-parse --show-toplevel` already walked all ancestor directories;
      // retrying every parent over SSH only multiplies failed round trips.
      return null
    }
    const root = String(result.stdout || '').trim().split(/\r?\n/)[0]
    if (!root || !isAbsolute(root)) continue
    if (!remote) return resolve(root)
    const localRoot = bridge.mapRemotePath({ ...workspace, remotePath: root })
    if (!localRoot || !pathWithinAnchor(resolve(localRoot), resolve(workspace.anchorPath))) throw new Error('git-failed')
    return resolve(localRoot)
  }
  return null
}

// A full status that overflows its output limit still costs the whole run, and the
// status runs after every step, so remember the overflow until the lookups expire.
async function readGitStatus(execution, repoRoot, lookups, rootKey) {
  const key = 'untracked-overflow\0' + rootKey
  const args = ['status', '--porcelain=v2', '-z', '--branch']
  const withoutUntracked = async () => {
    try {
      return { result: await gitCommand(execution, repoRoot, args.concat('--untracked-files=no')), untrackedUnknown: true }
    } catch (error) {
      throw error?.message === 'git-output-too-large' ? new Error('git-too-many-files') : error
    }
  }
  if (lookups?.get(key)) return withoutUntracked()
  try {
    return { result: await gitCommand(execution, repoRoot, args), untrackedUnknown: false }
  } catch (error) {
    if (error?.message !== 'git-output-too-large') throw error
    lookups?.set(key, true)
    return withoutUntracked()
  }
}

// Repository roots and the git path rarely change, while status runs after every
// step and each spawn is a round trip over SSH. Only found roots are kept, so a
// new `git init` is seen at once; a repository nested into a cached one waits for
// the TTL or a manual refresh, which clears this. A root that stops working is
// dropped and resolved again.
function createGitLookups({ ttlMs = 60000, limit = 32, now = Date.now } = {}) {
  return createTtlMap({ ttlMs, limit, now })
}

async function fetchGitStatus(subprocess, cwd, sshBridge, parentSignal, lookups) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('git-timeout')), 7000)
  const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal
  try {
    const result = await collectGitStatus(subprocess, cwd, sshBridge, signal, lookups)
    parentSignal?.throwIfAborted()
    return result
  } finally { clearTimeout(timer) }
}
async function collectGitStatus(subprocess, cwd, sshBridge, signal, lookups) {
  if (cwd !== null && cwd !== undefined && cwd !== '') {
    if (typeof cwd !== 'string' || Buffer.byteLength(cwd, 'utf8') > 1024 || cwd.indexOf('\0') !== -1) {
      throw new Error('git-invalid-cwd')
    }
  }
  const normalizedCwd = cwd ? sanitizeCwd(cwd) : ''
  if (cwd && !normalizedCwd) throw new Error('git-invalid-cwd')
  let workspace
  if (sshBridge && normalizedCwd) workspace = sshBridge.mapLocalPath(normalizedCwd)
  const remote = workspace !== undefined
  const gitSubprocess = remote ? sshBridge.subprocess() : subprocess
  let gitPath = remote ? 'git' : lookups?.get('git-path')
  if (!gitPath) {
    gitPath = await resolveExecutable(gitSubprocess, 'git', ['/usr/bin/git', '/usr/local/bin/git'])
    if (!gitPath) throw new Error('git-not-found')
    lookups?.set('git-path', gitPath)
  }
  const rootKey = (remote ? workspace.target.alias : 'local') + '\0' + normalizedCwd
  const cachedRoot = lookups?.get(rootKey)
  const repoRoot = cachedRoot || await resolveGitRepo(gitSubprocess, normalizedCwd || null, gitPath, remote ? sshBridge : undefined, workspace, signal)
  if (!repoRoot) return { isRepo: false }
  if (!cachedRoot) lookups?.set(rootKey, repoRoot)
  const execution = { subprocess: gitSubprocess, gitPath, remote, maxBytes: 262144, timeoutMs: 7000, signal }
  // Status runs after every step. Counting lines against HEAD beside it makes
  // one round trip over SSH instead of two; a repository with no commit asks
  // again with --cached, which is rare. Both commands take no locks.
  const headStatsController = new AbortController()
  try {
    const headStatsSignal = signal ? AbortSignal.any([signal, headStatsController.signal]) : headStatsController.signal
    const headLineStats = fetchGitLineStats({ ...execution, signal: headStatsSignal }, repoRoot, false)
    headLineStats.catch(() => {})
    const { result: statusResult, untrackedUnknown } = await readGitStatus(execution, repoRoot, lookups, rootKey)
    if (statusResult.exitCode !== 0 && cachedRoot && !statusResult.aborted) {
      headStatsController.abort()
      lookups.delete(rootKey)
      lookups.delete('untracked-overflow\0' + rootKey)
      return collectGitStatus(subprocess, cwd, sshBridge, signal, lookups)
    }
    if (statusResult.exitCode !== 0) {
      headStatsController.abort()
      const code = gitFailureCode(statusResult)
      if (code) throw new Error(code)
      return { isRepo: false }
    }
    const { noCommits, ...parsedStatus } = parseGitStatusV2(statusResult.stdout)
    if (noCommits) headStatsController.abort()
    // Binary files report '-' and are excluded from line totals; untracked files have
    // no Git diff yet, so they remain represented by the untracked count.
    let lineStats = null, lineStatsError = null
    try { lineStats = await (noCommits ? fetchGitLineStats(execution, repoRoot, true) : headLineStats) }
    catch { lineStatsError = 'line-stats-unavailable' }
    // repoRoot is the local anchor path (needed for sidebar/file links); the UI labels
    // SSH repos by host + remote path instead of the opaque anchor directory name.
    let remoteRepo
    if (remote) {
      const mapping = sshBridge.mapLocalPath(repoRoot)
      if (mapping && mapping.target && mapping.target.alias) remoteRepo = { host: mapping.target.alias, root: mapping.remotePath }
    }
    return {
      isRepo: true,
      repoRoot,
      ...(remoteRepo ? { remote: remoteRepo } : {}),
      ...parsedStatus,
      ...(untrackedUnknown ? { untrackedUnknown } : {}),
      lineStats,
      ...(lineStatsError ? { lineStatsError } : {}),
    }
  } finally {
    headStatsController.abort()
  }
}

// Everything uncommitted against HEAD, as one round trip. A repository with no
// commit has no HEAD to compare with, so only what is staged can be counted.
async function fetchGitLineStats(execution, cwd, noCommits) {
  const result = await gitCommand(execution, cwd, ['diff', noCommits ? '--cached' : 'HEAD', '--numstat', '--no-ext-diff'])
  if (result.exitCode !== 0) {
    if (result.aborted) throw new Error('git numstat 超时（7s）')
    throw new Error('git numstat 失败 ' + String(result.stderr || '').slice(0, 160))
  }
  return parseNumstat(result.stdout)
}

export { parseNumstat, parseGitStatusV2, resolveGitRepo, fetchGitStatus, createGitLookups }
