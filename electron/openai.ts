import { net } from 'electron'
import type { Effort } from './types'

export type OpenAISettings = { key: string; model: string }

type ResponseData = {
  status: string
  output: { type: string; content?: { type: string; text?: string }[] }[]
}

export async function requestOpenAI(api: OpenAISettings, instructions: string, input: string, schema: object, effort: Effort = 'default'): Promise<string> {
  const signal = AbortSignal.timeout(120_000)
  let response: Response
  let data: ResponseData | undefined
  try {
    // Use Chromium's system proxy in the desktop application; Node callers supply their own fetch.
    const send=process.versions.electron?net.fetch.bind(net):fetch
    response = await send('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + api.key.trim() },
      body: JSON.stringify({
        model: api.model, instructions, input, store: false, tools: [],
        ...(effort === 'default' ? {} : { reasoning: { effort } }),
        text: { format: { type: 'json_schema', name: 'code_explanation', strict: true, schema } }
      })
    })
    if (response.ok) data = await response.json() as ResponseData
  } catch (error) {
    // 网络异常和 API 错误正文可能包含请求信息，只返回固定提示。
    if (signal.aborted) throw new Error('OpenAI API 响应超时，请稍后再试。')
    if (error instanceof SyntaxError) throw new Error('OpenAI API 返回的内容不是有效 JSON。')
    throw new Error('无法连接 OpenAI API，请检查网络。')
  }
  if (response.status === 401) throw new Error('OpenAI API 密钥无效，请在设置中检查。')
  if (response.status === 403) throw new Error('OpenAI API 拒绝访问，请检查项目和模型权限。')
  if (response.status === 429) throw new Error('OpenAI API 额度不足或请求过于频繁。')
  if (response.status === 400 && effort !== 'default') {
    // 只根据明确的推理参数错误提示调整设置，不回显响应原文。
    const problem = (await response.json().catch(() => null))?.error
    const param = problem?.param
    const message = typeof problem?.message === 'string' ? problem.message : ''
    const reasoning = param === 'reasoning.effort' || param === 'reasoning' ||
      (!param && /\breasoning[._ ]effort\b/i.test(message))
    if (reasoning && (['unsupported_parameter', 'unsupported_value'].includes(problem?.code) ||
        /\b(unsupported|not supported|does not support)\b/i.test(message)))
      throw new Error('当前 OpenAI 模型不支持所选推理强度，请在设置中改用默认或其他强度。')
  }
  if (response.status === 400 || response.status === 404) throw new Error('请检查模型名称及其对结构化输出的支持。')
  if (!response.ok) throw new Error('OpenAI API 请求失败，请稍后再试。')
  if (data?.status !== 'completed' || !Array.isArray(data.output))
    throw new Error('OpenAI API 未能完成本次分析。')

  // 推理模型可以在最终消息之前返回其他类型的输出项。
  const content = data.output.filter(item => item?.type === 'message').at(-1)?.content
  if (Array.isArray(content)) {
    if (content.some(part => part?.type === 'refusal')) throw new Error('模型拒绝了本次分析请求。')
    const text = content.find(part => part?.type === 'output_text')?.text
    if (typeof text === 'string' && text) return text
  }
  throw new Error('OpenAI API 未返回结构化说明。')
}
