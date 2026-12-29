import { execFile } from 'node:child_process'
import { open, readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { Source } from './api'
import { isSensitive, MAX_FILE_BYTES, safePath } from './workspace'

export async function fileList(root:string):Promise<string[]>{
  const {stdout}=await promisify(execFile)('git',['--no-optional-locks','-c','core.fsmonitor=false','ls-files','-z','--cached','--others','--exclude-standard'],{
    cwd:root,windowsHide:true,maxBuffer:64*1024*1024,encoding:'utf8'
  })
  return [...new Set(stdout.split('\0').filter(p=>p&&!isSensitive(p)))].sort()
}

function decode(bytes:Buffer):Source {
  if(bytes.length>MAX_FILE_BYTES || bytes.includes(0)) throw Error('仅支持 512 KiB 以内的 UTF-8 文本。')
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  if(/\r\n/.test(text) && /(^|[^\r])\n/.test(text)) throw Error('文件包含混合换行符，请先在原编辑器中统一。')
  return {text:text.replace(/\r\n/g,'\n'),bom:bytes[0]===239&&bytes[1]===187&&bytes[2]===191,eol:text.includes('\r\n')?'CRLF':'LF'}
}
function encode(source:Source) {
  const line=source.eol==='CRLF'?'\r\n':'\n'
  return Buffer.from((source.bom?'\ufeff':'')+source.text.replace(/\r?\n/g,line))
}
export async function readSource(root:string,file:string):Promise<Source>{
  return decode(await readFile(await safePath(root,file)))
}
export async function saveSource(root:string,file:string,original:Source,text:string):Promise<Source>{
  const data=encode({...original,text})
  if(data.length>MAX_FILE_BYTES || data.includes(0)) throw Error('仅支持 512 KiB 以内的 UTF-8 文本。')
  const handle=await open(await safePath(root,file),'r+')
  try {
    const previous=await handle.readFile()
    if(!previous.equals(encode(original))) throw Error('磁盘中的文件已改变。未覆盖外部修改，请先复制你的改动再重新打开。')
    let n=0
    while(n<data.length) n+=(await handle.write(data,n,data.length-n,n)).bytesWritten
    await handle.truncate(data.length)
    await handle.sync()
    return decode(data)
  } finally { await handle.close() }
}
