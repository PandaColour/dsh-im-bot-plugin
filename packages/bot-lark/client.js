window.__ModuleLoader__.load({
  id: 'dsh-bot-lark',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    async function readJson(response) {
      const text = await response.text()
      if (!text) throw new Error(`HTTP ${response.status}`)
      try { return JSON.parse(text) } catch { throw new Error(text.slice(0, 200)) }
    }
    const ADMIN = '/api/im-bot/lark'
    const CSS = `
      .lark-settings .state { display: flex; align-items: center; gap: 10px; margin: 14px 0 18px; font-size: 14px; }
      .lark-settings .state .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
      .lark-settings .state .dot.on { background: var(--dsw-alias-state-success-primary); }
      .lark-settings .state button { min-height: 32px; padding: 0 14px; }
      .lark-settings .state button.off { background: var(--dsw-alias-state-error-primary); }
      .lark-settings { padding: 0 24px 24px; max-width: 760px; color: var(--dsw-alias-label-primary); font-family: inherit; }
      .lark-settings h1 { margin: 0 0 8px; font-size: 28px; line-height: 38px; font-weight: 600; }
      .lark-settings .desc { margin: 0 0 6px; color: var(--dsw-alias-label-secondary); font-size: 14px; line-height: 22px; }
      .lark-settings .field { display: block; margin: 18px 0; font-size: 14px; line-height: 22px; }
      .lark-settings .field span { display: block; margin-bottom: 8px; }
      .lark-settings input:not([type=checkbox]), .lark-settings textarea, .lark-settings select {
        display: block; width: 100%; box-sizing: border-box; min-height: 40px; padding: 8px 10px;
        color: var(--dsw-alias-label-primary); background: transparent;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md);
        font: inherit; outline: none;
      }
      .lark-settings input:focus, .lark-settings textarea:focus, .lark-settings select:focus {
        border-color: var(--dsw-alias-brand-primary-new-colorprimary-new-color);
      }
      .lark-settings textarea { resize: vertical; }
      .lark-settings .check { display: flex; align-items: center; gap: 8px; margin: 16px 0; font-size: 14px; }
      .lark-settings .actions { display: flex; align-items: center; gap: 12px; margin-top: 22px; }
      .lark-settings button { min-height: 36px; padding: 0 18px; border: none; border-radius: var(--dsw-radius-md);
        color: #fff; background: var(--dsw-alias-brand-primary-new-colorprimary-new-color); font: inherit; cursor: pointer; }
      .lark-settings button:disabled { opacity: .5; cursor: default; }
      .lark-settings .ok { color: var(--dsw-alias-state-success-primary); font-size: 14px; }
      .lark-settings .err { color: var(--dsw-alias-state-error-primary); font-size: 14px; line-height: 22px; }
      .lark-settings .hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; margin-top: 4px; }
    `
    const FIELDS = [
      ['responseRoot', '响应根目录（所有响应和模板都放这里）', 'text'],
      ['larkCli', 'lark-cli 可执行文件路径', 'text'],
      ['brand', 'Lark 品牌', 'select'],
      ['appId', 'App ID', 'text'],
      ['appSecret', 'App Secret（只写，不保存到磁盘）', 'password'],
      ['ownerNames', 'Owner Lark/飞书 姓名（逗号分隔）', 'textarea'],
      ['privateGroups', '私聊式群 chat_id（逗号分隔）', 'textarea'],
      ['groupReplyOn', '群聊响应方式', 'reply-mode'],
    ]
    function valueOf(value) { return Array.isArray(value) ? value.join(', ') : (value ?? '') }
    function Page() {
      const [config, setConfig] = React.useState(null)
      const [error, setError] = React.useState('')
      const [saved, setSaved] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [state, setState] = React.useState(null)
      const [stateError, setStateError] = React.useState('')
      const [switching, setSwitching] = React.useState(false)
      const loadState = React.useCallback(() => {
        fetch(`${ADMIN}/state`).then(r => r.json()).then(data => {
          if (!data.ok) throw new Error(data.error || '读取状态失败')
          setState(data)
        }).catch(err => setStateError(`无法读取机器人状态：${err.message}`))
      }, [])
      React.useEffect(() => { loadState() }, [loadState])
      const toggle = async () => {
        setSaved(''); setStateError(''); setSwitching(true)
        const action = state?.enabled === false ? 'start' : 'stop'
        try {
          const response = await fetch(`${ADMIN}/${action}`, { method: 'POST' })
          const data = await readJson(response)
          if (!response.ok || !data.ok) throw new Error(data.error || '操作失败')
          setState(data)
          setSaved(action === 'stop' ? '已关闭。' : '已启动。')
        } catch (err) {
          setStateError(`${action === 'stop' ? '关闭' : '启动'}失败：${err.message}`)
        } finally { setSwitching(false) }
      }
      React.useEffect(() => {
        fetch(`${ADMIN}/config`).then(r => r.json()).then(data => {
          if (!data.ok) throw new Error(data.error || '读取失败')
          setConfig(data.config)
        }).catch(err => setError(`无法连接机器人设置接口（${ADMIN}）：${err.message}`))
      }, [])
      if (error) return h('section', { className: 'lark-settings' }, h('style', null, CSS), h('h1', null, 'Lark 机器人'), h('p', { className: 'err' }, error))
      if (!config) return h('section', { className: 'lark-settings' }, h('style', null, CSS), h('p', { className: 'desc' }, '加载中…'))
      const set = (key, value) => setConfig(current => ({ ...current, [key]: value }))
      const save = async event => {
        event.preventDefault()
        setSaved(''); setError(''); setBusy(true)
        const payload = { ...config }
        for (const key of ['ownerNames', 'privateGroups']) {
          if (typeof payload[key] === 'string') payload[key] = payload[key].split(',').map(x => x.trim()).filter(Boolean)
        }
        try {
          const response = await fetch(`${ADMIN}/config`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
          })
          const data = await readJson(response)
          if (!response.ok || !data.ok) throw new Error(data.error || '保存失败')
          setConfig({ ...data.config, appSecret: '' })
          setSaved('已保存，channel 正在重载。')
        } catch (err) {
          setError(`保存失败：${err.message}`)
        } finally { setBusy(false) }
      }
      return h('section', { className: 'lark-settings' },
        h('style', null, CSS),
        h('h1', null, 'Lark 机器人'),
        h('p', { className: 'desc' }, '保存后会更新本地设置并重启 Lark channel。App Secret 只传给 lark-cli，不写入设置文件。'),
        h('p', { className: 'hint' }, '凭据 profile 和 lark-cli HOME 由插件内部管理；这里只需要填写 App ID 和 App Secret。'),
        h('div', { className: 'state' },
          h('span', { className: state?.running ? 'dot on' : 'dot' }),
          h('span', null, stateError || (state === null ? '状态读取中…' : state.enabled === false ? '已关闭，重启后保持关闭' : state.running ? '运行中' : '未运行（检查凭据）')),
          h('button', { type: 'button', className: state?.enabled === false ? '' : 'off', onClick: toggle, disabled: switching || state === null || Boolean(stateError) },
            switching ? '处理中…' : state?.enabled === false ? '启动' : '关闭'),
        ),
        h('form', { onSubmit: save },
          FIELDS.map(([key, label, type]) => h('label', { className: 'field', key },
            h('span', null, label),
            type === 'textarea'
              ? h('textarea', { rows: 3, value: valueOf(config[key]), onChange: e => set(key, e.target.value) })
              : type === 'reply-mode'
                ? h('select', { value: valueOf(config[key]) || 'mention', onChange: e => set(key, e.target.value) },
                  h('option', { value: 'mention' }, '仅 @ 机器人时回复（mention）'),
                  h('option', { value: 'all' }, '群内每条消息都回复（all）'),
                )
              : type === 'select'
                ? h('select', { value: valueOf(config[key]) || 'lark', onChange: e => set(key, e.target.value) },
                  h('option', { value: 'lark' }, 'Lark 国际版'),
                  h('option', { value: 'feishu' }, '国内飞书'),
                )
                : h('input', { type, value: valueOf(config[key]), onChange: e => set(key, e.target.value) }),
          )),
          h('div', { className: 'actions' },
            h('button', { type: 'submit', disabled: busy }, busy ? '保存中…' : '保存'),
            saved ? h('span', { className: 'ok' }, saved) : null,
            error ? h('span', { className: 'err' }, error) : null,
          ),
        ),
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'lark-bot', order: 60,
          label: () => 'Lark 机器人',
        }, Page))
      },
    }
  },
})
