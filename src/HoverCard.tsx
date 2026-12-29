import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Check, LoaderCircle, MessageSquare, Pencil, Pin, PinOff, Sparkles, TriangleAlert, X, Link2 } from 'lucide-react'
import type { AIRequest, Explanation, HoverTarget } from '../electron/types'

export function message(error:unknown) {
  return String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')
}

// Reuse completed analyses during this session, with at most two requests in flight.
const pending=new Map<string,Promise<Explanation>>()
const queue:Array<()=>void>=[]
let active=0
export function analyze(request:AIRequest){
  const key=JSON.stringify(request)
  const found=pending.get(key)
  if(found) return found
  const result=new Promise<Explanation>((resolve,reject)=>{
    const start=()=>{
      active++
      window.desktop.explain(request).then(resolve,error=>{pending.delete(key);reject(error)}).finally(()=>{
        active--
        queue.shift()?.()
      })
    }
    if(active<2) start()
    else queue.push(start)
  })
  if(pending.size>=100) pending.delete(pending.keys().next().value!)
  pending.set(key,result)
  return result
}

type Props={
  target:HoverTarget;request:AIRequest;pinned:boolean;reviewed:boolean
  visible:boolean;onFront:()=>void;provider:string;layer:number
  close:()=>void;enter:()=>void;leave:()=>void;pin:(state:boolean)=>void
  edit:()=>void;mark:()=>void;go:(line:number)=>void
}

export default function HoverCard({target,request,pinned,reviewed,visible,onFront,provider,layer,enter,leave,close,pin,edit,mark,go}:Props){
  const [data,setData]=useState<Explanation>()
  const [error,setError]=useState('')
  const [asking,setAsking]=useState(false)
  const [question,setQuestion]=useState('')
  const [turns,setTurns]=useState<{question:string;answer:string}[]>([])
  const [waiting,setWaiting]=useState(false)
  const card=useRef<HTMLDivElement>(null)
  const field=useRef<HTMLInputElement>(null)
  const manual=useRef<{x:number;y:number}>(null)
  const drag=useRef<{x:number;y:number;left:number;top:number;moved:boolean}>(null)
  const editing=request.mode==='edit'
  useEffect(()=>{
    let alive=true
    analyze(request).then(r=>{if(alive)setData(r)},err=>{if(alive)setError(message(err))})
    return ()=>{alive=false}
  },[request])
  function place(){
    const el=card.current!
    const w=el.offsetWidth,h=el.offsetHeight
    const right=target.x+w+34<innerWidth
    const end=Math.max(target.x,Math.min(target.endX??target.x,target.x+210,innerWidth-w-34))
    const x=manual.current?.x??(right?end+18:target.x-w-18)
    const y=manual.current?.y??(target.y-98)
    // Keep the header clear of the draggable Windows title bar.
    const top=Math.max(44,Math.min(innerHeight-h-8,y))
    el.style.left=Math.max(8,Math.min(innerWidth-w-8,x))+'px'
    el.style.top=top+'px'
    el.dataset.side=manual.current?'free':right?'right':'left'
    el.style.setProperty('--tip',Math.min(h-22,Math.max(20,target.y-top))+'px')
  }
  useLayoutEffect(()=>{
    if(!visible){drag.current=null;return}
    place()
    const obs=new ResizeObserver(place)
    obs.observe(card.current!)
    window.addEventListener('resize',place)
    return ()=>{obs.disconnect();window.removeEventListener('resize',place)}
  },[target,visible])
  useLayoutEffect(()=>{
    if(turns.length)field.current?.scrollIntoView({block:'nearest'})
  },[turns.length])
  function startDrag(e:React.PointerEvent<HTMLElement>){
    if(!e.isPrimary||e.button!==0||(e.target as Element).closest('button'))return
    const {left,top}=card.current!.getBoundingClientRect()
    drag.current={x:e.clientX,y:e.clientY,left,top,moved:false}
    e.currentTarget.setPointerCapture(e.pointerId)
    e.preventDefault()
  }
  function moveDrag(e:React.PointerEvent<HTMLElement>){
    const d=drag.current
    if(!d||!e.currentTarget.hasPointerCapture(e.pointerId))return
    const dx=e.clientX-d.x,dy=e.clientY-d.y
    if(!d.moved){
      if(Math.hypot(dx,dy)<3)return
      d.moved=true
      if(!pinned)pin(true)
    }
    manual.current={x:d.left+dx,y:d.top+dy}
    place()
  }
  async function ask(){
    const prompt=question.trim()
    if(!prompt||waiting||!data) return
    pin(true)
    setWaiting(true)
    setError('')
    try {
      const previous=JSON.stringify({analysis:data,turns:turns.slice(-3)})
      const result=await analyze({...request,mode:'ask',previous,question:prompt})
      setTurns(history=>[...history,{question:prompt,answer:result.summary}])
      setQuestion(current=>current.trim()===prompt?'':current)
    } catch(e){setError(message(e))} finally {setWaiting(false)}
  }
  return <div ref={card} className="hovercard" hidden={!visible} style={{zIndex:layer}}
    onMouseEnter={enter} onMouseLeave={leave} onPointerDownCapture={onFront} onMouseDown={e=>e.stopPropagation()}>
    <header onPointerDown={startDrag} onPointerMove={moveDrag} onLostPointerCapture={()=>{drag.current=null}}>
      <Sparkles className="blue" size={22}/>
      <strong>{editing&&target.word ? target.word : data?.title||'代码分析'}</strong>
      <small>{target.side==='old'?'原':''}第 {target.line} 行</small>
      <button aria-label="固定浮窗" aria-pressed={pinned} title={pinned?'取消固定':'固定浮窗'} className={pinned?'blue':''} onClick={()=>pin(!pinned)}>{pinned?<PinOff/>:<Pin/>}</button>
      <button title="关闭" aria-label="关闭浮窗" onClick={close}><X/></button>
    </header>
    <div className="card-scroll">
    <div className="card-topic"><b>{editing?'为什么这样写':'为什么这样改'}</b><span className="ai-chip cut" title={provider}>{provider}</span></div>
    {request.author&&<div className="card-author"><b>作者说明</b><p className="author">{request.author}</p></div>}
    {data?<>
      <div className="card-source">{request.author?'独立分析':'根据代码推测'}</div>
      <p className="summary">{data.summary}</p>
      {editing&&data.reason&&data.reason!==request.author&&data.reason!==data.summary&&<div className="reason"><Link2/><div><b>修改动机 · 推测</b><p>{data.reason}</p></div></div>}
      {!editing&&<div className="compare-info">
        <div><b className="removed">改前</b><span>{data.before||'无'}</span></div>
        <div><b className="added">改后</b><span>{data.after||'无'}</span></div>
      </div>}
      {!editing&&data.risk&&<div className="risk"><TriangleAlert/><div><b>独立复核 · 待验证</b><p>{data.risk}</p></div></div>}
      {editing&&!!data.references.length&&<div className="references"><b>读写位置</b>
        {data.references.map(ref=><button key={ref.line} onClick={()=>go(ref.line)}><span>{ref.label}</span><span>第 {ref.line} 行</span><span>{ref.detail}</span></button>)}
      </div>}
      {turns.map((turn,i)=><div className="card-turn" key={i}>
        <p>{turn.question}</p>
        <p className="reply">{turn.answer}</p>
      </div>)}
      {(asking||editing)&&<form className="question" onSubmit={e=>{e.preventDefault();void ask()}}>
        <input ref={field} placeholder={'追问 '+provider+'…'} onFocus={()=>pin(true)} value={question} onChange={e=>setQuestion(e.target.value)} maxLength={1500}/>
        <button className="primary" title="发送问题" disabled={waiting||!question.trim()}>{waiting?<LoaderCircle className="spin"/>:<ArrowUp/>}</button>
      </form>}
    </>:!error&&<div className="waiting"><LoaderCircle className="spin blue"/>正在分析当前代码，可固定浮窗等待</div>}
    {error&&<p className="err">{error}</p>}
    {!editing&&<footer>
      <button className="outline" disabled={!data} onClick={()=>{pin(true);setAsking(true);requestAnimationFrame(()=>field.current?.focus())}}><MessageSquare/>追问</button>
      <button className="outline" onClick={edit}><Pencil/>编辑</button>
      <button className="primary" onClick={mark}><Check/>{reviewed?'取消已审':'标记已审'}</button>
    </footer>}
    </div>
  </div>
}
