import { diffLines } from 'diff'
import type { Block, Pair, Note, Scope, Task, HoverTarget, AIRequest } from '../electron/types'

export function getBlocks({before, after}: Pair): Block[] {
  const parts = diffLines(before.replace(/\r\n/g,'\n'), after.replace(/\r\n/g,'\n'), {timeout: 800})
  if (!parts) throw new Error('差异量太大，请拆分后审查。')
  const result: Block[] = []
  let old = 1, next = 1, block: Block | undefined
  for (const part of parts) {
    if (!part.removed && !part.added) {
      block = undefined
      old += part.count
      next += part.count
      continue
    }
    if (!block) {
      block = {oldStart:old,newStart:next,oldCount:0,newCount:0,before:'',after:''}
      result.push(block)
    }
    if (part.added) {
      block.after += part.value
      block.newCount += part.count
      next += part.count
    } else {
      block.before += part.value
      block.oldCount += part.count
      old += part.count
    }
  }
  return result
}

export const scopes: Record<Scope,string> = {
  git:'HEAD → 当前工作区', task:'任务开始前 → 任务完成时',
  after:'任务完成时 → 当前工作区', all:'任务开始前 → 当前工作区'
}

export function language(path:string) {
  const suffix = path.toLowerCase().split('.').pop()!
  return ({cs:'C#',js:'JavaScript',ts:'TypeScript',md:'Markdown',py:'Python',json:'JSON',html:'HTML',
    css:'CSS',cpp:'C++',rs:'Rust',java:'Java',go:'Go',sql:'SQL',lua:'Lua'} as Record<string,string>)[suffix] || suffix.toUpperCase()
}

export function noteFor(path:string, p:Pair, h:HoverTarget, task?:Task): Note|undefined {
  if (!task?.finishedAt || !h.block) return
  const b = h.block
  // Keep match conservative. Do not attach a file-level rationale to unrelated methods.
  const start = h.side==='old' ? b.oldStart : b.newStart
  const lines = (h.side==='old' ? p.before : p.after).split('\n')
  const prior = lines.slice(Math.max(0,start-24),start-1).reverse()
  const changes = b.before+'\n'+b.after
  const notes = task.notes.filter(n=>n.path===path && n.symbol)
  const identifier = (n:Note) => n.symbol.replace(/\(.*$/,'').split(/[.:]/).pop()!
  const matches = (line:string) => notes.filter(n=>line.split(/[^\p{L}\p{N}_$]+/u).includes(identifier(n)))
  const exact=matches(changes)
  if(exact.length) return exact.length===1 ? exact[0] : undefined
  for(const line of prior){
    if(!/^\s*(?:(?:public|private|protected|internal|static|async|void|function|def|func|class|const|let|var|export|[A-Z]\w*)\b.*|[a-zA-Z_]\w*\s*\([^;]*\)\s*\{)\s*$/.test(line)) continue
    const found=matches(line)
    if(found.length===1) return found[0]
    if(/\(.*\)/.test(line) && !/[=;]/.test(line)) break
  }
}

export function requestFor(path:string,pair:Pair,h:HoverTarget,editing:boolean,task?:Task):AIRequest{
  const b = h.block
  const line=editing ? h.line : b?.newStart ?? h.line
  const lines=pair.after.split(/\r?\n/)
  const indices=new Set<number>()
  const word=editing ? h.word : ''
  const include=(i:number)=>{ if(i>=0 && i<lines.length) indices.add(i) }
  for(let i=line-36;i<line+Math.min(70,b?.newCount??0)+35;i++) include(i)
  if(word.length>1) {
    for(let i=0;i<lines.length && indices.size<165;i++){
      if(lines[i].includes(word)) { include(i-1); include(i); include(i+1) }
    }
  }
  // Reserve space for the hovered line and the surrounding logic before remote references.
  const distance=(i:number)=>Math.abs(i+1-line)
  const chosen=new Map<number,string>()
  let remaining=14000
  for(const i of [...indices].sort((a,b)=>distance(a)-distance(b))){
    const start=word?Math.max(0,lines[i].indexOf(word)-180):0
    const snippet=(i+1)+' | '+lines[i].slice(start,start+400)
    if(snippet.length+1>remaining)break
    chosen.set(i,snippet)
    remaining-=snippet.length+1
  }
  const context=[...chosen].sort(([a],[b])=>a-b).map(([,snippet])=>snippet).join('\n')
  const oldContext=b&&!editing?pair.before.split(/\r?\n/).slice(Math.max(0,b.oldStart-24),b.oldStart+Math.min(b.oldCount,80)+24).join('\n').slice(0,10000):undefined
  const note=noteFor(path,pair,h,task)
  return {mode:editing?'edit':'review',path,language:language(path),before:b?.before.slice(0,5000)??'',
    after:b?.after.slice(0,5000)??'',line,word,context,oldContext,goal:task?.title,author:note?.reason}
}
