window.__ModuleLoader__.load({
  id: 'dsh-bot-wecom',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ADMIN = 'http://127.0.0.1:3082'
    const FIELDS = [
      ['corpId', 'Corp ID', 'text'],
      ['corpSecret', 'Corp Secret（只写）', 'password'],
      ['agentId', 'Agent ID', 'text'],
      ['token', '回调 Token（只写）', 'password'],
      ['encodingAESKey', 'EncodingAESKey（只写）', 'password'],
      ['host', '回调监听 host', 'text'],
      ['port', '回调监听 port', 'number'],
      ['path', '回调 path', 'text'],
      ['owners', 'Owner user id（逗号分隔）', 'textarea'],
    ]
    function valueOf(value) { return Array.isArray(value) ? value.join(', ') : (value ?? '') }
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
      if (error) return h('section', { style: { padding: 20 } }, h('h2', null, '企业微信机器人'), h('p', null, error))
      if (!config) return h('section', { style: { padding: 20 } }, h('p', null, '加载中…'))
      const set = (key, value) => setConfig(current => ({ ...current, [key]: value }))
      const save = async event => {
        event.preventDefault()
        setSaved('')
        const payload = { ...config }
        if (typeof payload.owners === 'string') payload.owners = payload.owners.split(',').map(x => x.trim()).filter(Boolean)
        try {
          const response = await fetch(`${ADMIN}/api/config`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
          })
          const data = await response.json()
          if (!response.ok || !data.ok) throw new Error(data.error || '保存失败')
          setConfig(data.config)
          setSaved('已保存，channel 正在重载。')
        } catch (err) { setError(`保存失败：${err.message}`) }
      }
      return h('section', { style: { padding: 20, maxWidth: 760 } },
        h('h2', { style: { marginTop: 0 } }, '企业微信机器人'),
        h('p', null, '保存后更新本地设置并重启 WeCom channel。带“只写”的字段不会写入设置文件。'),
        h('form', { onSubmit: save },
          FIELDS.map(([key, label, type]) => h('label', { key, style: { display: 'block', margin: '14px 0' } },
            label,
            type === 'textarea'
              ? h('textarea', { rows: 3, value: valueOf(config[key]), onChange: e => set(key, e.target.value), style: { display: 'block', width: '100%' } })
              : h('input', { type, value: valueOf(config[key]), onChange: e => set(key, e.target.value), style: { display: 'block', width: '100%', padding: 8 } }),
          )),
          h('button', { type: 'submit', style: { padding: '8px 18px' } }, '保存'),
        ),
        saved ? h('p', { style: { color: 'green' } }, saved) : null,
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'wecom-bot', order: 61,
          label: () => '企业微信机器人',
        }, Page))
      },
    }
  },
})
