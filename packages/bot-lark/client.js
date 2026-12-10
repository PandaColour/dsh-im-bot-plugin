window.__ModuleLoader__.load({
  id: 'dsh-bot-lark',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    function Page() {
      return h('section', { style: { padding: 20, lineHeight: 1.6 } },
        h('h2', { style: { marginTop: 0 } }, 'Lark bot'),
        h('p', null, 'The Lark channel is installed. Configure the bot row in the DSH profile.'),
        h('pre', { style: { padding: 12, background: 'rgba(127,127,127,.12)', borderRadius: 8, overflow: 'auto' } },
          'profile: bot-lark\nowners:\n  - ou_xxx\nworkspace:\n  root: /srv/lark-bot/workspaces'),
        h('p', null, 'After saving, restart the DSH Host and send a private message to the bot.'),
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.item', () => ctx.slots.register({
          name: 'plugins.item', id: 'bot-lark', order: 20,
          label: () => 'Lark bot',
        }, Page))
      },
    }
  },
})
