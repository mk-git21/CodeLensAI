import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { begin, cancel, finish, inspect, MAX_FILE_BYTES, pair, safePath, statePath } from '../electron/workspace'

async function fixture(t: TestContext) {
  const temp = await realpath(tmpdir())
  const dir = await mkdtemp(join(temp, 'codelens-workspace-'))
  const root = join(dir, '测试 repo')
  const data = process.env.CODELENS_DATA_DIR
  process.env.CODELENS_DATA_DIR = join(dir, 'state')
  t.after(async () => {
    if (data === undefined) delete process.env.CODELENS_DATA_DIR
    else process.env.CODELENS_DATA_DIR = data
    assert.equal(dirname(await realpath(dir)), temp)
    await rm(dir, { recursive: true, force: true })
  })
  await mkdir(root)
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=CodeLens Test', '-c', 'user.email=codelens@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + join(dir, 'no-hooks'), ...args
  ], { cwd: root, windowsHide: true })
  const write = (file: string, value: string | Buffer) => writeFile(join(root, file), value)
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  return { root, dir, git, write }
}

test('Git 读取包含未跟踪、空文件、暂存及工作区变更，忽略 CRLF 差异且不改索引', async t => {
  const { root, git, write } = await fixture(t)
  await write('空白.txt', '')
  assert.equal((await inspect(root, 'task')).scope, 'git')
  const [empty] = (await inspect(root, 'git')).changes
  assert.deepEqual(empty, { path: '空白.txt', kind: 'A', added: 0, removed: 0, blocks: 1, stamp: empty.stamp })
  assert.match(empty.stamp!, /^[a-f0-9]{16}$/)
  await write('hello world.cs', 'one\ntwo\n')
  await write('unchanged.ts', 'a\nb\n')
  git('add', '.')
  git('commit', '-qm', 'initial')
  await write('hello world.cs', 'staged\n')
  git('add', '.')
  await write('hello world.cs', 'one\r\nthree\r\nfour\r\n')
  await write('unchanged.ts', 'a\r\nb\r\n')
  await write('新增.txt', '')
  await unlink(join(root, '空白.txt'))
  const index = await readFile(join(root, '.git/index'))
  const ws = await inspect(root, 'git')
  assert.equal(ws.branch, 'main')
  assert.equal(ws.changes.length, 3)
  const changed = ws.changes.find(c => c.path === 'hello world.cs')!
  assert.deepEqual(changed, { path: 'hello world.cs', kind: 'M', added: 2, removed: 1, blocks: 1, stamp: changed.stamp })
  assert.equal(ws.changes.find(c => c.path === '新增.txt')?.kind, 'A')
  assert.equal(ws.changes.find(c => c.path === '空白.txt')?.kind, 'D')
  assert.deepEqual(await pair(root, 'git', 'hello world.cs'), { before: 'one\ntwo\n', after: 'one\nthree\nfour\n' })
  await write('hello world.cs', 'zero\none\ntwo changed\n')
  const revised = (await inspect(root, 'git')).changes.find(c => c.path === 'hello world.cs')!
  assert.equal(revised.blocks, 2)
  assert.notEqual(revised.stamp, changed.stamp)
  assert.deepEqual(await readFile(join(root, '.git/index')), index)
})

test('任务使用独立起点及终点，已有改动被排除，结束后还可比较当前工作区', async t => {
  const { root, git, write } = await fixture(t)
  await write('run.ts', 'initial\n')
  git('add', '.')
  git('commit', '-qm', 'initial')
  await write('run.ts', 'user edit\n')
  await write('untouched.txt', 'existing untracked\n')
  await write('restore.ts', 'temporary\n')
  const task = await begin(root, '调整启动流程')
  await assert.rejects(begin(root, '冲突任务'))
  const recording=await inspect(root, 'task')
  assert.equal(recording.scope,'all')
  assert.deepEqual(recording.changes,[])
  assert.equal((await inspect(root, 'after')).scope, 'git')
  assert.equal((await inspect(root, 'all')).changes.length, 0)
  await write('run.ts', 'author change\n')
  await unlink(join(root, 'restore.ts'))
  await write('added.ts', 'new\n')
  await assert.rejects(finish(root, [], 'wrong-id'))
  await assert.rejects(finish(root, [{ path: 'untouched.txt', symbol: 'x', reason: '不属于本次改动' }], task.id))
  await finish(root, [{ path: 'run.ts', symbol: 'run', reason: '减少等待' }], task.id)
  const active = await inspect(root, 'task')
  assert.deepEqual(active.changes.map(c => c.path).sort(), ['added.ts', 'restore.ts', 'run.ts'])
  assert.equal(active.task?.notes[0].reason, '减少等待')
  assert.ok(active.task?.finishedAt)
  git('add', '.')
  git('commit', '-qm', 'head moved')
  await write('run.ts', 'later\n')
  assert.deepEqual(await pair(root, 'task', 'run.ts'), { before: 'user edit\n', after: 'author change\n' })
  assert.deepEqual(await pair(root, 'after', 'run.ts'), { before: 'author change\n', after: 'later\n' })
  assert.deepEqual(await pair(root, 'all', 'run.ts'), { before: 'user edit\n', after: 'later\n' })
  assert.deepEqual((await inspect(root, 'after')).changes.map(c => c.path), ['run.ts'])
  await assert.rejects(cancel(root))
  await begin(root, '另一个任务')
  await cancel(root)
  assert.equal((await inspect(root, 'task')).task, undefined)
  assert.equal(await readFile(join(root, 'run.ts'), 'utf8'), 'later\n')
})

test('拒绝越界及链接，凭据、二进制和超限内容不进入快照', async t => {
  const { root, dir, write } = await fixture(t)
  await write('.env.local', 'sensitive-fixture')
  await write('private.ts', 'const password = "fake-value-for-test"')
  await write('large.txt', Buffer.alloc(MAX_FILE_BYTES + 1))
  await write('binary', Buffer.from([0, 1, 2]))
  await write('normal.ts', 'ok')
  const ws = await inspect(root, 'git')
  assert.equal(ws.changes.filter(c => c.skip).length, 4)
  assert.equal(ws.changes.find(c => c.path === 'normal.ts')?.skip, undefined)
  await begin(root, '安全检查')
  const snapshot = await readFile(statePath(root), 'utf8')
  assert.doesNotMatch(snapshot, /sensitive-fixture|fake-value-for-test/)
  await assert.rejects(pair(root, 'git', 'private.ts'))
  for (const file of ['../other.ts', '.git/config', '.env.local', 'normal.ts:data', join(root, 'normal.ts')]) {
    await assert.rejects(safePath(root, file))
  }
  const outside = join(dir, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'outside.ts'), 'not in repo')
  await symlink(outside, join(root, 'outside'), 'junction')
  await assert.rejects(safePath(root, 'outside/outside.ts'))
})

test('协同命令通过 UTF-8 标准输入交接说明并绑定任务 ID', async t => {
  const { root, write } = await fixture(t)
  const bridge = (args: string[], input?: string) => JSON.parse(execFileSync(process.execPath,
    ['--import', 'tsx', resolve('electron/bridge.ts'), ...args, '--repo', root],
    { input, encoding: 'utf8', windowsHide: true }))
  const task = bridge(['start', '--goal', '示例任务'])
  assert.equal(task.title, '示例任务')
  await write('新文件.ts', 'function start() {}\n')
  const notes = [{ path: '新文件.ts', symbol: 'start', reason: '启动', verification: '未运行' }]
  const finished = bridge(['finish', '--task', task.id], JSON.stringify(notes))
  assert.equal(finished.id, task.id)
  assert.deepEqual((await inspect(root, 'task')).task?.notes, notes)
})
