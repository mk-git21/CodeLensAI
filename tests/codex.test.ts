import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { defaultPrompts, explain, status } from '../electron/codex'
import type { AIRequest, Explanation } from '../electron/types'

const input: AIRequest = {
  mode: 'edit', path: 'src/score.ts', language: 'typescript', word: 'score', line: 7,
  before: 'let score = 0', after: 'let score = 1', context: '7 | let score = 1\n8 | return score\n9 | }'
}
const answer: Explanation = {
  title: '分数', summary: '起始分改为 1。', before: '', after: '', reason: '', risk: '',
  references: [7, 8, 8, 9, 1234].map(line => ({ line, label: '使用', detail: '当前分数' }))
}

// 所有测试替换进程边界，既不读取真实登录状态，也不产生模型请求。
function fakeCodex(t: TestContext) {
  const cache = mkdtempSync(join(tmpdir(), 'codelens-test-cache-'))
  const previous = process.env.CODELENSAI_CACHE_DIR
  process.env.CODELENSAI_CACHE_DIR = cache
  t.after(() => {
    if (previous === undefined) delete process.env.CODELENSAI_CACHE_DIR
    else process.env.CODELENSAI_CACHE_DIR = previous
    rmSync(cache, { recursive: true, force: true })
  })
  const calls: { args: string[]; cwd: string; prompt: string; schema: string }[] = []
  const state = { output: JSON.stringify(answer), error: '', cache, calls }
  t.mock.method(childProcess, 'execFile', (_file: string, args: string[],
    options: { cwd: string; windowsHide: boolean; timeout: number },
    done: (error: Error | null, stdout: string, stderr: string) => void) => {
    const stdin = new PassThrough()
    const { cwd } = options
    assert.equal(options.windowsHide, true)
    assert.ok(options.timeout > 0)
    let prompt = ''
    stdin.setEncoding('utf8').on('data', chunk => { prompt += chunk })
    stdin.on('end', () => {
      const schema = args.includes('exec') ? readFileSync(join(cwd, 'schema.json'), 'utf8') : ''
      calls.push({ args, cwd, prompt, schema })
      if (state.error) return done(new Error(state.error), '', state.error)
      if (schema) writeFileSync(join(cwd, 'result.json'), state.output)
      done(null, '', '')
    })
    return { stdin }
  })
  return state
}

test('登录探测仅查询状态，错误提示不泄露命令原始输出', async t => {
  const mock = fakeCodex(t)
  assert.equal((await status()).connected, true)
  assert.deepEqual(mock.calls[0].args, ['login', 'status'])
  mock.error = 'not logged in [private-content]'
  const failure = await status()
  assert.equal(failure.connected, false)
  assert.match(failure.message, /codex login/)
  assert.doesNotMatch(failure.message, /private-content/)
})

test('相同请求并发去重，缓存只存说明，代码变化后重新分析', async t => {
  const { calls, cache } = fakeCodex(t)
  const [a, b] = await Promise.all([explain(input), explain({ ...input })])
  assert.deepEqual(a, b)
  assert.deepEqual(a.references.map(ref => ref.line), [7, 8])
  assert.deepEqual(await explain(input), a)
  assert.equal(calls.length, 1)
  const { args, prompt, cwd, schema } = calls[0]
  assert.deepEqual(JSON.parse(prompt), input)
  assert.ok(!args.join(' ').includes(input.after))
  for (const flag of ['read-only', 'never', '--ephemeral', '--ignore-user-config', '--output-schema', 'shell_tool', 'hooks'])
    assert.ok(args.includes(flag))
  assert.ok(JSON.parse(schema).required.includes('summary'))
  assert.equal(existsSync(cwd), false)
  assert.deepEqual(JSON.parse(readFileSync(join(cache, readdirSync(cache)[0]), 'utf8')), a)
  await explain({ ...input, after: 'let score = 2' })
  assert.equal(calls.length, 2)
})

test('审查保留作者说明，追问带上上一次回答', async t => {
  const { calls } = fakeCodex(t)
  const review: AIRequest = { ...input, mode: 'review', author: '首局赠送 1 分' }
  await explain(review)
  await explain({ ...review, mode: 'ask', previous: answer.summary, question: '初始值是什么？' })
  assert.equal(JSON.parse(calls[0].prompt).author, review.author)
  assert.equal(JSON.parse(calls[1].prompt).previous, answer.summary)
  assert.match(calls[0].args.join(' '), /为什么要这样改.*触发条件.*去掉关键判断的后果/)
  assert.match(calls[1].args.join(' '), /因果关系/)
})

test('敏感路径和超大片段在启动进程前拦截', async t => {
  const { calls } = fakeCodex(t)
  await assert.rejects(explain({ ...input, path: '.env' }), /敏感/)
  await assert.rejects(explain({ ...input, question: 'password = "test-example"' }), /敏感/)
  await assert.rejects(explain({ ...input, context: 'a'.repeat(201_000) }), /过大/)
  assert.equal(calls.length, 0)
})

test('不缓存调用错误、非 JSON 和缺字段答案，后续同一请求可重新执行', async t => {
  const mock = fakeCodex(t)
  mock.error = 'status 429 [private-content]'
  await assert.rejects(explain(input), /额度/)
  mock.error = ''
  for (const invalid of ['invalid', '{}']) {
    mock.output = invalid
    await assert.rejects(explain(input), /结构化/)
  }
  mock.output = JSON.stringify({ ...answer, summary: 'password = "test-example"' })
  await assert.rejects(explain(input), /敏感/)
  assert.deepEqual(readdirSync(mock.cache), [])
  mock.output = JSON.stringify(answer)
  assert.equal((await explain(input)).title, answer.title)
  assert.equal(mock.calls.length, 5)
  assert.ok(mock.calls.every(call => !existsSync(call.cwd)))
})

const api = { model: 'gpt-6.2-astra', key: 'test-only-credential' }

function responseFor(text: string) {
  return Response.json({ status: 'completed', output: [
    { type: 'reasoning' },
    { type: 'message', content: [{ type: 'output_text', text }] }
  ] })
}

test('OpenAI 请求只在认证头传入密钥，复用 Codex 的指令、结构和结果校验', async t => {
  const { calls, cache } = fakeCodex(t)
  const requests: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    requests.push(options)
    return responseFor(JSON.stringify({ ...answer, title: 'API 结果' }))
  })
  const [codex, result, repeated] = await Promise.all([explain(input), explain(input, api), explain(input, api)])
  assert.equal(codex.title, answer.title)
  assert.equal(result.title, 'API 结果')
  assert.deepEqual(repeated, result)
  assert.deepEqual(result.references.map(x => x.line), [7, 8])
  assert.deepEqual(await explain(input, api), result)
  assert.equal(requests.length, 1)
  const options = requests[0]
  assert.equal(options.redirect, 'error')
  assert.equal(options.method, 'POST')
  assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + api.key)
  assert.ok(!String(options.body).includes(api.key))
  const body = JSON.parse(String(options.body))
  assert.equal(body.model, api.model)
  assert.equal(body.store, false)
  assert.ok(!Object.hasOwn(body, 'reasoning'))
  assert.ok(calls[0].args.includes('model_reasoning_effort="low"'))
  assert.deepEqual(body.tools, [])
  assert.deepEqual(JSON.parse(body.input), input)
  assert.ok(calls[0].args.includes('developer_instructions=' + JSON.stringify(body.instructions)))
  assert.match(body.instructions, /为什么需要/)
  assert.deepEqual(body.text.format, {
    type: 'json_schema', name: 'code_explanation', strict: true, schema: JSON.parse(calls[0].schema)
  })

  await explain(input, { ...api, model: 'other-test-model' })
  assert.equal(requests.length, 2)
  assert.equal(calls.length, 1)
  assert.equal(readdirSync(cache).length, 3)
  for (const file of readdirSync(cache)) assert.ok(!readFileSync(join(cache, file), 'utf8').includes(api.key))
  await assert.rejects(explain(input, { ...api, key: ' ' }), /设置/)
  await assert.rejects(explain({ ...input, oldContext: 'password = "test-example"' }, api), /敏感/)
  assert.equal(requests.length, 2)
})

test('API 失败不暴露原文、不调用 Codex、不写缓存', async t => {
  const { calls, cache } = fakeCodex(t)
  const errors: [() => Response, RegExp][] = [
    [() => { throw new Error(api.key) }, /连接/],
    [() => new Response(api.key, { status: 401 }), /密钥/],
    [() => new Response(api.key, { status: 429 }), /额度/],
    [() => new Response(api.key), /JSON/],
    [() => Response.json({ status: 'incomplete', output: [] }), /未能完成/],
    [() => Response.json({ status: 'completed', output: [
      { type: 'message', content: [{ type: 'refusal', refusal: api.key }] }
    ] }), /拒绝/],
    [() => responseFor(api.key), /结构化/],
    [() => responseFor(JSON.stringify({ ...answer, summary: 'password = "test-example"' })), /敏感/]
  ]
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => errors[requests++][0]())
  for (const [, expected] of errors) {
    await assert.rejects(explain(input, api), (error: Error) => {
      assert.match(error.message, expected)
      assert.ok(!error.message.includes(api.key))
      return true
    })
  }
  assert.equal(calls.length, 0)
  assert.equal(requests, errors.length)
  assert.deepEqual(readdirSync(cache), [])
})

test('Codex 与 API 只使用当前模式的提示词，保留固定约束、强度设置和缓存隔离', async t => {
  const { calls } = fakeCodex(t)
  const requests: { instructions: string; reasoning?: { effort: string } }[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)))
    return responseFor(JSON.stringify(answer))
  })
  const prompts = { review: '分析此次修改的动机', edit: '说明状态变化的后果', ask: '优先回答为什么' }
  for (const mode of ['review', 'edit', 'ask'] as const) {
    const sample = { ...input, mode }
    await explain(sample, undefined, { effort: 'high', prompts })
    await explain(sample, api, { effort: 'high', prompts })
    const body = requests.at(-1)!
    const args = calls.at(-1)!.args
    assert.deepEqual(body.reasoning, { effort: 'high' })
    assert.match(body.instructions, /只读代码审查器/)
    assert.match(body.instructions, /JSON Schema/)
    assert.ok(body.instructions.endsWith('\n' + prompts[mode]))
    assert.ok(args.includes('model_reasoning_effort="high"'))
    assert.ok(args.includes('developer_instructions=' + JSON.stringify(body.instructions)))
  }

  for (const provider of [api, undefined]) {
    // 改动不相关的审查提示词时，编辑说明仍命中缓存。
    await explain(input, provider, { effort: 'high', prompts: { ...prompts, review: '仅说明需求' } })
    await explain(input, provider, { effort: 'high', prompts: { ...prompts, edit: '分析数据来源' } })
    await explain(input, provider, { effort: 'default', prompts })
    await explain(input, provider, { effort: 'default', prompts: defaultPrompts })
    await assert.rejects(explain(input, provider, { effort: 'low', prompts: { ...prompts, edit: 'password = "test-example"' } }), /敏感/)
  }
  assert.equal(calls.length, 6)
  assert.equal(requests.length, 6)
  assert.equal(calls[4].args.some(arg => arg.startsWith('model_reasoning_effort=')), false)
  assert.ok(!Object.hasOwn(requests[4], 'reasoning'))
  assert.ok(requests[5].instructions.endsWith('\n' + defaultPrompts.edit))
})

test('仅在推理参数明确不支持时提示调整强度，不转用其他模型或泄露服务器内容', async t => {
  const { calls, cache } = fakeCodex(t)
  const failures: [object, RegExp][] = [
    [{ param: 'reasoning.effort', code: 'unsupported_value', message: api.key }, /不支持所选推理强度/],
    [{ message: 'Unsupported parameter: reasoning.effort' }, /不支持所选推理强度/],
    [{ param: 'text.format', code: 'unsupported_parameter', message: api.key }, /结构化输出/],
    [{ param: 'reasoning.effort', code: 'invalid_request_error', message: api.key }, /结构化输出/]
  ]
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: failures[count++][0] }, { status: 400 }))
  for (const [, expected] of failures) {
    await assert.rejects(explain(input, api, { effort: 'xhigh', prompts: defaultPrompts }), (error: Error) => {
      assert.match(error.message, expected)
      assert.ok(!error.message.includes(api.key))
      return true
    })
  }
  assert.equal(count, failures.length)
  assert.equal(calls.length, 0)
  assert.deepEqual(readdirSync(cache), [])
})
