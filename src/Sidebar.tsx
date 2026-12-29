import { useMemo, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronRight, FileCode2, Folder, FolderOpen, RefreshCw, Search } from 'lucide-react'
import type { Session } from '../electron/api'
import type { Change } from '../electron/types'

export const basename=(file:string)=>file.split(/[\\/]/).pop()!
export function FileIcon({name}:{name:string}){
  const ext=name.split('.').pop()
  return ext==='cs'?<b className="cs">C#</b>:<FileCode2 size={16} color={ext==='ts'?'#2563eb':'#778398'}/>
}
type Tree={dirs:Map<string,Tree>;leaves:string[]}
function tree(files:string[]) {
  const root:Tree={dirs:new Map(),leaves:[]}
  for(const file of files){
    const parts=file.split('/')
    let node=root
    for(const part of parts.slice(0,-1)){
      if(!node.dirs.has(part))node.dirs.set(part,{dirs:new Map(),leaves:[]})
      node=node.dirs.get(part)!
    }
    node.leaves.push(file)
  }
  return root
}
type Props={
  session:Session;editing:boolean;search:boolean;selected:string;open:(file:string)=>void
  progress:(change:Change)=>number;refresh:()=>void;task:()=>void
}
export default function Sidebar({session,editing,search,selected,open,progress,refresh,task}:Props) {
  const [query,setQuery]=useState('')
  const [expanded,setExpanded]=useState<Record<string,boolean>>({})
  const {changes,task:job,scope}=session.info
  const lookup=useMemo(()=>new Map(changes.map(c=>[c.path,c])),[changes])
  const files=useMemo(()=>editing?session.files:changes.map(c=>c.path),[editing,session])
  const data=useMemo(()=>tree(files),[files])
  const total=changes.reduce((s,c)=>s+(c.skip?0:c.blocks||1),0)
  const done=changes.reduce((s,c)=>s+progress(c),0)
  function leaf(file:string,level:number){
    const change=lookup.get(file)
    const checked=change&&progress(change)>=(change.blocks||1)
    return <button key={file} title={file+(change?.skip?' · '+change.skip:'')} onClick={()=>open(file)}
      className={'leaf '+(selected===file?'selected ':'')+(change?.skip?'dim':'')} style={{paddingLeft:Math.min(level*14,62)+8}}>
      <FileIcon name={file}/><span className="cut">{basename(file)}</span>
      {editing ? change&&<small>{change.kind}</small> : checked?<CheckCircle2 className="done" size={15}/>:<i className={change?.skip?'ignored':'dot'}/>}
    </button>
  }
  function render(node:Tree,prefix='',level=0):React.ReactNode {
    return <>
      {[...node.dirs].map(([name,child])=>{
        let full=prefix+name+'/',label=name
        while(!editing&&child.dirs.size===1&&!child.leaves.length){
          const [n,next]=[...child.dirs][0]
          full+=n+'/'
          label+='/'+n
          child=next
        }
        const unfolded=expanded[full]??(!editing||selected.startsWith(full))
        return <div key={full}>
          <button title={label} className="folder" style={{paddingLeft:Math.min(level*14,62)+3}}
            onClick={()=>setExpanded({...expanded,[full]:!unfolded})}>
            {unfolded?<ChevronDown size={15}/>:<ChevronRight size={15}/>}
            {unfolded?<FolderOpen/>:<Folder/>}<span className="cut">{label}</span>
          </button>
          {unfolded&&render(child,full,level+1)}
        </div>
      })}
      {node.leaves.map(f=>leaf(f,level))}
    </>
  }
  return <aside className="sidebar">
    <div className="sidebar-head">
      <div className="row"><h3>{search?'查找文件':editing?'资源管理器':'本次改动'}</h3><button title="刷新" onClick={refresh}><RefreshCw size={16}/></button></div>
      {search?<label className="search"><Search size={16}/><input autoFocus value={query} placeholder="输入文件名或路径" onChange={e=>setQuery(e.target.value)}/></label>:
        !editing&&<>
          <div className="stats"><span>{changes.length} 个文件</span>
            <b className="added">+{changes.reduce((s,c)=>s+c.added,0)}</b>
            <b className="removed">−{changes.reduce((s,c)=>s+c.removed,0)}</b>
          </div>
          <div className="progress-label">已审 {done} / {total} <span>处</span></div>
          <div className="track"><i style={{width:(total?done/total*100:0)+'%'}}/></div>
        </>}
      {job&&scope!=='git'&&!editing&&<button className="task-tag" onClick={task} title={job.title}><span className="cut">{job.title}</span><ChevronRight size={15}/></button>}
    </div>
    <div className="filetree">
    {search ? files.filter(p=>p.toLowerCase().includes(query.toLowerCase())).slice(0,300).map(f=><div key={f}>{leaf(f,0)}<small className="result-path">{f}</small></div>):render(data)}
    {!files.length&&<div className="no-files">没有{editing?'可见文件':'待审查的改动'}</div>}
    </div>
  </aside>
}
