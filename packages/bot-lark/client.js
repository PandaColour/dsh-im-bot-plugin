window.__ModuleLoader__.load({
  id: 'dsh-bot-lark',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ADMIN = 'http://127.0.0.1:3081'
    const FIELDS = [
      ['profile', 'lark-cli profile（默认留空）', 'text'],
      ['larkCli', 'lark-cli 路径', 'text'],
      ['brand', 'Lark 品牌（lark / feishu）', 'text'],
      ['appId', 'App ID', 'text'],
      ['appSecret', 'App Secret（只写，不保存到磁盘）', 'password'],
      ['owners', 'Owner open_id（逗号分隔）', 'textarea'],
      ['privateGroups', '私聊式群 chat_id（逗号分隔）', 'textarea'],
    ]
    function valueOf(value) {
      return Array.isArray(value) ? value.join(', ') : (value ?? '')
    }
    function Page() {
      const [config, setConfig] = React.useState(null)
      const [error, setError] = React.useState('')
      const [saved, setSaved] = React.useState('')
      React.useEffect(() => {
        fetch(`${ADMIN}/api/config`).then(r => r.json()).then(data => {
          if (!data.ok) throw new Error(data.error || '读取失败')
          setConfig(data.config)
        }).catch(err => setError(`无法连接本地管理服务（${ADMIN}）：${err.message}`))
      }, [])
      if (error) return h('section', { style: { padding: 20 } }, h('h2', null, 'Lark 机器人'), h('p', null, error))
      if (!config) return h('section', { style: { padding: 20 } }, h('p', null, '加载中…'))
      const set = (key, value) => setConfig(current => ({ ...current, [key]: value }))
      const save = async event => {
        event.preventDefault()
        setSaved('')
        const payload = { ...config }
        for (const key of ['owners', 'privateGroups']) {
          if (typeof payload[key] === 'string') payload[key] = payload[key].split(',').map(x => x.trim()).filter(Boolean)
        }
        try {
          const response = await fetch(`${ADMIN}/api/config`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
          })
          const data = await response.json()
          if (!response.ok || !data.ok) throw new Error(data.error || '保存失败')
          setConfig(data.config)
          setSaved('已保存，channel 正在重载。')
        } catch (err) {
          setError(`保存失败：${err.message}`)
        }
      }
      return h('section', { style: { padding: 20, maxWidth: 760 } },
        h('h2', { style: { marginTop: 0 } }, 'Lark 机器人'),
        h('p', null, '保存后会更新本地设置并重启 Lark channel。App Secret 只传给 lark-cli，不写入设置文件。'),
        h('form', { onSubmit: save },
          FIELDS.map(([key, label, type]) => h('label', { key, style: { display: 'block', margin: '14px 0' } },
            label,
            type === 'textarea'
              ? h('textarea', { rows: 3, value: valueOf(config[key]), onChange: e => set(key, e.target.value), style: { display: 'block', width: '100%' } })
              : h('input', { type, value: valueOf(config[key]), onChange: e => set(key, e.target.value), style: { display: 'block', width: '100%', padding: 8 } }),
          )),
          h('label', { style: { display: 'block', margin: '14px 0' } },
            h('input', { type: 'checkbox', checked: config.replyOnMention !== false, onChange: e => set('replyOnMention', e.target.checked) }),
            ' 群聊需要 @ 机器人',
          ),
          h('button', { type: 'submit', style: { padding: '8px 18px' } }, '保存'),
        ),
        saved ? h('p', { style: { color: 'green' } }, saved) : null,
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
