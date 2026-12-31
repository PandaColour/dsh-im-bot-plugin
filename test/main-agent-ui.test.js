import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const row = (model, reasoningEffort = '') => ({ model, reasoningEffort })
const page = {
  version: 'v1', configured: true, currentModel: 'fast', currentEffort: 'high',
  models: [
    { key: 'fast', name: 'Flash', defaultEffort: 'low', efforts: [{id:'high',name:'高'}, {id:'low',name:'低'}] },
    { key: 'pro', name: 'Pro', efforts: [] },
  ],
  owner: row('inherit'), other: row('inherit'), group: row('inherit'), fallback: [],
  targets: [], users: {}, groups: {},
}

// DSH supplies React at runtime. Collect the controls and invoke the real client handlers.
async function openMain(channel, settings = {}) {
  let Page, cursor, controls
  const state = [], posts = [], confirmations = []
  const React = {
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props)
      const text = children.flat(Infinity).filter(x => typeof x === 'string').join(' ')
      controls.push({...props, type, text})
      return text
    },
    useState(initial) {
      const index = cursor++
      if (!(index in state)) state[index] = initial
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next }]
    },
    useEffect(fn) { if (!state[cursor++]) { state[cursor-1] = true; fn() } },
    useRef: current => ({ current }),
  }
  const window = {
    __ModuleLoader__: { load({factory}) {
      factory(() => React).apply({slots: {
        inject(name, mount) { if (name === 'main') mount() },
        register(_, component) { Page = component },
      }})
    }},
    confirm(message) { confirmations.push(message); return false },
  }
  const fetch = async (url, options) => {
    if (options.body) posts.push({url, body: JSON.parse(options.body)})
    const data = options.body ? {version: 'v2'} : {...page, ...settings}
    return {ok: true, json: async () => ({ok: true, ...data})}
  }
  runInNewContext(client, {window, fetch})
  function render() {
    cursor = 0
    controls = []
    Page()
    return controls
  }
  function find(label) {
    const control = render().find(c => c.name === label || c['aria-label'] === label || c.type === 'button' && c.text === label)
    assert.ok(control, 'Missing control ' + label)
    return control
  }
  const click = label => find(label).onClick()
  const change = (label, value) => find(label).onChange({target: {value}})
  const save = () => render().find(c => c.type === 'form').onSubmit({preventDefault() {}})
  click(channel + ' 主 Agent')
  render()
  await new Promise(resolve => setImmediate(resolve))
  return {find, click, change, save, render, posts, confirmations}
}

test('known targets use exact IDs, model defaults and versioned per-ID edits and resets', async () => {
  const ui = await openMain('Lark / 飞书', {
    targets: [{kind:'users',id:'ou_a',name:'小林'}, {kind:'users',id:'ou_b',name:'小林'}, {kind:'groups',id:'oc_c',name:'小林'}],
    users: {ou_old: row('unavailable')}, groups: {oc_c:row('pro'), oc_old:row('fast')},
  })
  ui.click('添加用户')
  ui.change('targetQuery', '小林')
  const choices = ui.render().filter(c => c.type === 'button' && c.text.includes('小林'))
  assert.deepEqual(choices.map(c => c.text), ['小林 ou_a', '小林 ou_b'])
  choices[1].onClick()
  assert.equal(ui.find('保存').disabled, true)
  assert.doesNotMatch(ui.find('users-ou_b-model').text, /跟随|备用/)
  ui.change('users-ou_b-model', 'fast')
  assert.match(ui.find('users-ou_b-reasoningEffort').text, /模型默认 · 低/)
  ui.change('users-ou_b-reasoningEffort', 'high')
  ui.change('groups-oc_c-model', 'fast')
  ui.click('恢复群聊 oc_old 默认模型')
  await ui.save()
  assert.deepEqual(ui.posts, [{url: '/api/im-bot/main-agent?channel=lark', body: {
    version:'v1', users:{ou_b:row('fast','high')}, groups:{oc_c:row('fast'), oc_old:null},
  }}])
  assert.equal(ui.find('保存').disabled, true)
  ui.click('恢复用户私聊 ou_b 默认模型')
  await ui.save()
  assert.deepEqual(ui.posts[1].body, {version:'v2', users:{ou_b:null}})
})

test('manual IDs work without history and protect pending edits, duplicate IDs and separate scopes', async () => {
  for (const channel of ['企业微信', '钉钉', 'QQ']) {
    const ui = await openMain(channel, {users:{same:row('fast')}})
    ui.change('other-model', 'fast')
    ui.click('添加群聊')
    ui.change('targetQuery', ' same ')
    await ui.save()
    assert.equal(ui.posts.length, 0)
    ui.click('刷新')
    assert.equal(ui.confirmations.length, 1)
    ui.click('按群 ID 添加')
    ui.change('groups-same-model', 'fast')
    ui.change('groups-same-reasoningEffort', 'high')
    ui.change('groups-same-model', 'pro')
    ui.click('添加群聊')
    ui.change('targetQuery', 'same')
    assert.equal(ui.find('按群 ID 添加').disabled, true)
    ui.click('取消添加')
    await ui.save()
    assert.deepEqual(ui.posts[0].body, {version:'v1', other:row('fast'), groups:{same:row('pro')}})
  }
})

test('manual IDs must match the platform and selected scope without silently shortening input', async () => {
  for (const [channel, invalid] of [
    ['Lark / 飞书', ['oc_group', 'ou_', 'ou_' + 'a'.repeat(97)]],
    ['企业微信', ['a b', 'a\u200bb', 'constructor', '__proto__', 'prototype', 'a'.repeat(257)]],
  ]) {
    const ui = await openMain(channel)
    ui.click('添加用户')
    for (const value of invalid) {
      ui.change('targetQuery',value)
      assert.equal(ui.find('按用户 ID 添加').disabled, true, value)
    }
    ui.change('targetQuery','ou_abc')
    ui.click('按用户 ID 添加')
    assert.equal(ui.find('users-ou_abc-model').autoFocus, true)
    ui.click('恢复用户私聊 ou_abc 默认模型')
    await ui.save()
    assert.equal(ui.posts.length, 0)
  }
})

test('unbound bots retain type defaults while specific routes require a bot account', async () => {
  const ui = await openMain('QQ', {configured:false})
  assert.ok(ui.render().some(c => c.text.includes('先配置机器人')))
  assert.ok(!ui.render().some(c => c.text === '添加用户' && !c.disabled))
  ui.change('group-model', 'pro')
  await ui.save()
  assert.deepEqual(ui.posts[0].body, {version:'v1', group:row('pro')})
})
