// End-to-end check in a temporary worktree. The --live flag sends only the test fixture to Codex.
const { _electron: electron } = require('playwright-core')
const {execFileSync} = require('node:child_process')
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const live=process.argv.includes('--live')
const pinned=process.argv.includes('--pinned')
const api=process.argv.includes('--api')
if((api&&pinned)||((api||pinned)&&(live||process.argv.includes('--installed')))) throw Error('Run --pinned and --api separately without --live or --installed')
const tmp=fs.mkdtempSync(path.resolve('.test-smoke-'))
const root=path.join(tmp,'Example')
fs.mkdirSync(root)
const profile=path.join(tmp,'profile')
const fakeKey=api?'test-'+require('node:crypto').randomUUID().slice(0,10):''
const apiModel='gpt-6.2-astra'
const env={...process.env,CODELENS_DATA_DIR:tmp}
if(api){
  for(const key of Object.keys(env)) if(/^(OPENAI|CODEX)_/i.test(key)) delete env[key]
  env.CODEX_HOME=path.join(tmp,'empty-codex')
  fs.mkdirSync(env.CODEX_HOME)
  env.CODELENSAI_CACHE_DIR=path.join(tmp,'api-cache')
}
delete env.ELECTRON_RUN_AS_NODE
const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8'})
const program=path.resolve('release','CodeLensAI','CodeLensAI.exe')
const bridge=path.join(path.dirname(program),'resources','app','dist-electron','bridge.js')
const task=(args,input)=>JSON.parse(execFileSync(process.execPath,[bridge,...args,'--repo',root],{input,env,windowsHide:true,encoding:'utf8'}))
const file='App/LoginSceneController.cs'
const code=path.join(root,file)
fs.mkdirSync(path.dirname(code))
const before=[
'class LoginSceneController','{','    private bool startupRecorded;','',
'    void OnLogin(string openId)','    {','        BindAccount(openId);','        TrackStartup(openId);','    }','',
'    void OnHomeReady()','    {','        OpenHome();','    }','}',''].join('\r\n')
const after=before.replace('        TrackStartup(openId);','        if (startupRecorded) return;\r\n        startupRecorded = true;\r\n        TrackStartup(openId);')
  .replace('        OpenHome();','        if (!startupRecorded)\r\n        {\r\n            startupRecorded = true;\r\n            TrackStartup(string.Empty);\r\n        }\r\n        OpenHome();')
git('init','-q','-b','main')
fs.writeFileSync(code,before)
git('add','.')
git('-c','user.email=test@example.com','-c','user.name=Tests','-c','commit.gpgsign=false','commit','-qm','fixture')
fs.writeFileSync(path.join(root,'personal.ts'),'const previous = 1')
const job=task(['start','--goal','登录与首页加载同时进行时只上报一次启动事件'])
fs.writeFileSync(code,after)
fs.writeFileSync(path.join(root,'Analytics.cs'),'class Analytics {}')
const notes=[{path:file,symbol:'OnLogin',reason:'避免登录晚到时重复上报启动事件。'}]
task(['finish','--task',job.id],JSON.stringify(notes))

// Only the disposable --pinned process gets this mock. Keep actual Monaco hover, IPC and card state.
function mockExplain(app){
  return app.evaluateHandle(({ipcMain})=>{
    const calls=[]
    ipcMain.removeHandler('explain')
    ipcMain.handle('explain',(_,{mode,line,question,after})=>{
      calls.push([mode,line,question||''])
      const login=after.includes('if (startupRecorded)')
      return {
        title:login?'登录回调防重':'首页先就绪',
        summary:mode==='ask'?'仍会先调用 BindAccount。':login?'已有启动记录时提前返回。':'登录未完成时先上报访客启动。',
        before:login?'每次登录都上报。':'直接打开首页。',after:login?'只记录一次启动。':'先检查启动标记。',
        risk:'',reason:'',references:[]
      }
    })
    return calls
  })
}

async function pinnedCheck(calls,page,shot,guard){
  const cards=page.locator('.hovercard:visible')
  const first=cards.filter({hasText:'登录回调防重'})
  const second=cards.filter({hasText:'首页先就绪'})
  const pinnedButton='button[title="取消固定"]'
  const width=await page.evaluate(()=>innerWidth)
  async function pin(line,card,right){
    await line.hover({position:{x:165,y:10}})
    await card.locator('.summary').waitFor()
    if(!right)await card.getByRole('button',{name:'固定浮窗',exact:true}).click()
    const box=await card.boundingBox()
    const head=await card.locator('header').boundingBox()
    const x=head.x+55,y=head.y+head.height/2
    const left=right?width-box.width-20:20
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+left-box.x,y+175-box.y,{steps:12})
    await page.mouse.up()
    await card.locator(pinnedButton).waitFor()
    assert.ok(Math.abs((await card.boundingBox()).x-left)<3,'drag the pinned card by its title')
    await card.getByRole('button',{name:'追问',exact:true}).click()
    return card.locator('.question input')
  }
  const question='是否仍会绑定账号？',draft='如果首页先完成呢？'
  const field=await pin(guard,first,false)
  await field.fill(question)
  await field.press('Enter')
  await first.locator('.reply').waitFor()
  const home=page.locator('.view-line').filter({hasText:'if (!startupRecorded)'}).first()
  await (await pin(home,second,true)).fill(draft)
  const positions=()=>Promise.all([first,second].map(async card=>{
    await card.locator(pinnedButton).waitFor()
    const {x,y}=await card.boundingBox()
    return [Math.round(x),Math.round(y)]
  }))
  const saved=await positions()
  assert.equal(await cards.count(),2)
  await shot('pinned-both')
  await page.locator('.tab button[title="Analytics.cs"]').click()
  await page.locator('.view-line').filter({hasText:'class Analytics'}).first().waitFor()
  assert.equal(await cards.count(),0)
  await shot('pinned-hidden')
  await page.locator('.tab button[title="'+file+'"]').click()
  await guard.waitFor()
  assert.deepEqual(await positions(),saved)
  assert.equal(await first.locator('.reply').innerText(),'仍会先调用 BindAccount。')
  assert.equal(await second.locator('.question input').inputValue(),draft)
  await shot('pinned-restored')
  await second.getByRole('button',{name:'关闭浮窗',exact:true}).click()
  await second.waitFor({state:'hidden'})
  assert.equal(await cards.count(),1)
  assert.equal(await first.locator('.reply').innerText(),'仍会先调用 BindAccount。')
  await shot('pinned-close-one')
  assert.deepEqual(await calls.jsonValue(),[['review',8,''],['ask',8,question],['review',15,'']])
  await calls.dispose()
}

const promptTabs={review:'改动审查',edit:'编辑解释',ask:'追问'}
const markers={review:'测试：解释改动动机。',edit:'测试：说明变量用途。',ask:'测试：结合上一轮回答。'}

// Exercise the production settings, encryption, IPC, cache and response parser. Never call a real endpoint.
function mockOpenAI(app){
  return app.evaluateHandle(({app,net,session},{profile,model,key,file,markers})=>{
    if(app.getPath('userData')!==profile) throw Error('API test needs an isolated profile')
    const calls=[]
    // Keep even an unintended native request from reaching OpenAI in this isolated process.
    session.defaultSession.webRequest.onBeforeRequest({urls:['https://api.openai.com/*']},(_,cb)=>cb({cancel:true}))
    const mockFetch=async(url,options={})=>{
      if(new Headers(options.headers).get('authorization')!=='Bearer '+key) return new Response(null,{status:401})
      if(url==='https://api.openai.com/v1/models'&&(options.method||'GET')==='GET'){
        calls.push('models')
        const data=['gpt-4.1-mini',model,'gpt-4.1'].map(id=>({id,object:'model',created:1,owned_by:'openai'}))
        return Response.json({object:'list',data})
      }
      if(url==='https://api.openai.com/v1/models/'+model&&(options.method||'GET')==='GET'){
        calls.push('model')
        return Response.json({id:model,object:'model'})
      }
      if(url!=='https://api.openai.com/v1/responses'||options.method!=='POST') throw Error('Unexpected mock request')
      const body=JSON.parse(options.body),input=JSON.parse(body.input),format=body.text.format
      if(body.model!==model||body.store!==false||body.tools.length||options.body.includes(key)||input.path!==file||
        format.type!=='json_schema'||!format.strict||!format.schema.required.includes('references')) throw Error('Invalid API request')
      const applied=Object.keys(markers).filter(mode=>body.instructions.includes(markers[mode]))
      if(body.reasoning?.effort!=='high'||applied.length!==1||applied[0]!==input.mode)
        throw Error('Expected high reasoning and only the custom prompt for '+input.mode)
      if(input.mode==='review'&&input.goal==='只改首页调用'&&!input.author)calls.push('manual-review')
      else calls.push(input.mode)
      const summary={
        review:'启动已记录时跳过重复上报。',ask:'仍会先调用 BindAccount。',edit:'启动标记控制是否再次上报。'
      }[input.mode]
      const result={title:'启动事件',summary,before:'每次上报',after:'只上报一次',reason:'',risk:'',references:[]}
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]})
    }
    globalThis.fetch=net.fetch=mockFetch
    if(net.fetch!==mockFetch||globalThis.fetch!==mockFetch)throw Error('Unable to install isolated API mocks')
    return calls
  },{profile,model:apiModel,key:fakeKey,file,markers})
}

async function apiCheck(calls,page,shot,guard,token,reopened){
  const settings=()=>page.evaluate(()=>window.desktop.modelSettings())
  const panel=page.locator('.panel')
  const button=name=>panel.getByRole('button',{name,exact:true})
  const password=panel.locator('.api-fields input[type=password]')
  const picker=panel.locator('button[aria-label="选择模型"]:enabled')
  const effort=panel.locator('select[aria-label="推理强度"]')
  const prompt=panel.locator('textarea[aria-label="提示词"]')
  const tab=mode=>panel.getByText(promptTabs[mode],{exact:true})
  const initial=await settings()
  const defaults=initial.defaultPrompts
  const custom=Object.fromEntries(Object.keys(markers).map(mode=>[mode,defaults[mode]+'\n'+markers[mode]]))
  assert.deepEqual(initial.efforts,{openai:reopened?'high':'default',codex:'low'})
  assert.deepEqual(initial.prompts,reopened?custom:defaults)
  assert.equal(initial.provider,reopened?'openai':'codex')
  assert.equal(initial.keySource,reopened?'saved':'none')
  await page.getByRole('button',{name:'设置',exact:true}).last().click()
  if(!reopened){
    await button('OpenAI API').click()
    await password.fill(fakeKey)
    await password.press('Tab')
  }else{
    assert.equal(await button('OpenAI API').getAttribute('aria-pressed'),'true')
    assert.ok(!(await password.inputValue()),'the saved key must not be rendered')
  }
  await picker.waitFor()
  assert.equal((await picker.locator('.cut').innerText()).trim(),apiModel)
  assert.deepEqual(await calls.jsonValue(),['models'])
  await picker.click()
  const search=panel.getByPlaceholder('搜索模型',{exact:true})
  const options=panel.getByRole('listbox').getByRole('option')
  const mini=options.filter({hasText:'gpt-4.1-mini'})
  const astra=options.filter({hasText:apiModel})
  await mini.waitFor()
  await astra.waitFor()
  await search.fill(reopened?'astra':'mini')
  await (reopened?mini:astra).waitFor({state:'hidden'})
  assert.equal(await options.count(),1)
  await shot(reopened?'api-models-saved-key':'api-models-search')
  await (reopened?astra:mini).click()
  assert.equal((await picker.locator('.cut').innerText()).trim(),reopened?apiModel:'gpt-4.1-mini')
  if(!reopened){
    await button('手动输入').click()
    const model=panel.getByLabel('模型 ID')
    assert.equal(await model.inputValue(),'gpt-4.1-mini')
    await model.fill(apiModel)
  }
  await button('检查模型访问').click()
  await panel.locator('.api-fields .good').waitFor()
  assert.equal(await effort.inputValue(),reopened?'high':'default')
  if(reopened) await shot('api-restored')
  else{
    await effort.selectOption('high')
    await button('编辑提示词').click()
    for(const mode of Object.keys(promptTabs)){
      await tab(mode).click()
      assert.equal(await prompt.inputValue(),defaults[mode])
      await prompt.fill(custom[mode])
    }
  }
  await button(reopened?'关闭面板':'保存并使用').click()
  await panel.waitFor({state:'hidden'})
  const disk=fs.readFileSync(path.join(profile,'ai-settings.json'),'utf8')
  const encrypted=JSON.parse(disk).encryptedKey
  assert.ok(encrypted&&!disk.includes(fakeKey)&&!Buffer.from(encrypted,'base64').includes(fakeKey),'cleartext key persisted')
  const current=await settings()
  assert.equal(current.provider,'openai')
  assert.equal(current.model,apiModel)
  assert.equal(current.keySource,'saved')
  assert.deepEqual(current.efforts,{openai:'high',codex:'low'})
  assert.deepEqual(current.prompts,custom)
  assert.ok(!JSON.stringify(current).includes(fakeKey)&&!('key' in current)&&!('encryptedKey' in current))
  const card=page.locator('.hovercard:visible')
  if(reopened){
    await page.locator('.modes').getByText('编辑').click()
    await page.locator('.cl-added-marker').first().waitFor({state:'attached'})
    await guard().waitFor()
    if(await token().count()) await token().hover()
    else await guard().hover({position:{x:145,y:10}})
  }else{
    await page.locator('.pre').click()
    await page.locator('.notice').filter({hasText:'当前文件的改动已分析'}).waitFor()
    await guard().hover({position:{x:145,y:10}})
  }
  await card.getByRole('button',{name:'固定浮窗',exact:true}).click()
  assert.equal(await card.locator('.summary').innerText(),reopened?'启动标记控制是否再次上报。':'启动已记录时跳过重复上报。')
  if(!reopened){
    await card.getByRole('button',{name:'追问',exact:true}).click()
    const field=card.locator('.question input')
    await field.fill('是否仍会绑定账号？')
    await field.press('Enter')
    assert.equal(await card.locator('.reply').innerText(),'仍会先调用 BindAccount。')
  }
  await shot(reopened?'api-edit':'api-review-ask')
  if(reopened){
    await card.getByRole('button',{name:'关闭浮窗',exact:true}).click()
    await page.locator('.modes').getByText('审查').click()
    await page.locator('.task-btn').click()
    await panel.getByPlaceholder('本次任务目标').fill('只改首页调用')
    await button('开始记录').click()
    await page.locator('.task-btn').filter({hasText:'协同记录中'}).waitFor()
    // Include one watchFile interval to verify that the background refresh uses the task baseline.
    await page.waitForTimeout(1800)
    assert.equal(await page.locator('.subbar select').inputValue(),'all')
    assert.equal(await page.locator('.leaf').count(),0)
    assert.equal(fs.readFileSync(code,'utf8'),after)
    fs.writeFileSync(code,after.replace('OpenHome();','OpenHomeOnce();'))
    await page.locator('.task-btn').click()
    await button('保存完成快照').click()
    await page.locator('.task-tag').filter({hasText:'只改首页调用'}).waitFor()
    await page.locator('.view-line').filter({hasText:'OpenHomeOnce();'}).first().waitFor()
    assert.equal(await page.locator('.leaf').count(),1)
    await page.locator('.pre').click()
    await page.locator('.notice').filter({hasText:'当前文件的改动已分析'}).waitFor()
    await page.getByRole('button',{name:'设置',exact:true}).last().click()
    await picker.waitFor()
    await button('本机 Codex').click()
    assert.equal(await effort.inputValue(),'low')
    await effort.selectOption('medium')
    await button('OpenAI API').click()
    await picker.waitFor()
    assert.equal(await effort.inputValue(),'high')
    await button('编辑提示词').click()
    await tab('review').click()
    assert.equal(await prompt.inputValue(),custom.review)
    await shot('api-prompts')
    await button('恢复当前默认').click()
    assert.equal(await prompt.inputValue(),defaults.review)
    for(const mode of ['edit','ask']){
      await tab(mode).click()
      assert.equal(await prompt.inputValue(),custom[mode])
    }
    await button('恢复全部默认').click()
    for(const mode of Object.keys(promptTabs)){
      await tab(mode).click()
      assert.equal(await prompt.inputValue(),defaults[mode])
    }
    await panel.getByLabel('清除保存的密钥').check()
    await button('保存并使用').click()
    await panel.waitFor({state:'hidden'})
    const cleared=await settings()
    assert.equal(cleared.provider,'openai')
    assert.equal(cleared.keySource,'none')
    assert.deepEqual(cleared.prompts,defaults)
    assert.deepEqual(cleared.efforts,{openai:'high',codex:'medium'})
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile,'ai-settings.json'),'utf8')).encryptedKey,undefined)
    assert.equal((await page.evaluate(()=>window.desktop.status())).connected,false)
  }
  assert.deepEqual(await calls.jsonValue(),reopened?['models','model','edit','manual-review','models','models']:['models','model','review','review','ask'])
  await calls.dispose()
}

async function run(reopened=false){
  console.log('Test directory:',tmp)
  const app=await electron.launch({executablePath:program,args:['--repo='+root,'--profile-dir='+profile],env,timeout:20000})
  const page=await app.firstWindow()
  await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.webContents.setBackgroundThrottling(false)
    win.setIgnoreMouseEvents(true)
  })
  page.setDefaultTimeout(12000)
  const errors=[]
  page.on('pageerror',error=>{errors.push(error.message);console.log('Page error:',error.stack?.slice(0,1450))})
  page.on('console',m=>{if(m.type()==='error')console.log('Console:',m.text().slice(0,220))})
  const shot=async name=>page.screenshot({path:path.join(tmp,name+'.png')})
  const button=name=>page.getByRole('button',{name,exact:true}).first()
  const dom=selector=>page.locator(selector).first()
  try {
    await page.waitForLoadState('domcontentloaded')
    const calls=pinned?await mockExplain(app):api?await mockOpenAI(app):null
    if(pinned){
      await page.locator('.leaf').filter({hasText:'Analytics.cs'}).click()
      await page.locator('.view-line').filter({hasText:'class Analytics'}).first().waitFor()
    }
    await page.locator('.leaf').filter({hasText:'LoginSceneController.cs'}).click()
    await dom('.cl-added').waitFor({state:'attached'})
    assert.equal(await page.locator('.leaf').count(),2)
    console.log('Task comparison excludes pre-existing edits.')
    const token=()=>page.locator('.view-line').filter({hasText:'if (startupRecorded)'}).locator('span').getByText('startupRecorded',{exact:true}).last()
    const guard=()=>page.locator('.view-line').filter({hasText:'if (startupRecorded)'}).first()
    await guard().waitFor()
    await page.waitForTimeout(500)
    if(api){
      await apiCheck(calls,page,shot,guard,token,reopened)
      assert.deepEqual(errors,[])
      console.log(reopened?'PASS: API restart, edit, independent task review, per-provider effort, prompt reset and removal of the encrypted test key':'PASS: encrypted test key, mocked review and follow-up')
      return
    }
    await shot('review')
    if(pinned){
      await pinnedCheck(calls,page,shot,guard())
      assert.deepEqual(errors,[])
      console.log('PASS: two draggable pins, answer and draft retained across tabs, independent close, 3 mocked requests')
      return
    }
    if(live){
      await guard().hover({position:{x:145,y:10}})
      await dom('.hovercard:visible').waitFor()
      await button('固定浮窗').click()
      await dom('.hovercard:visible .summary').waitFor({timeout:135000})
      console.log('Review hover:',await dom('.summary').innerText())
      assert.equal(await dom('.hovercard .author').innerText(),notes[0].reason)
      await shot('hover')
      await page.locator('.hovercard footer').getByText('标记已审').click()
      assert.match(await dom('.progress-label').innerText(),/已审 1/)
    }
    await button('双栏').click()
    await dom('.monaco-diff-editor').waitFor()
    await page.waitForTimeout(350)
    await shot('split')
    console.log('Split rendered')
    await button('单栏').click()
    await page.locator('.modes').getByText('编辑').click()
    await guard().waitFor()
    await page.waitForTimeout(500)
    if(live){
      if(await token().count()) await token().hover()
      else await guard().hover({position:{x:145,y:10}})
      await dom('.hovercard:visible').waitFor()
      await button('固定浮窗').click()
      await dom('.hovercard:visible .summary').waitFor({timeout:135000})
      console.log('Editor hover:',await dom('.hovercard:visible strong').innerText(),await dom('.hovercard:visible .summary').innerText())
      await shot('edit-hover')
      await button('关闭浮窗').click()
    }
    await guard().click({position:{x:110,y:11}})
    await page.keyboard.press('End')
    await page.keyboard.insertText(' // reviewed')
    await page.keyboard.press('Control+s')
    await page.waitForFunction(()=>document.querySelector('.notice')?.innerText.includes('已保存'))
    assert.equal(fs.readFileSync(code,'utf8'),after.replace('return;','return; // reviewed'))
    await page.waitForTimeout(450)
    await shot('saved')
    await page.locator('.modes').getByText('审查').click()
    await dom('select').selectOption('after')
    await dom('.cl-removed').waitFor({state:'attached'})
    assert.equal(await page.locator('.leaf').count(),1)
    await shot('after')
    if(process.argv.includes('--installed')){
      await dom('.task-btn').click()
      await page.getByText('协同技能已安装',{exact:true}).waitFor()
      await button('关闭面板').click()
      const next=task(['start','--goal','验证打开软件后收到交接'])
      await page.getByText('协同记录中',{exact:true}).waitFor()
      const extra='PostOpen.ts'
      fs.writeFileSync(path.join(root,extra),'export const enabled = true')
      task(['finish','--task',next.id],JSON.stringify([{path:extra,symbol:'enabled',reason:'验证消息通知'}]))
      await page.locator('.leaf').filter({hasText:extra}).waitFor()
      await page.waitForFunction(()=>document.querySelector('select')?.value==='task')
      assert.equal(await page.locator('.leaf').count(),1)
      await dom('.task-btn').click()
      await page.getByText('验证消息通知',{exact:true}).waitFor()
      console.log('PASS: installed skill path, open app receives start + finish, updated author note')
    }
    assert.deepEqual(errors,[])
    console.log('PASS: packaged Windows, task, diff modes, editor save, after-scope',live?'and live Codex hover':'')
  }catch(error){
    await shot('failed')
    console.log('UI', (await page.locator('body').innerText()).slice(0,550))
    throw error
  }finally{
    // Test a regular user exit so Chromium can flush the profile before our restart.
    const dismiss=page.getByRole('button',{name:'关闭面板',exact:true})
    if(await dismiss.isVisible())await dismiss.click()
    await Promise.all([
      app.waitForEvent('close',{timeout:12000}),
      page.getByRole('button',{name:'关闭',exact:true}).first().click()
    ])
    if(api&&!reopened) {
      const state=JSON.parse(fs.readFileSync(path.join(profile,'Local State'),'utf8'))
      assert.ok(state.os_crypt?.encrypted_key,'missing Windows profile encryption key after exit')
    }
  }
}
run().then(()=>api&&run(true)).catch(e=>{console.error(e);process.exitCode=1})
