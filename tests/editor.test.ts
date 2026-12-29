import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readSource, saveSource } from '../electron/editor'
import { getBlocks, requestFor } from '../src/changes'
import type { Task } from '../electron/types'

test('保存保留 UTF-8 BOM、CRLF 及末尾换行，外部变更不覆盖',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'cl-source-'))
  const file='Demo.cs',full=path.join(root,file)
  t.after(async()=>{await unlink(full); await rmdir(root)})
  await writeFile(full,'\ufeff// 示例\r\nhello\r\n')
  const source=await readSource(root,file)
  assert.deepEqual(source,{text:'// 示例\nhello\n',bom:true,eol:'CRLF'})
  const saved=await saveSource(root,file,source,'// 新\n')
  assert.equal(await readFile(full,'utf8'),'\ufeff// 新\r\n')
  await writeFile(full,'external\n')
  await assert.rejects(saveSource(root,file,saved,'ignore'),/磁盘中的文件已改变/)
  assert.equal(await readFile(full,'utf8'),'external\n')
  await assert.rejects(readSource(root,'../elsewhere.ts'))
})
test('作者说明匹配相应改动，并为独立复核保留新旧上下文',()=>{
  const pair={before:'void Start() {\n  First();\n}\nvoid Stop() {\n  End();\n}',after:'void Start() {\n  Ready();\n}\nvoid Stop() {\n  Pause();\n}'}
  const task:Task={id:'one',title:'启动检查',startedAt:'A',finishedAt:'B',notes:[{path:'Game.cs',symbol:'Start',reason:'等待开始'}]}
  const blocks=getBlocks(pair)
  function request(i:number) {return requestFor('Game.cs',pair,{block:blocks[i],side:'new',line:blocks[i].newStart,x:40,y:40,word:''},false,task)}
  assert.equal(request(0).author,'等待开始')
  assert.equal(request(1).author,undefined)
  assert.match(request(0).oldContext!,/First/)
  assert.match(request(0).context,/2 \|   Ready/)
})

test('高频变量的远端引用不会挤掉悬停行及相邻逻辑',()=>{
  const after=[...Array(198).fill('score = '+'p'.repeat(360)), 'score = points;', ' '.repeat(550)+'if (score === 0) return;'].join('\n')
  const req=requestFor('View.ts',{before:'',after},{x:1,y:2,line:200,side:'new',word:'score'},true)
  assert.ok(req.context.length<=14000)
  assert.match(req.context,/199 \| score = points;\n200 \| +if \(score === 0\) return;/)
})
