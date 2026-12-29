import { useEffect, useRef, useState } from 'react'
import { Activity, Check, CheckCircle2, Copy, RefreshCw, Search, ChevronDown, X } from 'lucide-react'
import { effortChoices, type Task, type Connection, type Scope, type ModelSettings, type Effort, type Prompts } from '../electron/types'
import { message } from './HoverCard'
import './settings.css'
const api=window.desktop
const effortNames:Record<Effort,string>={
  default:'模型默认（自动）',none:'关闭 · none',minimal:'最低 · minimal',low:'低 · low',
  medium:'中 · medium',high:'高 · high',xhigh:'很高 · xhigh',max:'最高 · max'
}
const promptNames={review:'改动审查',edit:'编辑解释',ask:'追问'}
const modes=Object.keys(promptNames) as (keyof Prompts)[]
export default function Panel({kind,task,status,detect,close,update,hover,setHover,hasProject,settings,onConfigured}:{
  kind:'settings'|'task';task?:Task;status:Connection;detect:()=>void;close:()=>void;update:(scope:Scope)=>void
  settings:ModelSettings;onConfigured:(s:ModelSettings)=>void
  hover:boolean;setHover:(v:boolean)=>void;hasProject:boolean
}){
  const [provider,setProvider]=useState(settings.provider)
  const [model,setModel]=useState(settings.model)
  const [models,setModels]=useState<string[]>()
  const [search,setSearch]=useState('')
  const [manual,setManual]=useState(false)
  const [expanded,expand]=useState(false)
  const [loadingModels,setLoadingModels]=useState(false)
  const matches=models?.filter(id=>id.toLowerCase().includes(search.trim().toLowerCase()))
  const [secret,setSecret]=useState('')
  const [forget,forgetKey]=useState(false)
  const [test,setTest]=useState<Connection>()
  const [efforts,setEfforts]=useState(settings.efforts)
  const [prompts,setPrompts]=useState(settings.prompts)
  const [promptOpen,setPromptOpen]=useState(false)
  const promptEditor=useRef<HTMLDivElement>(null)
  useEffect(()=>{if(promptOpen)promptEditor.current?.scrollIntoView({block:'nearest'})},[promptOpen])
  const [mode,setMode]=useState<keyof Prompts>('review')
  const invalid=modes.find(m=>!prompts[m].trim())
  const isApi=provider==='openai'
  const selection={provider,model:isApi?model.trim():settings.model,key:isApi?secret:undefined,forgetKey:forget,efforts,prompts}
  const changed=provider!==settings.provider||selection.model!==settings.model||!!selection.key||forget||
    efforts.codex!==settings.efforts.codex||efforts.openai!==settings.efforts.openai||modes.some(m=>prompts[m]!==settings.prompts[m])
  const [title,setTitle]=useState('')
  const [error,setError]=useState('')
  const [installed,setInstalled]=useState(false)
  const [copied,setCopied]=useState(false)
  const [busy,setBusy]=useState(false)
  useEffect(()=>{if(kind==='task'&&!isApi)api.skill(false).then(setInstalled,e=>setError(message(e)))},[isApi,kind])
  async function run(action:()=>Promise<void>){
    setBusy(true);setError('')
    try {await action()}catch(e){setError(message(e))}finally{setBusy(false)}
  }
  function choose(id:string){
    if(!effortChoices('openai',id.trim()).includes(efforts.openai))setEfforts({...efforts,openai:'default'})
    setModel(id);setTest(undefined);expand(false);setError('')
  }
  async function fetchModels(open=false,key=selection.key){
    if(busy)return
    setLoadingModels(true);setSearch('');setModels(undefined);setTest(undefined)
    await run(async()=>{
      const available=await api.listModels({...selection,key})
      setModels(available)
      expand(open)
    })
    setLoadingModels(false)
  }
  useEffect(()=>{
    if(kind==='settings'&&isApi&&(secret.trim()||settings.keySource!=='none'&&!forget))void fetchModels()
  },[kind,isApi])
  function dropdown(){
    if(!models){void fetchModels(true);return}
    setSearch('');expand(!expanded)
  }
  const ongoing=task&&!task.finishedAt
  return <div className="shade" onMouseDown={e=>{if(e.target===e.currentTarget)close()}}>
    <section className={kind==='settings'?'panel ai-settings':'panel'} onMouseDown={e=>{if(!(e.target as Element).closest('.model-combo'))expand(false)}}>
    <header><h2>{kind==='task'?'协同审查':'设置'}</h2><button aria-label="关闭面板" onClick={close}><X/></button></header>
    {kind==='settings'?<>
      <h3>AI 来源</h3>
      <div className="engine-picker">
        {(['codex','openai'] as const).map(v=><button key={v} disabled={busy} aria-pressed={v===provider}
          onClick={()=>{if(provider!==v){setProvider(v);setModels(undefined);setTest(undefined);setError('');expand(false);setManual(false)}}}>{v==='codex'?'本机 Codex':'OpenAI API'}</button>)}
      </div>
      {isApi?<div className="api-fields">
        <label>API Key<input disabled={busy} type="password" autoComplete="off" maxLength={1024} value={secret}
          placeholder={forget?'将清除已保存的密钥':settings.keySource==='saved'?'已加密保存，留空沿用':settings.keySource==='environment'?'使用 OPENAI_API_KEY 环境变量':'输入 OpenAI API Key'}
          onChange={e=>{
            const key=e.target.value
            setSecret(key);setModels(undefined);setError('');setTest(undefined);forgetKey(false);expand(false)
            if(key.trim()&&(e.nativeEvent as InputEvent).inputType==='insertFromPaste')void fetchModels(false,key)
          }}
          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void fetchModels(!manual)}}}
          onBlur={e=>{
            if(secret.trim()&&!models&&!busy&&!(e.relatedTarget as Element|null)?.closest('.model-combo,.engine-picker,.engine-actions'))void fetchModels()
          }}/></label>
        {settings.keySource==='saved'&&<label className="forget"><input disabled={busy} type="checkbox" checked={forget} onChange={e=>{setSecret('');setModels(undefined);setError('');setTest(undefined);forgetKey(e.target.checked)}}/>清除保存的密钥</label>}
        <div className="model-caption">
          <label htmlFor="model-id">模型 ID</label>
          <button disabled={busy} onClick={()=>{setManual(!manual);expand(false);setError('')}}>{manual?'从列表选择':'手动输入'}</button>
        </div>
        <div className="model-combo" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))expand(false)}}
          onKeyDown={e=>{if(e.key==='Escape'&&expanded){e.stopPropagation();expand(false)}}}>
        <div className="model-entry">
          {manual?<input id="model-id" autoFocus disabled={busy} spellCheck={false} autoComplete="off" value={model} onChange={e=>choose(e.target.value)} placeholder="手动填写模型 ID" />:
            <button id="model-id" className="model-trigger" aria-label="选择模型" aria-haspopup="listbox" aria-expanded={expanded}
              disabled={busy} onClick={dropdown} onKeyDown={e=>{if(e.key==='ArrowDown'&&!expanded){e.preventDefault();dropdown()}}}>
              <span className="cut">{loadingModels?'正在加载可用模型…':model||'请选择模型'}</span>
              {models&&<small>{models.length} 个模型</small>}<ChevronDown size={17}/>
            </button>}
          {!manual&&<button className="outline" disabled={busy} aria-label="刷新模型" title="刷新模型列表" onClick={()=>fetchModels(true)}><RefreshCw size={16} className={loadingModels?'spin':''}/></button>}
        </div>
        {expanded&&models&&matches&&<div className="model-picker">
          <div className="model-search">
            <Search size={16}/>
            <input type="search" autoFocus placeholder="搜索模型" aria-label="搜索模型" autoComplete="off"
              value={search} onChange={e=>setSearch(e.target.value)}
              onKeyDown={e=>{
                if(e.nativeEvent.isComposing)return
                if(e.key==='Enter'&&matches.length===1)choose(matches[0])
                if(e.key==='ArrowDown'){e.preventDefault();e.currentTarget.closest('.model-picker')?.querySelector<HTMLButtonElement>('[role=option]')?.focus()}
              }}/>
            <small>{matches.length} / {models.length}</small>
            <button aria-label="收起模型列表" onClick={()=>expand(false)}><X size={16}/></button>
          </div>
          <div className="model-list" role="listbox" aria-label="当前密钥可见的模型">
            {matches.map(id=><button role="option" key={id} title={id} aria-selected={id===model.trim()}
              onKeyDown={e=>{
                if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return
                e.preventDefault()
                const next=e.key==='ArrowUp'?e.currentTarget.previousElementSibling:e.currentTarget.nextElementSibling
                if(next instanceof HTMLElement)next.focus()
                else if(e.key==='ArrowUp')e.currentTarget.closest('.model-picker')?.querySelector('input')?.focus()
              }}
              onClick={()=>choose(id)}><span className="cut">{id}</span>{id===model.trim()&&<Check size={16}/>}</button>)}
            {!matches.length&&<div className="model-empty">{models.length?'没有符合搜索条件的模型':'此密钥未返回模型，可手动填写 ID'}</div>}
          </div>
          <div className="model-hint">仅列出当前密钥可见的模型。请选择支持 Responses API 和结构化输出的文本模型。</div>
        </div>}
        </div>
        {!manual&&models&&!models.includes(model.trim())&&<p className="err">当前 ID 未出现在列表中，请从下拉框选择或手动输入。</p>}
        {settings.provider==='openai'&&!status.connected&&!secret&&!forget&&<p className="err">{status.message}</p>}
        <p>审查、变量解释、预分析和追问都使用 OpenAI API，按 API 用量单独计费。代码片段和任务说明会发送到 OpenAI。输入的密钥由 Windows 加密保存在本机。</p>
        {test&&<div className={test.connected?'good':'err'}>{test.message}</div>}
      </div>:<>
        <p>使用本机 Codex CLI 的登录和额度分析代码片段。可通过协同技能交接修改原因。</p>
        {settings.provider==='codex'&&<div className="flex"><i className={status.connected?'online':'offline'}/>{status.message}<button className="outline" onClick={detect}><RefreshCw/>重新检测</button></div>}
      </>}
      <div className="effort-setting">
        <label htmlFor="effort">推理强度</label>
        <select id="effort" aria-label="推理强度" disabled={busy} value={efforts[provider]}
          onChange={e=>setEfforts({...efforts,[provider]:e.target.value as Effort})}>
          {effortChoices(provider,selection.model).map(level=><option key={level} value={level}>{effortNames[level]}</option>)}
        </select>
      </div>
      <p>两种来源分别保存强度。强度越高通常耗时越长，模型不支持所选档位时请选「模型默认」。</p>
      <div ref={promptEditor} className="prompt-editor">
        <button className="prompt-toggle" aria-expanded={promptOpen} disabled={busy}
          onClick={()=>setPromptOpen(!promptOpen)}>{promptOpen?'收起提示词':'编辑提示词'}<ChevronDown size={16}/></button>
        {promptOpen&&<>
          <p>两种来源共用以下提示词。安全规则和结构化输出格式始终生效。请勿填写密钥等敏感信息。</p>
          <div className="engine-picker">
            {modes.map(m=><button key={m} aria-pressed={mode===m} onClick={()=>setMode(m)}>{promptNames[m]}</button>)}
          </div>
          <textarea key={mode} aria-label="提示词" maxLength={4000} disabled={busy} spellCheck={false} value={prompts[mode]}
            onChange={e=>{setPrompts({...prompts,[mode]:e.target.value});setError('')}}/>
          <div className="prompt-tools">
            <small>{prompts[mode].length} / 4000</small>
            <button disabled={busy||prompts[mode]===settings.defaultPrompts[mode]}
              onClick={()=>{setPrompts({...prompts,[mode]:settings.defaultPrompts[mode]});setError('')}}>恢复当前默认</button>
            <button disabled={busy||modes.every(m=>prompts[m]===settings.defaultPrompts[m])}
              onClick={()=>{setPrompts(settings.defaultPrompts);setError('')}}>恢复全部默认</button>
          </div>
        </>}
      </div>
      <label className="switch"><input type="checkbox" checked={hover} onChange={e=>setHover(e.target.checked)}/>鼠标停留 300 毫秒后分析代码</label>
      <p>优先解释为什么这样改。点图钉可同时保留多个浮窗，拖动标题可移位。切换文件时隐藏已固定的浮窗，返回原文件时恢复。</p>
      <p>只读审查不会修改源文件或 Git 暂存区。协同快照和解释缓存在 %LOCALAPPDATA%\CodeLensAI。</p>
      <h3>常用快捷键</h3>
      <p>Ctrl+O 打开项目　 Ctrl+P 查找文件　 Ctrl+S 保存<br/>J / K 下一处与上一处　 E 切换到编辑　 Esc 收起临时浮窗</p>
      {(isApi||changed||promptOpen||error)&&<div className="engine-actions">
        {error&&<p className="err" role="alert">{error}</p>}
        {invalid&&<button className="prompt-invalid" onClick={()=>{setMode(invalid);setPromptOpen(true)}}>{promptNames[invalid]}提示词不能为空</button>}
        {isApi&&<button className="outline" disabled={busy||!model.trim()} onClick={()=>run(async()=>{setTest(await api.checkApi(selection))})}>检查模型访问</button>}
        {(changed||promptOpen)&&<button className="primary" disabled={busy||!changed||!selection.model||!!invalid} onClick={()=>run(async()=>{
          const saved=await api.configure(selection)
          setSecret('');onConfigured(saved);close()
        })}>保存并使用</button>}
      </div>}
    </>:<>
      {task&&<div className="task-info"><b><Activity size={16}/>{ongoing?'正在协同':'最近完成'} · {task.title}</b>
        {task.notes.map((n,i)=><div key={i}><strong>{n.path}　{n.symbol}</strong><p>{n.reason}</p>{n.verification&&<small>验证记录　{n.verification}</small>}</div>)}
        {!ongoing&&!task.notes.length&&<p>本次没有交接作者说明，悬浮解释将标明原因来自推测。</p>}
      </div>}
      {isApi?<p>当前使用 OpenAI API。修改前记录任务目标和基线，修改后保存完成快照。随后可在差异上悬停或按文件预分析，生成修改原因和风险说明，不需要安装 Codex。</p>:<>
      <h3>从 Codex 发起</h3>
      <p>安装后在新的 Codex 对话中显式选择 codelens-review。技能会在写入前记录基线，完成后交接修改理由和验证结果。每个仓库保留最近一次任务。</p>
      <p>安装将新增用户文件 <code>~/.agents/skills/codelens-review/SKILL.md</code>，需要可用的 Node.js。</p>
      <div className="flex">
        {installed?<b className="good"><CheckCircle2 size={17}/> 协同技能已安装</b>:<button className="primary" disabled={busy} onClick={()=>run(async()=>setInstalled(await api.skill(true)))}>安装协同技能</button>}
        <button className="outline" onClick={()=>run(async()=>{
          await navigator.clipboard.writeText('请使用 $codelens-review 完成本次协同审查。遵循项目修改授权，在第一次写入前建立任务，结束后交接本次修改原因与验证记录。')
          setCopied(true)
        })}>{copied?<Check/>:<Copy/>}{copied?'已复制':'复制协同指令'}</button>
      </div>
      </>}
      {hasProject&&<div className="manual">
        {ongoing?<><h3>手动结束任务</h3>
          <p>{isApi?'保存后可通过 API 分析本次改动。没有作者说明时，修改动机会标为推测。':'若 Codex 正在工作，请等待技能交接。手动结束只保存当前快照，不会生成作者说明。'}</p>
          <div className="flex"><button className="outline" disabled={busy} onClick={()=>run(async()=>{
            if(window.confirm('确定放弃当前任务的基线？不会还原项目代码。')) {await api.cancel(task.id);update('git')}
          })}>取消任务</button><button className="primary" disabled={busy} onClick={()=>run(async()=>{await api.finish(task.id,[]);update('task')})}>保存完成快照</button></div>
        </>:<>
          <h3>手动记录基线</h3>
          <p>请在代码修改前开始。新任务会替换上一次任务的快照。</p>
          <div className="flex"><input placeholder="本次任务目标" maxLength={500} value={title} onChange={e=>setTitle(e.target.value)}/>
            <button className="outline" disabled={!title.trim()||busy} onClick={()=>run(async()=>{
              await api.begin(title.trim());update('all')
            })}>开始记录</button></div>
        </>}
      </div>}
    </>}
    {error&&kind==='task'&&<p className="err">{error}</p>}
    </section>
  </div>
}
