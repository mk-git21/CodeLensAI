import { app, BrowserWindow, dialog, ipcMain, Menu, session } from 'electron'
import { watchFile, unwatchFile, existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { begin, finish, cancel, inspect, pair, statePath } from './workspace'
import { fileList, readSource, saveSource } from './editor'
import { status, explain } from './codex'
import { modelSettings, configure, checkApi, listModels, getProvider } from './settings'
import type { Scope, Note } from './types'
import type { Session, Desktop } from './api'

const arg = (key:string)=>process.argv.find(a=>a.startsWith('--'+key+'='))?.slice(key.length+3)
const profile=arg('profile-dir')
if(profile) app.setPath('userData',path.resolve(profile))
const lastRepo=path.join(app.getPath('userData'),'repository.txt')
let root=''
let win:BrowserWindow
let observed=''
async function getSession(folder:string,scope:Scope):Promise<Session>{
  const info=await inspect(folder,scope)
  const files=await fileList(info.root)
  return {info,files}
}
function observe(){
  if(observed) unwatchFile(observed)
  observed=statePath(root)
  watchFile(observed,{interval:1100,persistent:false},(curr,prev)=>{
    if(!win.isDestroyed() && (curr.mtimeMs!==prev.mtimeMs||curr.size!==prev.size)) win.webContents.send('task')
  })
}
async function open(picker:boolean) {
  let folder=arg('repo')
  if(picker) {
    const selected=await dialog.showOpenDialog(win,{title:'打开 Git 项目',properties:['openDirectory']})
    if(selected.canceled) return null
    folder=selected.filePaths[0]
  } else if(!folder&&existsSync(lastRepo)) folder=await readFile(lastRepo,'utf8')
  if(!folder) return null
  let result:Session
  try { result=await getSession(folder,'task') }
  catch(error) {
    if((error as Error).message.includes('not a git repository')) throw Error('这个目录还不是 Git 仓库，请选择已有的 Git 项目。')
    throw error
  }
  root=result.info.root
  observe()
  if(picker) await writeFile(lastRepo,root)
  return result
}
async function skill(install:boolean){
  const target=path.join(homedir(),'.agents','skills','codelens-review','SKILL.md')
  const template=await readFile(path.join(app.getAppPath(),'skills','codelens-review','SKILL.md'),'utf8')
  const source=template.replaceAll('{{BRIDGE}}',()=>path.join(__dirname,'bridge.js').replaceAll('\\','/').replaceAll("'","''"))
  if(existsSync(target)){
    const same=(await readFile(target,'utf8'))===source
    if(install&&!same) throw Error('已有不同版本的 codelens-review 技能，未覆盖。请检查用户技能目录。')
    return same
  }
  if(install){
    await mkdir(path.dirname(target),{recursive:true})
    await writeFile(target,source,{flag:'wx'})
  }
  return install
}
const handling:Omit<Desktop,'onTask'|'onFocus'>={
  open,refresh:scope=>getSession(root,scope),compare:(scope,p)=>pair(root,scope,p),
  read:p=>readSource(root,p),save:(p,source,text)=>saveSource(root,p,source,text),
  modelSettings:async ()=>modelSettings(),configure,checkApi,listModels,skill,
  status:async ()=>{
    const settings=modelSettings()
    if(settings.provider==='codex')return status()
    if(settings.keySource==='none')return {connected:false,message:'尚未配置 API Key'}
    getProvider(settings.engineKey)
    return {connected:true,message:'已配置 OpenAI API，可在设置中检查模型访问。'}
  },
  explain:req=>{
    const {efforts,provider,prompts}=modelSettings()
    return explain(req,getProvider(req.engineKey),{effort:efforts[provider],prompts})
  },
  begin:async title=>{await begin(root,title)},
  finish:async (id:string,notes:Note[])=>{await finish(root,notes,id)},
  cancel:async id=>{await cancel(root,id)},
  control:async action=>{
    if(action==='min') win.minimize()
    if(action==='max') win.isMaximized()?win.unmaximize():win.maximize()
    if(action==='close') win.close()
  }
}
app.whenReady().then(async()=>{
  app.setAppUserModelId('local.codelens.ai')
  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false))
  win=new BrowserWindow({width:1500,height:950,minWidth:960,minHeight:620,frame:false,show:false,
    backgroundColor:'#ffffff',webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}})
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  win.webContents.on('will-prevent-unload',event=>{
    const answer=dialog.showMessageBoxSync(win,{type:'warning',buttons:['继续编辑','放弃并退出'],defaultId:0,cancelId:0,message:'仍有未保存的修改，确定退出吗？'})
    if(answer===1) event.preventDefault()
  })
  for(const [key,handler] of Object.entries(handling)){
    ipcMain.handle(key,(event,...args)=>{
      if(event.senderFrame!==win.webContents.mainFrame) throw Error('无效的窗口请求。')
      return Reflect.apply(handler,null,args)
    })
  }
  win.on('focus',()=>win.webContents.send('focus'))
  win.once('ready-to-show',()=>win.show())
  await win.loadFile(path.join(__dirname,'../dist/index.html'))
})
app.on('window-all-closed',()=>{if(observed)unwatchFile(observed); app.quit()})
