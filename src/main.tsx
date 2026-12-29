import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ArrowRight, ArrowRightLeft, Check, ChevronDown, ChevronRight, Columns2, FileCode2, Files, FolderOpen, GitBranch, List, LoaderCircle, Minus, PanelLeft, Pencil, Save, Search, Settings, Sparkles, Square, X } from 'lucide-react'
import type { Change, Connection, Scope, HoverTarget, Pair, Block, AIRequest, ModelSettings } from '../electron/types'
import type { Session, Source } from '../electron/api'
import CodeView from './CodeView'
import { getBlocks, requestFor, language, scopes } from './changes'
import HoverCard, { analyze, message } from './HoverCard'
import Sidebar, { FileIcon, basename } from './Sidebar'
import Panel from './Panel'
import './main.css'

const api=window.desktop
type DocumentState={path:string;pair:Pair;source?:Source;taskMatch?:boolean}
type Jump={line:number;side:'old'|'new'}
type Popup={target:HoverTarget;request:AIRequest;id:number;layer:number;pinned:boolean;view:string;pair:Pair;index:number}
const landing=(b:Block):Jump=>b.newCount?{side:'new',line:b.newStart}:{side:'old',line:b.oldStart}
const anchor=(b:Block):HoverTarget=>({...landing(b),x:0,y:0,word:'',block:b})
function Logo(){return <svg width="26" height="26" viewBox="0 0 32 32" aria-label="CodeLens AI" fill="none">
  <path fill="#5628dd" d="M12 2 0 15v2l12 13 5-6-7-8 7-8z"/>
  <path fill="#8654fc" d="M20 2 32 15v2L20 30l-5-6 7-8-7-8z"/>
</svg>}

function App(){
  const [session,setSession]=useState<Session>()
  const [revision,refreshDoc]=useState(0)
  const [status,setStatus]=useState<Connection>({connected:false,message:'正在检测 Codex'})
  const [pending,setPending]=useState(true)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState('')
  const [file,setFile]=useState('')
  const [doc,setDoc]=useState<DocumentState>()
  const [tabs,setTabs]=useState<string[]>([])
  const [editing,setEditing]=useState(false)
  const [split,setSplit]=useState(false)
  const [search,setSearch]=useState(false)
  const [hidden,setHidden]=useState(false)
  const [panel,setPanel]=useState<'settings'|'task'>()
  const [menu,setMenu]=useState('')
  const [text,setText]=useState('')
  const [notice,setNotice]=useState('')
  const [pos,setPos]=useState([1,1])
  const [jump,setJump]=useState<Jump|null>(null)
  const [hoverEnabled,setHoverEnabled]=useState(localStorage.getItem('hover')!=='off')
  const [cards,setCards]=useState<Popup[]>([])
  const [settings,setSettings]=useState<ModelSettings>()
  const provider=settings?.provider==='openai'?'OpenAI · '+settings.model:'Codex'
  const [marks,mark]=useState<Record<string,number[]>>(()=>JSON.parse(localStorage.getItem('checked')||'{}'))
  const closeTimer=useRef(0),sequence=useRef(0),popupId=useRef(0),preJob=useRef(0)
  const requested=useRef<Jump|null>(null)
  const hold=useRef(false)
  const info=session?.info
  const scope=info?.scope??'git'
  const changes=info?.changes||[]
  const change=changes.find(c=>c.path===file)
  const dirty=!!doc?.source&&text!==doc.source.text
  const workingPair=useMemo(()=>doc?{before:doc.pair.before,after:editing?text:doc.pair.after}:{before:'',after:''},[doc,editing,text])
  const result=useMemo(()=>{try{return {blocks:getBlocks(workingPair),failure:''}}catch(e){return {blocks:[],failure:message(e)}}},[workingPair])
  const blocks=result.blocks
  const job=doc?.taskMatch&&!dirty?info?.task:undefined
  const label=info?basename(info.root):'CodeLens AI'
  const view=editing?'edit':scope==='git'?'git':scope+':'+info?.task?.id
  const belongs=(c:Popup,p:Pair)=>c.request.path===file&&c.view===view&&
    c.pair.before===p.before&&c.pair.after===p.after
  const visible=cards.filter(c=>doc?.path===file&&!!doc.source===editing&&belongs(c,workingPair))
  const top=visible.reduce<Popup|undefined>((last,c)=>!last||last.layer<c.layer?c:last,undefined)
  const activeIndex=Math.max(0,blocks.reduce((n,b,i)=>b.newStart<=pos[0]?i:n,0))
  const active=top&&!top.pinned?top.index:activeIndex
  const key=(c:Change)=>[info?.root,scope,scope==='git'?'':info?.task?.id,c.path,c.stamp].join('|')
  const checked=(c:Change)=>marks[key(c)]||[]
  function toggle(index:number){
    if(!change||change.skip||index<0) return
    const ids=checked(change)
    const values=ids.includes(index)?ids.filter(i=>i!==index):[...ids,index]
    const fresh={...marks,[key(change)]:values}
    const trimmed=Object.fromEntries(Object.entries(fresh).slice(-1000))
    mark(trimmed);localStorage.setItem('checked',JSON.stringify(trimmed))
    close()
  }
  function failure(e:unknown){setNotice(message(e))}
  function detect(){
    api.status().then(setStatus,e=>setStatus({connected:false,message:message(e)}))
  }
  function configure(s:ModelSettings){
    preJob.current++
    setBusy('');close();setCards([]);setSettings(s);detect()
  }
  function enter(){window.clearTimeout(closeTimer.current);hold.current=true}
  function leave(){
    hold.current=false
    window.clearTimeout(closeTimer.current)
    closeTimer.current=window.setTimeout(close,230)
  }
  // File switches dismiss only transient hovers. Pinned components remain mounted with their drafts.
  function close(){
    window.clearTimeout(closeTimer.current);hold.current=false
    setCards(prev=>prev.every(c=>c.pinned)?prev:prev.filter(c=>c.pinned))
  }
  function dismiss(id:number){
    window.clearTimeout(closeTimer.current);hold.current=false
    setCards(prev=>prev.filter(c=>c.id!==id))
  }
  function front(id:number){
    const layer=++popupId.current
    setCards(prev=>prev.filter(c=>c.pinned||c.id===id).map(c=>c.id===id?{...c,layer}:c))
  }
  function pin(id:number,pinned:boolean){
    window.clearTimeout(closeTimer.current)
    setCards(prev=>prev.map(c=>c.id===id?{...c,pinned}:c))
  }
  function hover(h:HoverTarget|null){
    if(hold.current||!hoverEnabled||panel||menu||!doc||!settings) return
    window.clearTimeout(closeTimer.current)
    if(!h){leave();return}
    const index=h.block?blocks.indexOf(h.block):-1
    const existing=visible.find(c=>editing?c.target.line===h.line&&c.target.word===h.word:c.index===index)
    if(existing){if(existing.id!==top?.id)front(existing.id);return}
    const request={...requestFor(file,workingPair,h,editing,job),engineKey:settings.engineKey}
    const id=++popupId.current
    const card={target:h,request,id,layer:id,pinned:false,view,pair:workingPair,index}
    setCards(prev=>[...prev.filter(c=>c.pinned),card])
  }
  function safeToLeave(){
    if(!dirty)return true
    if(!window.confirm('当前文件尚未保存，放弃这些修改吗？'))return false
    return true
  }
  async function load(picker:boolean,desired?:Scope,quiet=false,forceReview=false){
    if(quiet&&dirty)return
    if(!quiet&&!safeToLeave()) return
    const token=++sequence.current
    if(!quiet)setPending(true)
    try{
      const s=desired?await api.refresh(desired):await api.open(picker)
      if(token!==sequence.current||!s)return
      const reset=info?.root!==s.info.root
      const review=forceReview||reset||!editing||!!(s.info.task?.finishedAt&&s.info.task.finishedAt!==info?.task?.finishedAt)
      const first=s.info.changes.find(c=>!c.skip)?.path||s.info.changes[0]?.path||''
      const current=(!reset&&((review&&s.info.changes.some(c=>c.path===file))||(!review&&s.files.includes(file))))?file:first
      if(quiet&&JSON.stringify(s)===JSON.stringify(session)) {
        if(!editing||!file||!doc?.source)return
        const currentSource=await api.read(file)
        if(token!==sequence.current||JSON.stringify(currentSource)===JSON.stringify(doc.source))return
      }
      if(reset){setTabs([]);setHidden(false);setSearch(false);setCards([])}
      close()
      setSession(s);refreshDoc(n=>n+1);setFile(current);setEditing(!review)
      setNotice('')
    }catch(e){failure(e)}finally{if(token===sequence.current)setPending(false)}
  }
  useEffect(()=>{api.modelSettings().then(s=>{setSettings(s);detect()},failure);void load(false)},[])
  useEffect(()=>{
    const changed=api.onTask(()=>{
      if(dirty){setNotice('协同任务有更新。保存当前文件后点击刷新。');return}
      void load(false,'task',true)
    })
    const focus=api.onFocus(()=>{if(session&&!dirty&&!pending)void load(false,scope,true)})
    const unloading=(e:BeforeUnloadEvent)=>{if(dirty)e.preventDefault()}
    window.addEventListener('beforeunload',unloading)
    return ()=>{changed();focus();window.removeEventListener('beforeunload',unloading)}
  })
  useEffect(()=>{
    let valid=true
    preJob.current++
    setBusy('');close();setError('');setDoc(undefined);setJump(null)
    if(!file||!session)return
    const desired=requested.current
    requested.current=null
    async function read(){
      if(!editing&&change?.skip)throw Error(change.skip)
      let pair:Pair,source:Source|undefined,taskMatch=false
      if(editing){
        source=await api.read(file)
        const history=await api.compare('git',file)
        pair={before:history.before.replace(/^\ufeff/,''),after:source.text}
        if(info?.task?.finishedAt){
          const authored=await api.compare('task',file)
          if(authored.after.replace(/^\ufeff/,'')===source.text) {
            pair.before=authored.before.replace(/^\ufeff/,'')
            taskMatch=true
          }
        }
      }else{
        pair=await api.compare(scope,file)
        taskMatch=scope==='task'
      }
      if(!valid)return
      const first=!editing&&getBlocks(pair).at(desired?.line===-1?-1:0)
      const prior=cards.filter(c=>c.pinned&&belongs(c,pair)).sort((a,b)=>b.layer-a.layer)[0]
      const restore=prior?{line:prior.target.line,side:prior.target.side}:null
      setDoc({path:file,pair,source,taskMatch})
      setText(pair.after)
      setTabs(prev=>prev.includes(file)?prev:[...prev,file])
      const position=desired&&desired.line!==-1?desired:(!desired&&restore?restore:first?landing(first):null)
      setJump(position)
      setPos([position?.line??1,1])
    }
    read().catch(e=>{if(valid)setError(message(e))})
    return ()=>{valid=false}
  },[file,revision,editing])
  function select(next:string,edit=editing,at:Jump|null=null){
    if(!session)return
    if(next===file&&edit===editing){close();if(at)setJump(at);return}
    if(!safeToLeave())return
    if(edit&&next&&!session.files.includes(next)){setNotice('该文件在当前工作区已不存在，无法编辑。');return}
    close();requested.current=at
    setFile(next);setEditing(edit);setNotice('')
  }
  function mode(edit:boolean){
    setHidden(false);setSearch(false)
    const path=edit?(file&&session?.files.includes(file)?file:''):(change?file:changes.find(c=>!c.skip)?.path||'')
    select(path,edit,path===file?{side:'new',line:pos[0]}:null)
  }
  function closeTab(name:string){
    const rest=tabs.filter(f=>f!==name)
    if(name===file){
      if(!safeToLeave())return
      const next=rest.filter(p=>editing||changes.some(c=>c.path===p)).at(-1)||''
      setFile(next);close()
    }
    setTabs(rest)
  }
  async function save(){
    if(!dirty||!doc?.source)return
    try{
      const source=await api.save(file,doc.source,text)
      setDoc(current=>current===doc?{...doc,source,taskMatch:false}:current)
      setNotice('已保存 · '+basename(file))
      const s=await api.refresh(scope)
      if(latestText.current===text&&latestFile.current===file){
        setSession(prev=>prev===session?s:prev)
      }
    }catch(e){failure(e)}
  }
  const latestText=useRef(text),latestFile=useRef(file)
  latestText.current=text;latestFile.current=file
  function move(delta:number){
    close()
    const i=active+delta
    if(blocks[i]) {setJump(landing(blocks[i]));setPos([blocks[i].newStart,1]);return}
    const files=changes.filter(c=>!c.skip)
    if(!files.length)return
    const next=files[(files.findIndex(c=>c.path===file)+delta+files.length)%files.length]
    if(next.path!==file)select(next.path,false,delta<0?{side:'new',line:-1}:null)
    else if(blocks.length){
      const b=blocks[delta>0?0:blocks.length-1]
      setJump(landing(b));setPos([b.newStart,1])
    }
  }
  async function preAnalyze(){
    if(!settings)return
    if(busy){preJob.current++;setBusy('');return}
    const id=++preJob.current
    try{
      for(const [i,b] of blocks.entries()){
        if(id!==preJob.current)return
        setBusy((i+1)+' / '+blocks.length)
        await analyze({...requestFor(file,workingPair,anchor(b),false,job),engineKey:settings.engineKey})
      }
      if(id===preJob.current)setNotice('当前文件的改动已分析，悬停即可查看。')
    } catch(e){failure(e)}finally{if(id===preJob.current)setBusy('')}
  }
  function popupPanel(which:'settings'|'task'){
    close();setPanel(which)
  }
  function find(){
    if(!session)return
    if(!editing)mode(true)
    setSearch(true);setHidden(false)
  }
  const menus:Record<string,Array<[string,()=>void]>>={
    文件:[['打开 Git 项目     Ctrl+O',()=>void load(true)],['保存     Ctrl+S',()=>void save()],['关闭窗口',()=>void api.control('close')]],
    编辑:[['进入编辑模式',()=>mode(true)],['查找文件     Ctrl+P',find]],
    视图:[['审查模式',()=>mode(false)],['显示 / 隐藏侧栏',()=>setHidden(!hidden)],['切换单栏 / 双栏',()=>{mode(false);setSplit(!split)}]],
    Git:[['刷新工作区',()=>{if(session)void load(false,scope)}],['协同任务',()=>popupPanel('task')]],
    设置:[['AI 来源与悬浮解释',()=>popupPanel('settings')]]
  }
  useEffect(()=>{
    function keydown(e:KeyboardEvent){
      if(e.key==='Escape'){setMenu('');setPanel(undefined);close();return}
      if(panel||e.target instanceof HTMLInputElement)return
      if(e.ctrlKey&&e.key.toLowerCase()==='o'){e.preventDefault();void load(true)}
      if(e.ctrlKey&&e.key.toLowerCase()==='p'){e.preventDefault();find()}
      if(!editing&&!e.ctrlKey&&!e.altKey){
        if(e.key==='j')move(1)
        if(e.key==='k')move(-1)
        if(e.key==='e')mode(true)
      }
    }
    window.addEventListener('keydown',keydown)
    return ()=>window.removeEventListener('keydown',keydown)
  })
  return <div className="app" onMouseDown={e=>{
    if(!(e.target as Element).closest('.menus'))setMenu('')
    if(!(e.target as Element).closest('.hovercard'))close()
  }}>
    <div className="titlebar">
      <div className="brand"><Logo/>CodeLens AI</div>
      <div className="menus">{Object.keys(menus).map(name=><div key={name}>
        <button onClick={()=>setMenu(menu===name?'':name)}>{name}</button>
        {menu===name&&<div className="dropdown">{menus[name].map(([item,act])=><button key={item} onClick={()=>{setMenu('');act()}}>{item}</button>)}</div>}
      </div>)}</div>
      <span className="app-title cut" title={info?.root}>{label}</span>
      <div className="win">
        <button aria-label="最小化" onClick={()=>api.control('min')}><Minus/></button>
        <button aria-label="最大化" onClick={()=>api.control('max')}><Square size={14}/></button>
        <button aria-label="关闭" onClick={()=>api.control('close')}><X/></button>
      </div>
    </div>
    <div className="toolbar">
      <button className="branch" onClick={()=>load(true)} title="打开 Git 项目"><GitBranch/><span className="cut">{info?.branch||'打开项目'}</span><ChevronDown size={16}/></button>
      <div className="modes">
        <button className={!editing?'chosen':''} onClick={()=>mode(false)}><ArrowRightLeft/>审查</button>
        <button className={editing?'chosen':''} onClick={()=>mode(true)}><Pencil/>编辑</button>
      </div>
      <div className="spacer"/>
      <button className="task-btn" title="管理协同任务" onClick={()=>popupPanel('task')}><Sparkles size={16}/>{info?.task&&!info.task.finishedAt?'协同记录中':'协同任务'}</button>
      <button className="connection" onClick={()=>popupPanel('settings')} title={status.message}><i className={status.connected?'online':'offline'}/>{settings?.provider==='openai'?(status.connected?'OpenAI API · '+settings.model:'配置 OpenAI API'):status.connected?'Codex 已连接':'检测 Codex'}</button>
      <button aria-label="设置" onClick={()=>popupPanel('settings')}><Settings/></button>
    </div>
    <div className="workspace">
      <nav>
        <button title="资源管理器" className={editing&&!search?'act':''} onClick={()=>mode(true)}><Files/></button>
        <button title="查找文件 (Ctrl+P)" className={search?'act':''} onClick={find}><Search/></button>
        <button title="Git 工作区" onClick={()=>{if(!session)return;setSearch(false);setHidden(false);void load(false,'git',false,true)}}><GitBranch/></button>
        <button title="改动审查" className={!editing?'act':''} onClick={()=>mode(false)}><ArrowRightLeft/></button>
        <button title="协同任务" onClick={()=>popupPanel('task')}><Sparkles/></button>
        <div className="spacer"/>
        <button title="切换侧栏" onClick={()=>setHidden(!hidden)}><PanelLeft size={18}/></button>
      </nav>
      {session&&!hidden&&<Sidebar key={info?.root+String(editing)} session={session} editing={editing} search={search}
        selected={file} open={p=>select(p)} progress={c=>checked(c).length} refresh={()=>load(false,scope)} task={()=>popupPanel('task')}/>}
      <main>
      {session&&<><div className="tabs">{tabs.filter(p=>editing||changes.some(c=>c.path===p)).map(p=><div key={p} className={'tab '+(p===file?'current':'')}>
        <button title={p} onClick={()=>select(p)}><FileIcon name={p}/><span className="cut">{basename(p)}{p===file&&dirty?' •':''}</span></button>
        <button title="关闭标签" onClick={()=>closeTab(p)}><X size={15}/></button>
      </div>)}</div>
      <div className="subbar">
        {editing?<><div className="crumb" title={file}>{file.split('/').map((part,i)=><span key={i}>{i!==0&&<ChevronRight size={14}/>}{part}</span>)}</div><div className="spacer"/>
          <button className="outline" disabled={!dirty} title="Ctrl+S" onClick={save}><Save/>保存</button></>:<>
          <select aria-label="对比范围" value={scope} onChange={e=>void load(false,e.target.value as Scope)}>
            {(Object.keys(scopes) as Scope[]).filter(s=>s==='git'||(info?.task&&(s==='all'||!!info.task.finishedAt))).map(s=><option key={s} value={s}>{scopes[s]}</option>)}
          </select>
          <div className="spacer"/>
          {!!blocks.length&&<button className="pre" title={'通过 '+provider+' 分析本文件全部改动，使用对应额度'} onClick={preAnalyze}>{busy?<LoaderCircle className="spin"/>:<Sparkles/>}{busy?'停止 '+busy:'预分析本文件'}</button>}
          <div className="toggle"><button className={!split?'active':''} onClick={()=>{close();setSplit(false)}}><List/>单栏</button>
          <button className={split?'active':''} onClick={()=>{close();setSplit(true)}}><Columns2/>双栏</button></div>
        </>}
      </div></>}
      <section className="canvas">
      {!session?<div className="welcome">
        <div className="mark"><Logo/></div>
        <h1>CodeLens AI</h1>
        <p>打开 Git 项目，悬停在改动上查看为什么这样改。</p>
        <div className="flex"><button className="primary" onClick={()=>load(true)}><FolderOpen/>打开项目</button><button className="outline" onClick={()=>popupPanel('task')}><Sparkles/>配置协同</button></div>
        <small>代码片段会通过 {provider} 分析，可在设置中关闭悬浮解释。</small>
      </div>:error?<div className="empty">{error}</div>:!file?<div className="empty"><FileCode2 size={36}/>
        <h3>{editing?'选择左侧文件开始编辑':changes.length?'选择一个改动文件':'当前对比范围没有改动'}</h3>
        {!editing&&<button className="outline" onClick={()=>mode(true)}>浏览项目文件</button>}</div>
        :doc&&doc.path===file&&!!doc.source===editing?<>
          <CodeView key={file} highlight={top?.target} editing={editing} path={file} pair={doc.pair} blocks={blocks} split={split} goTo={jump}
            onEdit={t=>{if(t!==text){close();setText(t);sequence.current++;setPending(false);setNotice('')}}}
            onHover={hover} onPosition={(line,col)=>setPos([line,col])} onSave={save}/>
        </>:<div className="empty"><LoaderCircle className="spin"/></div>}
      {pending&&<div className="loading"/>}
      {(notice||result.failure)&&<div className="notice">{notice||result.failure}<button onClick={()=>setNotice('')}><X size={15}/></button></div>}
      </section>
      </main>
    </div>
    <div className="statusbar">
      <span>{editing?<GitBranch/>:<FileCode2/>}{editing?info?.branch:'只读审查'}</span>
      {!editing&&change&&!change.skip&&<div className="movement">
        <button onClick={()=>move(-1)} title="K"><ArrowLeft/>上一处</button>
        <button className="blue" onClick={()=>toggle(active)}><Check/>{checked(change).includes(active)?'取消已审':'标记已审'}</button>
        <button onClick={()=>move(1)} title="J">下一处<ArrowRight/></button>
      </div>}
      <div className="spacer"/>
      {editing&&file&&<span>行 {pos[0]}，列 {pos[1]}</span>}
      <span>{file&&language(file)}</span><span>UTF-8{doc?.source?.bom?' BOM':''}</span><span>{doc?.source?.eol??''}</span>
    </div>
    <div className="floating-layer">
      {cards.map(card=><HoverCard key={card.id} target={card.target} request={card.request}
        visible={visible.includes(card)} pinned={card.pinned} layer={card.layer} provider={provider}
        reviewed={!!change&&checked(change).includes(card.index)} enter={enter} leave={leave}
        onFront={()=>front(card.id)} close={()=>dismiss(card.id)} pin={state=>pin(card.id,state)}
        edit={()=>select(file,true,{line:card.target.block?.newStart||card.target.line,side:'new'})}
        mark={()=>toggle(card.index)} go={line=>{close();setJump({line,side:'new'})}}/>)}
    </div>
    {panel&&settings&&<Panel kind={panel} hasProject={!!session} task={info?.task} status={status} detect={detect}
      settings={settings} onConfigured={configure}
      hover={hoverEnabled} setHover={v=>{setHoverEnabled(v);localStorage.setItem('hover',v?'on':'off')}}
      close={()=>setPanel(undefined)} update={s=>{setPanel(undefined);void load(false,s)}}/>}
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
