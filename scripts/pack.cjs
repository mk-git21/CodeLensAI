// Assemble an offline, unpacked Windows application from the pinned Electron runtime.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname,'..')
const pkg = require('../package.json')
const output = path.join(root,'release','CodeLensAI')
const app = path.join(output,'resources','app')
const runtime=path.dirname(require('electron'))
fs.mkdirSync(output,{recursive:true})
for (const name of fs.readdirSync(runtime)) {
  if(name==='electron.exe') {
    fs.copyFileSync(path.join(runtime,name),path.join(output,'CodeLensAI.exe'))
  } else fs.cpSync(path.join(runtime,name),path.join(output,name),{recursive:true})
}
fs.mkdirSync(app,{recursive:true})
for(const name of ['dist','dist-electron','skills','node_modules/diff','LICENSE']){
  fs.cpSync(path.join(root,name),path.join(app,name),{recursive:true})
}
// The renderer bundles these dependencies into dist. Keep their notices with the app.
const notices=path.join(app,'licenses')
fs.mkdirSync(notices,{recursive:true})
for(const name of ['lucide-react','monaco-editor','react','react-dom','scheduler']){
  fs.copyFileSync(path.join(root,'node_modules',name,'LICENSE'),path.join(notices,name+'.txt'))
}
fs.copyFileSync(path.join(root,'node_modules/monaco-editor/ThirdPartyNotices.txt'),path.join(notices,'monaco-editor-ThirdPartyNotices.txt'))
const {name,productName,version,author,license,main}=pkg
fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name,productName,version,author,license,main}))
console.log('Windows build:',path.join(output,'CodeLensAI.exe'))
