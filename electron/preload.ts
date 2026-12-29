import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop } from './api'
const call = (name:string,...args:unknown[])=>ipcRenderer.invoke(name,...args)
function listen(name:string,fn:()=>void){
  const listener = ()=>fn()
  ipcRenderer.on(name,listener)
  return ()=>{ ipcRenderer.removeListener(name,listener) }
}
const desktop:Desktop={
  open:picker=>call('open',picker),refresh:scope=>call('refresh',scope),
  compare:(s,p)=>call('compare',s,p),read:p=>call('read',p),
  save:(p,s,t)=>call('save',p,s,t),status:()=>call('status'),explain:req=>call('explain',req),
  modelSettings:()=>call('modelSettings'),configure:selection=>call('configure',selection),
  checkApi:selection=>call('checkApi',selection),listModels:selection=>call('listModels',selection),
  begin:t=>call('begin',t), finish:(id,notes)=>call('finish',id,notes),cancel:id=>call('cancel',id),
  skill:install=>call('skill',install),control:action=>call('control',action),
  onTask:fn=>listen('task',fn),onFocus:fn=>listen('focus',fn)
}
contextBridge.exposeInMainWorld('desktop',desktop)
