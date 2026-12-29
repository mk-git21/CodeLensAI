import { parseArgs } from 'node:util'
import { begin, cancel, finish, inspect } from './workspace'

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: 'string', default: process.cwd() },
      task: { type: 'string' },
      goal: { type: 'string' }
    }
  })
  const root = values.repo!
  switch (positionals[0]) {
    case 'start':
      if (!values.goal) throw new Error('start 需要 --goal 任务目标')
      return begin(root, values.goal)
    case 'finish': {
      if (!values.task || process.stdin.isTTY) throw new Error('finish 需要 --task 任务 ID 和标准输入中的 JSON 说明数组')
      let input = ''
      process.stdin.setEncoding('utf8')
      for await (const chunk of process.stdin) input += chunk
      let notes
      try { notes = JSON.parse(input.trim()) }
      catch { throw new Error('请通过标准输入提供 UTF-8 JSON 数组') }
      return finish(root, notes, values.task)
    }
    case 'status':
      return (await inspect(root, 'git')).task ?? null
    case 'cancel':
      if (!values.task) throw new Error('cancel 需要 --task 任务 ID')
      await cancel(root, values.task)
      return { cancelled: values.task }
    default:
      throw new Error('用法：node bridge.js start|status|finish|cancel [--repo 仓库路径] [--goal 目标] [--task 任务ID]')
  }
}

main().then(result => {
  process.stdout.write(JSON.stringify(result) + '\n')
}, error => {
  process.stderr.write((error instanceof Error ? error.message : '协同操作失败') + '\n')
  process.exitCode = 1
})
