export type Scope = 'git' | 'task' | 'after' | 'all'
export type Change = {path:string; added:number; removed:number; kind:'A'|'D'|'M'; skip?:string; blocks?:number; stamp?:string}
export type Note = {path:string; symbol:string; reason:string; verification?:string}
export type Task = {id:string; title:string; startedAt:string; finishedAt?:string; notes:Note[]}
export type Workspace = {root:string; branch:string; changes:Change[]; task?:Task; scope:Scope}
export type Pair = {before:string; after:string}
export type Block = {oldStart:number; oldCount:number; newStart:number; newCount:number; before:string; after:string}
export type HoverTarget = {x:number; y:number; line:number; word:string; endX?:number; side:'old'|'new'; block?:Block}
export type Effort='default'|'none'|'minimal'|'low'|'medium'|'high'|'xhigh'|'max'
export type Prompts=Record<AIRequest['mode'],string>
export type ModelSettings = {
  provider:'codex'|'openai';model:string;keySource:'saved'|'environment'|'none';engineKey:string
  efforts:Record<'openai'|'codex',Effort>;prompts:Prompts;defaultPrompts:Prompts
}
export type ModelSelection = {
  provider:ModelSettings['provider'];model:string;key?:string;forgetKey?:boolean
  efforts?:ModelSettings['efforts'];prompts?:Prompts
}
export function effortChoices(provider:ModelSettings['provider'],model:string):Effort[]{
  const options:Effort[]=['default','low','medium','high','xhigh']
  if(provider==='openai'&&/^gpt-6\.3-astra(?:$|-\d{4}-\d{2}-\d{2}$)/.test(model.trim()))options.push('max')
  return options
}
export type AIRequest = {engineKey?:string;mode:'review'|'edit'|'ask'; path:string; language:string; before:string; after:string; line:number; word:string; context:string; oldContext?:string; goal?:string; author?:string; question?:string; previous?:string}
export type Explanation = {title:string; summary:string; before:string; after:string; risk:string; reason:string; references:{line:number;label:string;detail:string}[]}
export type Connection = {connected:boolean; message:string}
