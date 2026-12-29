import { app, net, safeStorage } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { effortChoices, type Connection, type ModelSelection, type ModelSettings, type Prompts } from './types'
import { defaultPrompts } from './codex'
import { isSensitiveText } from './workspace'

type Stored = {
  provider:ModelSettings['provider'];model:string;encryptedKey?:string
  efforts?:ModelSettings['efforts'];prompts?:Partial<Prompts>
}
const baseEfforts:ModelSettings['efforts']={codex:'low',openai:'default'}
const filename=()=>path.join(app.getPath('userData'),'ai-settings.json')
let config:Stored|undefined
let revision=0

function readSettings():Stored{
  if(config)return config
  if(!existsSync(filename()))return config={provider:'codex',model:'gpt-6.2-astra'}
  try {
    const loaded=JSON.parse(readFileSync(filename(),'utf8'))
    if(!['openai','codex'].includes(loaded.provider)||!validModel(loaded.model))throw Error()
    return config=loaded
  } catch { throw Error('无法读取 AI 设置，请检查本机的 ai-settings.json。') }
}
function validModel(model:string){
  return typeof model==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,119}$/.test(model)&&!model.startsWith('sk-')
}
function secret(stored:Pick<Stored,'encryptedKey'>){
  if(!stored.encryptedKey)return process.env.OPENAI_API_KEY?.trim()||''
  try { return safeStorage.decryptString(Buffer.from(stored.encryptedKey,'base64')) }
  catch { throw Error('无法解密保存的密钥，请重新输入 API Key。') }
}
export function modelSettings():ModelSettings {
  const {provider,model,encryptedKey,efforts,prompts}=readSettings()
  return {provider,model,efforts:efforts??baseEfforts,prompts:{...defaultPrompts,...prompts},defaultPrompts,
    keySource:encryptedKey?'saved':process.env.OPENAI_API_KEY?.trim()?'environment':'none',
    engineKey:provider+':'+model+':'+revision}
}
function selectedModel(input:ModelSelection) {
  const model=input.model.trim()
  if(!validModel(model)||!['codex','openai'].includes(input.provider))throw Error('请填写正确的模型 ID。')
  return model
}
function enteredKey(input:ModelSelection) {
  const key=input.key?.trim()
  if(key&&(!/^[\x21-\x7e]+$/.test(key)||key.length>1024))throw Error('请检查 API Key 的格式。')
  return key
}
export async function configure(input:ModelSelection):Promise<ModelSettings> {
  const model=selectedModel(input),key=enteredKey(input)
  const next:Stored={...readSettings(),provider:input.provider,model}
  if(input.efforts){
    const {codex,openai}=input.efforts
    if(!effortChoices('codex',model).includes(codex)||!effortChoices('openai',model).includes(openai))
      throw Error('当前模型不支持该推理强度，请重新选择。')
    next.efforts={codex,openai}
  }
  if(input.prompts){
    // Only persist overrides, so restoring a prompt also picks up future built-in revisions.
    next.prompts={}
    for(const mode of ['review','edit','ask'] as const){
      const value=input.prompts[mode]
      if(typeof value!=='string'||!value.trim()||value.length>4000)throw Error('每类提示词需要填写 1 到 4000 个字符。')
      if(isSensitiveText(value)||value.includes('\0')||key&&value.includes(key))throw Error('提示词中不能包含密钥或凭据。')
      if(value.trim()!==defaultPrompts[mode])next.prompts[mode]=value.trim()
    }
  }
  if(input.forgetKey)delete next.encryptedKey
  if(key){
    if(!safeStorage.isEncryptionAvailable())throw Error('系统加密不可用，未保存密钥。可改用 OPENAI_API_KEY 环境变量。')
    next.encryptedKey=safeStorage.encryptString(key).toString('base64')
  }
  if(next.provider==='openai'&&!input.forgetKey&&!secret(next))throw Error('请填写 API Key 或配置 OPENAI_API_KEY 环境变量。')
  const file=filename()
  await writeFile(file+'.tmp',JSON.stringify(next),{mode:0o600})
  await rename(file+'.tmp',file)
  config=next
  revision++
  return modelSettings()
}

// Queued requests must never be sent via a different provider after a setting change.
export function getProvider(engineKey?:string) {
  if(engineKey!==modelSettings().engineKey)throw Error('AI 设置已改变，请重新悬停。')
  const current=readSettings()
  if(current.provider==='codex')return undefined
  const key=secret(current)
  if(!key)throw Error('请在设置中配置 OpenAI API Key。')
  return {key,model:current.model}
}

function queryToken(input:ModelSelection){
  const token=enteredKey(input)||secret(input.forgetKey?{}:readSettings())
  if(!token)throw Error('请先配置 API Key。')
  return token
}

async function requestModels(token:string,model?:string){
  const url='https://api.openai.com/v1/models'+(model?'/'+encodeURIComponent(model):'')
  try{
    return await net.fetch(url,{
      method:'GET',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000),redirect:'error'
    })
  } catch {throw Error('无法连接 OpenAI API，请检查网络。')}
}

function modelError(status:number){
  const reasons:Record<number,string>={401:'API Key 无效或已失效。',403:'密钥无权读取模型信息。',404:'模型不存在或当前项目无权访问。',429:'请求受限，请检查 API 额度和频率限制。'}
  return reasons[status]||'无法查询模型信息（HTTP '+status+'）。'
}

export async function checkApi(input:ModelSelection):Promise<Connection>{
  const model=selectedModel(input)
  const response=await requestModels(queryToken(input),model)
  if(response.ok)return {connected:true,message:'密钥可访问该模型信息，尚未发起生成请求。'}
  return {connected:false,message:modelError(response.status)}
}

export async function listModels(input:ModelSelection):Promise<string[]>{
  // 搜索框可能为空或只填了一部分，获取列表无需指定模型。
  const token=queryToken(input)
  const response=await requestModels(token)
  if(!response.ok)throw Error(modelError(response.status))
  let payload:unknown
  try {payload=await response.json()}
  catch {throw Error('OpenAI 返回的模型列表无法解析。')}
  if(!payload||typeof payload!=='object'||!('data' in payload)||!Array.isArray(payload.data))
    throw Error('OpenAI 返回的模型列表格式无效。')
  const ids=new Set<string>()
  for(const model of payload.data){
    const id=model?.id
    if(validModel(id)&&id!==token)ids.add(id)
  }
  return [...ids].sort()
}
