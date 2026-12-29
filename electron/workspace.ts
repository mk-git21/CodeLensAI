import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { diffLines } from 'diff'
import type { Change, Note, Pair, Scope, Task, Workspace } from './types'

export const MAX_FILE_BYTES = 512 * 1024
const MAX_SNAPSHOT_BYTES = 12 * 1024 * 1024
const MAX_FILES = 500
const binary = '二进制文件或非 UTF-8 文本'
const large = '文件超过 512 KiB'
const secret = '可能包含密钥或凭据'
const oversized = '超出本次审查的容量限制'
const unsafe = '不支持该文件路径或链接'
type Entry = { text: string | null; skip?: string }
type Snapshot = Record<string, Entry>
type State = { task: Task; base: string | null; start: Snapshot; end?: Snapshot }

export function isSensitive(file: string): boolean {
  return /(?:^|[\\/])(?:\.git|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.codex|\.netrc|_netrc|\.npmrc|\.pypirc|\.env(?:[.-].*)?|\.git-credentials|\.vault(?:[.-].*)?|id_(?:rsa|ed25519|dsa|ecdsa)(?:\..*)?|(?:.*[._-])?(?:credentials?|secrets?|tokens?|passwords?|private[-_]?keys?|service[-_]?account|auth)(?:[._-].*)?|.*\.(?:pem|pfx|p12|key|jks|keystore|kdbx|ppk|mobileprovision))(?:[\\/]|$)/i.test(file)
}

export function isSensitiveText(text: string): boolean {
  return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[a-zA-Z0-9_]{22,}|AKIA[A-Z0-9]{16})\b|(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|passwd|authorization)["']?\s*[:=]\s*["'](?:Bearer )?[^"'\r\n]{8,}["']/i.test(text)
}

class Excluded extends Error {}

function checkRelative(file: string): string[] {
  const parts = file.split(/[\\/]/)
  if (parts.some(part => !part || /[\x00-\x1f:*?"<>|]|[ .]$|^(?:con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) throw new Excluded(unsafe)
  if (isSensitive(file)) throw new Excluded(secret)
  return parts
}

// Only regular files in the selected worktree. Check each directory, including junctions.
export async function safePath(root: string, file: string): Promise<string> {
  const parts = checkRelative(file)
  let target = path.resolve(root)
  for (const [i, part] of parts.entries()) {
    target = path.join(target, part)
    const info = await lstat(target)
    if (info.isSymbolicLink()) throw new Excluded(unsafe)
    if (i === parts.length - 1) {
      if (!info.isFile() || info.nlink !== 1) throw new Excluded(unsafe)
      if (info.size > MAX_FILE_BYTES) throw new Excluded(large)
    } else if (!info.isDirectory()) throw new Excluded(unsafe)
  }
  if (path.relative(target, await realpath(target))) throw new Excluded(unsafe)
  return target
}

function decode(buffer: Buffer): Entry {
  if (buffer.includes(0)) return { text: null, skip: binary }
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer) }
  catch { return { text: null, skip: binary } }
  if (isSensitiveText(text)) return { text: null, skip: secret }
  return { text: text.replace(/\r\n/g, '\n') }
}

async function current(root: string, file: string): Promise<Entry> {
  try {
    const target = await safePath(root, file)
    const data = await readFile(target)
    return data.length > MAX_FILE_BYTES ? { text: null, skip: large } : decode(data)
  } catch (error) {
    if (error instanceof Excluded) return { text: null, skip: error.message }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: null }
    throw error
  }
}

// Avoid index refresh writes, external diff drivers, text conversions and lazy network fetches.
async function git(root: string, args: string[], input?: string): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key]
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
      { cwd: root, env, windowsHide: true, encoding: 'buffer', maxBuffer: MAX_SNAPSHOT_BYTES * 2 },
      (err, data) => err ? reject(err) : resolve(data))
    child.stdin?.on('error', reject)
    child.stdin?.end(input)
  })
}

async function repo(root: string): Promise<string> {
  const dir = (await git(root, ['rev-parse', '--show-toplevel'])).toString().trimEnd()
  return realpath(dir)
}

async function head(root: string): Promise<string | null> {
  try { return (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).toString().trim() }
  catch (error) {
    if ((error as {code?: number}).code === 1) return null // No first commit yet.
    throw error
  }
}

// A and B are sparse snapshots relative to the same immutable commit. Clean files
// need no local copies. Untracked files are included unless excluded by Git.
async function snapshot(root: string, base: string | null): Promise<Snapshot> {
  const untracked = await git(root, ['ls-files', '-z', '--others', '--exclude-standard'])
  const tracked = await git(root, base
    ? ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--no-renames', '--name-only', '-z', base, '--']
    : ['ls-files', '-z', '--cached'])
  const files = [...new Set((tracked.toString() + untracked.toString()).split('\0').filter(Boolean))]
  const result: Snapshot = Object.create(null)
  let remaining = MAX_SNAPSHOT_BYTES
  for (let i = 0; i < files.length; i += 8) {
    const batch = files.slice(i, i + 8)
    const entries = await Promise.all(batch.map((file, k) => i + k < MAX_FILES && remaining > 0
      ? current(root, file) : { text: null, skip: oversized }))
    entries.forEach((entry, k) => {
      const size = Buffer.byteLength(entry.text ?? '')
      if (size > remaining) result[batch[k]] = { text: null, skip: oversized }
      else {
        result[batch[k]] = entry
        remaining -= size
      }
    })
  }
  return result
}

// Read just the required historical blobs, checking sizes before requesting contents.
async function originals(root: string, base: string | null, files: string[]): Promise<Snapshot> {
  const result: Snapshot = Object.create(null)
  if (!base || !files.length) return result
  const request = files.map(file => base + ':' + file + '\n').join('')
  const metadata = (await git(root, ['cat-file', '--batch-check'], request)).toString().split('\n')
  const pending: { file: string; hash: string; size: number }[] = []
  let remaining = MAX_SNAPSHOT_BYTES
  files.forEach((file, i) => {
    const [hash, type, bytes] = metadata[i].split(' ')
    const size = Number(bytes)
    if (metadata[i].endsWith(' missing')) return
    if (type !== 'blob' || !Number.isSafeInteger(size)) result[file] = { text: null, skip: unsafe }
    else if (size > MAX_FILE_BYTES) result[file] = { text: null, skip: large }
    else if (size > remaining) result[file] = { text: null, skip: oversized }
    else {
      remaining -= size
      pending.push({ file, hash, size })
    }
  })
  if (!pending.length) return result
  const blobs = await git(root, ['cat-file', '--batch'], pending.map(o => o.hash + '\n').join(''))
  let cursor = 0
  for (const { file, hash, size } of pending) {
    const eol = blobs.indexOf(10, cursor)
    if (eol < 0 || blobs.toString('ascii', cursor, eol) !== hash + ' blob ' + size) throw new Error('无法读取 Git 历史内容')
    cursor = eol + 1
    result[file] = decode(blobs.subarray(cursor, cursor + size))
    cursor += size + 1
  }
  return result
}

export function statePath(root: string): string {
  const store = process.env.CODELENS_DATA_DIR || path.join(process.env.LOCALAPPDATA || homedir(), 'CodeLensAI')
  const key = createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')
  return path.join(store, 'tasks', key + '.json')
}

async function load(root: string): Promise<State | undefined> {
  try { return JSON.parse(await readFile(statePath(root), 'utf8')) as State }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function update(root: string, action: (prev: State | undefined) => Promise<State | undefined>): Promise<Task | undefined> {
  const file = statePath(root)
  await mkdir(path.dirname(file), { recursive: true })
  const lock = await open(file + '.lock', 'wx')
  try {
    const state = await action(await load(root))
    if (state) {
      const tmp = file + '.tmp'
      await writeFile(tmp, JSON.stringify(state), 'utf8')
      await rename(tmp, file)
    } else await unlink(file)
    return state?.task
  } finally {
    await lock.close()
    await unlink(file + '.lock')
  }
}

export async function begin(root: string, title: string): Promise<Task> {
  root = await repo(root)
  if (!title.trim() || isSensitiveText(title)) throw new Error('请填写不含凭据的任务目标')
  return (await update(root, async prev => {
    if (prev && !prev.end) throw new Error('该仓库已有进行中的任务，请先结束或取消')
    const base = await head(root)
    const task: Task = { id: randomUUID(), startedAt: new Date().toISOString(), title: title.trim(), notes: [] }
    return { task, base, start: await snapshot(root, base) }
  }))!
}

export async function finish(root: string, notes: Note[], id?: string): Promise<Task> {
  root = await repo(root)
  return (await update(root, async state => {
    if (!state || state.end || (id && id !== state.task.id)) throw new Error('未找到匹配的进行中任务')
    if (!Array.isArray(notes)) throw new Error('修改说明必须是数组')
    const end = await snapshot(root, state.base)
    const changed = new Set<string>()
    if (notes.length) {
      for (const { file, a, b } of await compare(root, 'task', { ...state, end })) {
        if (!a.skip && !b.skip && a.text !== b.text) changed.add(file)
      }
    }
    const items = notes.map(note => {
      if (!note || typeof note.path !== 'string' || typeof note.reason !== 'string' || !note.reason.trim()
        || typeof note.symbol !== 'string' || (note.verification !== undefined && typeof note.verification !== 'string')) {
        throw new Error('每条说明需填写 path、symbol 和 reason')
      }
      const file = checkRelative(note.path).join('/')
      if (!changed.has(file)) throw new Error('说明中的文件不在可审查的任务变更范围内：' + file)
      if (isSensitiveText([note.reason, note.symbol, note.verification].join('\n'))) throw new Error('修改说明可能包含凭据')
      return { path: file, symbol: note.symbol.trim(), reason: note.reason.trim(), verification: note.verification?.trim() }
    })
    const task = { ...state.task, notes: items, finishedAt: new Date().toISOString() }
    return { ...state, task, end }
  }))!
}

export async function cancel(root: string, id?: string): Promise<void> {
  root = await repo(root)
  await update(root, async state => {
    if (!state || state.end || (id && state.task.id !== id)) throw new Error('未找到匹配的进行中任务')
    return undefined
  })
}

function available(scope: Scope, state?: State): Scope {
  // A task in progress has only its initial snapshot. Compare to disk until finish supplies B.
  if (scope === 'task' && state && !state.end) return 'all'
  if (scope === 'all' && state) return scope
  if ((scope === 'task' || scope === 'after') && state?.end) return scope
  return 'git'
}

function entry(snapshot: Snapshot, file: string): Entry | undefined {
  return Object.hasOwn(snapshot, file) ? snapshot[file] : undefined
}

async function compare(root: string, scope: Scope, state?: State, single?: string) {
  const base = scope === 'git' ? await head(root) : state!.base
  const left = scope === 'git' ? {} : scope === 'after' ? state!.end! : state!.start
  const right = scope === 'task' ? state!.end!
    : single ? { [single]: await current(root, single) } : await snapshot(root, base)
  const files = single ? [single] : [...new Set([...Object.keys(left), ...Object.keys(right)])]
  const missing = files.filter(file => {
    const a = entry(left, file), b = entry(right, file)
    return (!a || !b) && !a?.skip && !b?.skip
  })
  for (const file of missing) checkRelative(file)
  const original = await originals(root, base, missing)
  return files.map(file => {
    const old = original[file] ?? { text: null }
    const a = entry(left, file) ?? old, b = entry(right, file) ?? old
    return { file, a, b }
  })
}

export async function inspect(root: string, scope: Scope): Promise<Workspace> {
  root = await repo(root)
  const state = await load(root)
  scope = available(scope, state)
  const branch = (await git(root, ['branch', '--show-current'])).toString().trim() || 'HEAD'
  const changes: Change[] = []
  for (const { file, a, b } of await compare(root, scope, state)) {
    const skip = a.skip || b.skip
    if ((!skip && a.text === b.text) || (a.skip && a.skip === b.skip)) continue
    const change: Change = { path: file, added: 0, removed: 0, kind: skip ? 'M' : a.text === null ? 'A' : b.text === null ? 'D' : 'M' }
    if (skip) change.skip = skip
    else {
      const diff = diffLines(a.text ?? '', b.text ?? '', { timeout: 75, maxEditLength: 5000 })
      if (!diff) change.skip = '差异过大，无法逐行比较'
      else {
        change.stamp = createHash('sha256').update(a.text ?? '').update('\0').update(b.text ?? '').digest('hex').slice(0, 16)
        let blocks = 0, changing = false
        for (const line of diff) {
          if (line.added) change.added += line.count
          if (line.removed) change.removed += line.count
          if (!changing && (line.added || line.removed)) blocks++
          changing = Boolean(line.added || line.removed)
        }
        change.blocks = Math.max(1, blocks)
      }
    }
    changes.push(change)
  }
  return { root, branch, changes, task: state?.task, scope }
}

export async function pair(root: string, scope: Scope, file: string): Promise<Pair> {
  const name = checkRelative(file).join('/')
  root = await repo(root)
  const state = await load(root)
  const [{ a, b }] = await compare(root, available(scope, state), state, name)
  if (a.skip || b.skip) throw new Error(a.skip || b.skip)
  return { before: a.text ?? '', after: b.text ?? '' }
}
