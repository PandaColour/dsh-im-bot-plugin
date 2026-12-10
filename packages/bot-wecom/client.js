window.__ModuleLoader__.load({
  id: 'dsh-bot-wecom',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    function Page() {
      return h('section', { style: { padding: 20, lineHeight: 1.6 } },
        h('h2', { style: { marginTop: 0 } }, 'WeCom bot'),
        h('p', null, 'The WeCom channel is installed. Configure the callback endpoint and credentials.'),
        h('pre', { style: { padding: 12, background: 'rgba(127,127,127,.12)', borderRadius: 8, overflow: 'auto' } },
          'corpId: ...\ncorpSecret: ...\nagentId: ...\ntoken: ...\nencodingAESKey: ...\nport: 3001\npath: /wecom'),
        h('p', null, 'Set the WeCom callback URL to this Host and path, then restart the DSH Host.'),
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.item', () => ctx.slots.register({
          name: 'plugins.item', id: 'bot-wecom', order: 21,
          label: () => 'WeCom bot',
        }, Page))
      },
    }
  },
})
