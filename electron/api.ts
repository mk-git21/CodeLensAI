import type { Workspace, Scope, AIRequest, Explanation, Connection, Pair, Note, ModelSettings, ModelSelection } from './types'

export type Source = {text:string;bom:boolean;eol:'LF'|'CRLF'}
export type Session = {info:Workspace;files:string[]}
export interface Desktop {
  open:(picker:boolean)=>Promise<Session|null>
  refresh:(scope:Scope)=>Promise<Session>
  compare:(scope:Scope,path:string)=>Promise<Pair>
  read:(path:string)=>Promise<Source>
  save:(path:string,source:Source,text:string)=>Promise<Source>
  modelSettings:()=>Promise<ModelSettings>
  configure:(selection:ModelSelection)=>Promise<ModelSettings>
  checkApi:(selection:ModelSelection)=>Promise<Connection>
  listModels:(selection:ModelSelection)=>Promise<string[]>
  status:()=>Promise<Connection>
  explain:(req:AIRequest)=>Promise<Explanation>
  begin:(title:string)=>Promise<void>
  finish:(id:string,notes:Note[])=>Promise<void>
  cancel:(id:string)=>Promise<void>
  skill:(install:boolean)=>Promise<boolean>
  control:(action:'min'|'max'|'close')=>Promise<void>
  onTask:(cb:()=>void)=>()=>void
  onFocus:(cb:()=>void)=>()=>void
}
declare global {interface Window { desktop:Desktop }}
