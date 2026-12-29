import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import { apply as installPrompt } from '../src/headless-prompt.js'
import { prepareWorker, clearWorkerState } from '../src/worker-state.js'
import { runHeadless, runScheduledDsh } from '../src/dsh-runner.js'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'im-runner-'))
  const cwd = path.join(home, 'session')
  const bot = { responseRoot: path.join(home, 'lark'), conversationId: 'oc_team' }
  fs.mkdirSync(cwd)
  const { DSH_BIN, DSH_HOME } = process.env
  t.after(() => {
    for (const [key, value] of Object.entries({ DSH_BIN, DSH_HOME })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(home, { recursive: true, force: true })
  })
  process.env.DSH_HOME = home
  process.env.DSH_BIN = path.join(home, 'stub.cjs')
  fs.writeFileSync(process.env.DSH_BIN, `
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    fs.appendFileSync(process.env.DSH_HOME + '/calls', JSON.stringify(args) + '\\n')
    if (args.includes('--help')) process.exit(1)
    function option(name) {
      const i = process.argv.indexOf(name)
      if (i > 0) return process.argv[i+1]
    }
    if (args.at(-1) !== '-' || args.at(-2) !== '--') process.exit(3)
    const text = fs.readFileSync(0, 'utf8')
    if (text === 'hang') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000)
    if (text === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120)
    const patch = option('--patch')
    const rows = patch ? JSON.parse(fs.readFileSync(patch)) : []
    const selection = rows.find(r => r.id === 'agent-default-model')?.config
    const plugin = rows.flatMap(r=>r.insert || []).find(p=>p.id === 'im-task-prompt')
    const file = plugin?.config.file
    const system = file && fs.readFileSync(file, 'utf8')
    const detail = { hasAdapter: rows.some(r=>r.id === 'llm-pi-ai'), patch, file, plugin: plugin?.name, selection, system, mode: file && fs.statSync(file).mode & 0o777 }
    if (text === 'slow') {
      fs.writeSync(3, 'ready')
      const end = Date.now() + 3000
      while (!fs.existsSync('fast.json') && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      if (!fs.existsSync('fast.json')) process.exit(2)
    }
    if (text.length < 64) fs.writeFileSync(text + '.json', JSON.stringify(detail))
    if (text === 'failure') process.exit(1)
    console.log(JSON.stringify({ type: 'final', final: { sessionId: 'task', text } }))
  `)
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const read = task => JSON.parse(fs.readFileSync(path.join(cwd, task + '.json')))
  const run = options => runHeadless({ cwd, ...bot, ...options })
  return { cwd, home, calls, read, bot, run }
}

test('a single patch carries model and system prompt without probing or modifying the task', async t => {
  const { bot, run, read, calls } = fixture(t)
  const selection = { provider: 'test', model: 'flash', reasoningEffort: 'high' }
  const result = await run({ prompt: '测试', systemPrompt: 'IM', profile: 'web', selection })
  assert.deepEqual(result, { ok: true, sessionId: 'task', text: '测试' })
  const detail = read('测试')
  assert.deepEqual(calls(), [[
    '--profile', 'headless', '--patch', detail.patch, '--json',
    '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--', '-',
  ]])
  assert.equal(detail.system, 'IM')
  assert.equal(detail.mode, 0o600)
  assert.deepEqual(detail.selection, selection)
  const dir = path.join(bot.responseRoot, 'state/prompts/oc_team')
  assert.equal(detail.file, path.join(dir, 'prompt.md'))
  assert.equal(detail.patch, path.join(dir, 'worker.patch.yml'))
  assert.match(detail.plugin, /headless-prompt\.js$/)
  assert.equal(fs.readFileSync(detail.file, 'utf8'), 'IM')
  assert.equal(fs.statSync(detail.patch).mode & 0o777, 0o600)
})

test('long prompts reach headless intact via stdin regardless of patch or permission mode', async t => {
  const { run, calls, bot, cwd } = fixture(t)
  const prompt = '--json\n"组内消息"\r\n' + '统计 📊 & | <任务> '.repeat(3500) + '\n尾\n'
  for (const result of [
    await run({ prompt }),
    await runScheduledDsh({ ...bot, cwd, prompt }),
    await run({ prompt, systemPrompt: '归类', permissionMode: 'read-only' }),
  ]) {
    assert.equal(result.ok, true, result.error)
    assert.equal(result.text.length, prompt.length)
    assert.equal(result.text, prompt)
  }
  assert.equal(calls().length, 3)
  for (const args of calls()) {
    assert.deepEqual(args.slice(-2), ['--', '-'])
    assert.ok(args.join(' ').length < 2048)
    assert.doesNotMatch(args.join(' '), /组内消息|统计/)
  }
})

test('an early exit during a large stdin write preserves the child error and releases the chat lock', async t => {
  const { run } = fixture(t)
  const script = process.env.DSH_BIN
  const original = fs.readFileSync(script, 'utf8')
  fs.writeFileSync(script, "console.error('failed before input'); process.exit(7)")
  const result = await run({ prompt: 'x'.repeat(2_000_000), systemPrompt: 'first' })
  assert.equal(result.ok, false)
  assert.match(result.error, /failed before input/)
  fs.writeFileSync(script, original)
  assert.equal((await run({ prompt: 'retry', systemPrompt: 'second' })).ok, true)
})

test('same chat waits for both files to be read, then runs concurrently with its own snapshot', async t => {
  const { run, read, calls } = fixture(t)
  const started = Promise.withResolvers()
  const slow = run({ prompt: 'slow', systemPrompt: 'first', selection: { model: 'a' }, onChild: started.resolve })
  await started.promise
  const fast = run({ prompt: 'fast', systemPrompt: 'second', selection: { model: 'b' } })
  const results = await Promise.all([slow, fast])
  assert.deepEqual(results.map(r => r.ok), [true, true])
  assert.equal(calls().length, 2)
  const a = read('slow'), b = read('fast')
  assert.equal(a.patch, b.patch)
  assert.equal(a.file, b.file)
  assert.deepEqual([a.system, a.selection.model, b.system, b.selection.model], ['first', 'a', 'second', 'b'])
  assert.equal(fs.readFileSync(b.file, 'utf8'), 'second')
  assert.equal(JSON.parse(fs.readFileSync(b.patch)).find(r => r.id === 'agent-default-model').config.model, 'b')
})

test('different chats run concurrently and separate bots never share a directory', async t => {
  const { home, run, read } = fixture(t)
  const started = Promise.withResolvers()
  const slow = run({ prompt: 'slow', systemPrompt: 'first', onChild: started.resolve })
  await started.promise
  const fast = run({ prompt: 'fast', systemPrompt: 'second', conversationId: 'oc_other' })
  assert.ok((await Promise.all([slow, fast])).every(r => r.ok))
  await run({ prompt: 'otherBot', systemPrompt: 'third', responseRoot: path.join(home, 'qq') })
  assert.equal(new Set(['slow', 'fast', 'otherBot'].map(task => read(task).patch)).size, 3)
})

test('failed startup releases the lock and the next patch keeps no provider secrets', async t => {
  const { home, run, read } = fixture(t)
  const dir = path.join(home, 'profiles/web')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), JSON.stringify([{ id: 'llm-pi-ai', config: { apiKey: 'TEST_SECRET' } }]))
  const options = { systemPrompt: 'rules', selection: { provider: 'test', model: 'flash' } }
  assert.equal((await run({ ...options, prompt: 'failure' })).ok, false)
  assert.equal(read('failure').hasAdapter, true)
  assert.doesNotMatch(fs.readFileSync(read('failure').patch, 'utf8'), /TEST_SECRET/)
  assert.equal((await run({ ...options, prompt: 'retry' })).ok, true)
  assert.equal(read('retry').hasAdapter, true)
  assert.equal(read('failure').patch, read('retry').patch)
  assert.doesNotMatch(fs.readFileSync(read('retry').patch, 'utf8'), /TEST_SECRET/)
})

test('scheduled tasks always load the built-in prompt plugin even with cmd-starter installed', async t => {
  const { cwd, home, read, calls, bot } = fixture(t)
  const dir = path.join(home, 'profiles/headless')
  fs.mkdirSync(dir, { recursive: true })
  const manifest = JSON.stringify({ dsh: { profile: { bundles: ['dsh-cmd-starter'] } } })
  fs.writeFileSync(path.join(dir, 'package.json'), manifest)
  const result = await runScheduledDsh({ ...bot, cwd, prompt: 'monitor' })
  assert.equal(result.ok, true)
  assert.equal(calls().length, 1)
  assert.match(read('monitor').plugin, /headless-prompt\.js$/)
  assert.match(read('monitor').system, /定时任务执行规则/)
  assert.equal(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), manifest)
})

test('classification keeps its own rules and read-only permissions', async t => {
  const { run, read, calls } = fixture(t)
  await run({ prompt: 'classify', permissionMode: 'read-only', systemPrompt: '仅归类' })
  assert.equal(calls().length, 1)
  const [args] = calls()
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'read-only')
  assert.equal(read('classify').system, '仅归类')
})

test('a model-only patch does not inject any prompt plugin', async t => {
  const { run, read, calls } = fixture(t)
  const selection = { provider: 'test', model: 'flash' }
  await run({ prompt: 'model', selection })
  assert.equal(calls().length, 1)
  assert.deepEqual(read('model').selection, selection)
  assert.equal(read('model').plugin, undefined)
})

test('a plain task requires neither a probe nor a patch', async t => {
  const { cwd, calls, read } = fixture(t)
  const result = await runHeadless({ cwd, prompt: 'plain' })
  assert.equal(result.ok, true)
  assert.equal(calls().length, 1)
  assert.equal(read('plain').patch, undefined)
})

test('the worker plugin injects the prompt once on the main agent only', t => {
  const { home } = fixture(t)
  const file = path.join(home, 'prompt.md')
  fs.writeFileSync(file, 'rules {{literal}}')
  let created
  installPrompt({ on(event, listener) {
    assert.equal(event, 'agent/created')
    created = listener
  } }, { file })
  const sections = []
  const emit = origin => created({ agent: {
    session: { header: { origin } },
    ctx: { get(name) {
      assert.equal(name, 'systemPrompt')
      return { section: section => sections.push([origin, section.text, section.interpolate]) }
    } },
  } })
  emit('subagent')
  emit('main')
  emit('main')
  assert.deepEqual(sections, [['main', 'rules {{literal}}', false]])
})

test('another host waits for startup and can recover after a crash or timeout', { timeout: 6000 }, async t => {
  const { bot, run, read } = fixture(t)
  const module = new URL('../src/worker-state.js', import.meta.url).href
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { prepareWorker } from ${JSON.stringify(module)}
    const state = await prepareWorker({ ...${JSON.stringify(bot)}, cwd: process.cwd(), systemPrompt: 'first' })
    console.log(state.patch)
    setInterval(() => {}, 1000)
  `], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL') })
  const [line] = await once(child.stdout, 'data')
  const patch = String(line).trim()
  const file = path.join(path.dirname(patch), 'prompt.md')
  const next = run({ prompt: 'next', systemPrompt: 'second' })
  await delay(80)
  assert.equal(fs.readFileSync(file, 'utf8'), 'first')
  child.kill('SIGKILL')
  assert.equal((await next).ok, true)
  assert.equal(read('next').patch, patch)
  assert.equal(fs.readFileSync(file, 'utf8'), 'second')
  const hung = await run({ prompt: 'hang', systemPrompt: 'timeout', timeoutMs: 150 })
  assert.match(hung.error, /timed out/)
  assert.equal((await run({ prompt: 'retry', systemPrompt: 'third' })).ok, true)
  assert.equal(fs.readFileSync(file, 'utf8'), 'third')
})

test('special IDs stay inside their bot root, symlinked locations cannot redirect the worker files', async t => {
  const { home, bot, run, read } = fixture(t)
  const opts = { prompt: 'test', systemPrompt: 'rules' }
  await run({ ...opts, conversationId: 'team/room:one' })
  assert.equal(read('test').file, path.join(bot.responseRoot, 'state/prompts/team%2Froom%3Aone/prompt.md'))
  await assert.rejects(run({ ...opts, conversationId: '..' }))
  await assert.rejects(run({ ...opts, conversationId: '' }))
  const target = path.join(home, 'other')
  fs.mkdirSync(target)
  fs.symlinkSync(target, path.join(bot.responseRoot, 'state/prompts/oc_team'), 'dir')
  await assert.rejects(run(opts))
  assert.deepEqual(fs.readdirSync(target), [])
})

test('moving the workspace does not change the path for a chat', async t => {
  const { home, run, read } = fixture(t)
  await run({ prompt: 'original', systemPrompt: 'a' })
  const moved = path.join(home, 'moved')
  fs.mkdirSync(moved)
  await run({ cwd: moved, prompt: 'next', systemPrompt: 'b' })
  const next = JSON.parse(fs.readFileSync(path.join(moved, 'next.json')))
  assert.equal(read('original').patch, next.patch)
  assert.equal(read('original').file, next.file)
  assert.equal(fs.readFileSync(next.file, 'utf8'), 'b')
})

test('a worker waiting during group removal cannot recreate the deleted chat files', async t => {
  const { cwd, bot, run } = fixture(t)
  const startup = await prepareWorker({ ...bot, cwd, systemPrompt: 'first' })
  const waiting = run({ prompt: 'pending', systemPrompt: 'stale' })
  fs.rmdirSync(cwd)
  startup.release()
  await clearWorkerState(bot.responseRoot, bot.conversationId)
  await assert.rejects(waiting, /workspace/i)
  const folder = path.dirname(startup.patch)
  assert.equal(fs.existsSync(startup.patch), false)
  assert.equal(fs.existsSync(path.join(folder, 'prompt.md')), false)
})

test('scheduled failover requires a confirmed first-step failure, resumes the original session without replay',async t=>{
  const {run,calls}=fixture(t)
  fs.writeFileSync(process.env.DSH_BIN,`
    const fs = require('node:fs')
    const arg = name => process.argv[process.argv.indexOf(name)+1]
    const rows=JSON.parse(fs.readFileSync(arg('--patch')))
    const route=rows.find(r=>r.id==='agent-default-model').config
    const input=fs.readFileSync(0,'utf8')
    fs.appendFileSync(process.env.DSH_HOME+'/calls',JSON.stringify({route,input,sid:arg('--session-id')})+'\\n')
    if (route.model==='first') {
      if(process.env.DSH_IM_ROUTE_FD) fs.writeSync(4,JSON.stringify({code:'SERVER',step:input==='unsafe'?2:1,sessionId:'original-session'}))
      process.exit(1)
    }
    console.log(JSON.stringify({type:'final',sessionId:'original-session',text:'ok'}))
  `)
  const { ModelRoutes } = await import('../src/model-routes.js')
  const options={systemPrompt:'rules',selection:{provider:'p',model:'first'},
    backups:[{provider:'q',model:'second',reasoningEffort:'max'}]}
  const r=await run({...options,router:new ModelRoutes(),prompt:'original job'})
  assert.equal(r.ok,true)
  assert.match(r.routeNotice,/second/)
  assert.equal(calls().length,2)
  assert.equal(calls()[1].sid,'original-session')
  assert.deepEqual(calls()[1].route,options.backups[0])
  assert.doesNotMatch(calls()[1].input,/original job/)
  const stopped=await run({...options,router:new ModelRoutes(),prompt:'unsafe'})
  assert.equal(stopped.ok,false)
  assert.equal(stopped.noReplay,true)
  assert.equal(calls().length,3)
})

test('DSH 0.4 headless patch reports only root terminal request failures via private fd', async t=>{
  const events={},reports=[]
  t.mock.method(fs,'writeSync',(fd,bytes)=>{assert.equal(fd,4);reports.push(JSON.parse(bytes))})
  process.env.DSH_IM_ROUTE_FD='4'
  const agent={id:'root',session:{header:{}},model:{select(){}},ctx:{get:()=>({section(){}})}}
  installPrompt({on:(name,fn)=>{events[name]=fn}},{file:import.meta.filename,selection:{provider:'p'}})
  events['agent/created']({agent})
  const info={agent,step:1,config:{provider:'p'},reason:{kind:'error',failure:{code:'SERVER'}}}
  const end=()=>events['session/event'](agent,{type:'turn/end',data:{reason:{kind:'error',error:{code:'SERVER'}}}})
  assert.equal(typeof events['agent/request-finish'],'function')
  await events['agent/request-finish']({...info,agent:{id:'x'}},()=>{})
  end()
  await events['agent/request-finish'](info,()=>({kind:'retry'}))
  end()
  assert.deepEqual(reports,[])
  await events['agent/request-finish'](info,()=>{})
  end()
  assert.deepEqual(reports,[{code:'SERVER',sessionId:'root',step:1}])
})
