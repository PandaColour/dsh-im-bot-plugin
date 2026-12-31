window.__ModuleLoader__.load({
  id: 'dsh-im',
  factory(require) {
    const React = require('react')
    const { createElement: h, useState, useEffect } = React
    const channels = [
      ['lark', 'Lark / 飞书', '#3370ff', 'M3 5l17 3-8 5-2 7z M3 5l9 8'],
      ['wecom', '企业微信', '#18a562', 'M4 16a7 7 0 1 1 3 2l-4 1z M8 11l3 3 6-7'],
      ['dingtalk', '钉钉', '#168aff', 'M4 4l16 4-5 6h2l-7 7 2-6H8L6 12l7 1-7-5 9 2z'],
      ['qq', 'QQ', '#283447', 'M7 9a5 5 0 0 1 10 0v2c5 7 2 6 0 5 0 4-10 4-10 0-2 1-5 2 0-5z M7 11h10 M10 8v.5 M14 8v.5'],
    ]
    const titles = {
      brand: '平台', appId: 'App ID', appKey: 'AppKey / Client ID', clientSecret: 'App Secret',
      appSecret: 'App Secret', robotCode: 'Robot Code', corpId: '企业 ID', agentId: '应用 Agent ID',
      token: '回调 Token', encodingAESKey: '回调 EncodingAESKey', corpSecret: '应用 Secret',
      ownerNames: '管理员姓名', owners: '管理员 ID', privateGroups: '免 @ 群 ID', groupReplyOn: '群聊响应方式',
      responseRoot: '响应根目录', larkCli: 'lark-cli 路径', host: '回调监听地址', port: '回调端口', path: '回调路径',
      apiBase: 'API 地址', tokenUrl: 'Token 地址', debug: '调试模式',
    }
    const css = `
    .im-shell{height:100%;width:100%;overflow:auto;container-type:inline-size;color:var(--dsw-alias-label-primary);--ib-line:color-mix(in srgb,currentColor 12%,transparent);--ib-bg:color-mix(in srgb,currentColor 3.5%,transparent);--ib-blue:var(--dsw-alias-brand-primary-normal,#3975f6)}
    .im-body{max-width:960px;margin:auto;padding:clamp(26px,5vw,64px) clamp(18px,4vw,52px);font-size:14px;line-height:1.55}
    .im-body *{box-sizing:border-box}
    .im-body h1,.im-body h2,.im-body p{margin:0}
    .im-body h1{font-size:25px;font-weight:600;letter-spacing:-.6px}
    .im-body h2{font-size:16px;font-weight:600}
    .im-body .muted,.im-body small{color:var(--dsw-alias-label-secondary,#80858e);font-size:13px}
    .im-body button,.im-body :is(select,input,textarea){font:inherit;color:inherit;border:1px solid var(--ib-line);border-radius:10px;background:transparent;padding:8px 12px}
    .im-body :is(button,select){cursor:pointer}
    .im-body button{font-size:13px;line-height:18px;display:inline-flex;align-items:center;gap:6px;justify-content:center}
    .im-body button:not(:disabled):hover{background:var(--ib-bg)}
    .im-body button:disabled{opacity:.48;cursor:default}
    .im-body .plain{border:none;background:none;padding:7px}
    .im-body .primary{background:#366cf6;color:white;border-color:transparent;padding:9px 19px}
    .im-body .primary:not(:disabled):hover{background:#2459df}
    .im-body .row,.im-body .title,.im-body .line,.im-body .controls{display:flex;align-items:center;gap:12px}
    .im-body .title{justify-content:space-between;flex-wrap:wrap}
    .im-body .line{margin:25px 0 35px;padding:20px 22px;border-radius:16px;background:var(--ib-bg);justify-content:space-between;flex-wrap:wrap}
    .im-body .line strong{display:block;font-weight:550;margin-bottom:2px}
    .im-body .picker{padding:9px 12px;max-width:100%;font-size:14px;background:var(--dsw-alias-bg-base,transparent)}
    .im-body .picker>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .im-body .grid{display:grid;grid-template-columns:minmax(134px,1fr) 88px minmax(0,1.5fr) 298px;align-items:center;gap:10px;min-height:78px;border-bottom:1px solid var(--ib-line)}
    .im-body .head{min-height:42px;margin-top:11px}
    .im-body .grid>:last-child{justify-self:end}
    .im-body .grid .picker{justify-self:start;border:0;padding:7px 0;font-size:13px}
    .im-body .grid .picker:hover{color:var(--ib-blue)}
    .im-body .logo{border-radius:10px;width:34px;height:34px;display:grid;place-items:center;color:#fff;flex-shrink:0}
    .im-body .dot{display:inline-block;background:#a0a6b1;width:7px;height:7px;border-radius:50%;margin-right:8px;vertical-align:2px}
    .im-body .live{background:#14b566}
    .im-body .error{color:#da4949;overflow-wrap:anywhere}
    .im-body .notice{margin-top:14px;font-size:13px}
    .im-body .form{max-width:760px;margin:22px 0}
    .im-body .field{display:flex;flex-direction:column;gap:7px;font-size:13px;margin-bottom:18px}
    .im-body .field :is(input,select,textarea){width:100%;min-width:0;font-size:14px}
    .im-body .field textarea{resize:vertical}
    .im-body .field :is(input,select,textarea):focus{outline:2px solid #528bff75}
    .im-body details{margin:22px 0;border-top:1px solid var(--ib-line);padding-top:15px}
    .im-body summary{cursor:pointer;margin-bottom:15px}
    .im-body .back{margin-bottom:18px}
    .im-body .mask{position:fixed;inset:0;display:grid;place-items:center;z-index:900;background:#0004}
    .im-body .dialog{width:min(418px,92vw);max-height:88vh;overflow:auto;border-radius:20px;padding:24px;background:var(--dsw-alias-bg-base,Canvas);box-shadow:0 15px 58px #0002}
    .im-body .dialog .field{margin:17px 0}
    .im-body .dialog.session-policy{width:min(476px,92vw)}
    .im-body .session-policy h2{margin-bottom:12px}
    .im-body .session-policy .title{padding:10px 0}
    .im-body .session-policy .row{flex-wrap:wrap;gap:8px}
    .im-body .session-policy .defaults{padding:14px;margin:16px 0 8px;border-radius:12px;background:var(--ib-bg)}
    .im-body .session-policy .choice{font-size:14px;font-weight:550}
    .im-body .session-policy .bots{margin:18px 0 0;padding-top:14px;border-top:1px solid var(--ib-line)}
    .im-body .session-policy :is(input[type=number],select){padding:6px 9px;font-size:13px}
    .im-body .controls{justify-content:flex-end;margin-top:22px}
    .im-body .inherit{display:flex;align-items:center;gap:8px;margin:19px 0;font-size:14px}
    .im-body .inherit input{accent-color:#3975f6}
    @container(max-width:740px){.im-body .grid{grid-template-columns:minmax(0,1fr) auto auto;min-height:88px;padding:12px 0;gap:6px}.im-body .grid .picker{grid-row:2;grid-column:1/4;max-width:95%}.im-body .head{display:none}.im-body .logo{width:26px;height:26px;border-radius:8px}.im-body .row{gap:6px}.im-body .line{padding:14px}.im-body .title{gap:8px}}
    .im-body .actions{display:flex;align-items:center;gap:10px;white-space:nowrap}
    .im-body .actions .plain{padding:7px 2px;color:var(--ib-blue)}
    .im-body .filters{display:flex;gap:5px;margin:21px 0 16px;flex-wrap:wrap}
    .im-body .filters button{border:0;padding:8px 12px}
    .im-body .filters [aria-pressed=true],.im-body .thread[aria-current=true]{background:color-mix(in srgb,var(--ib-blue) 9%,transparent)}
    .im-body .filters [aria-pressed=true]{color:var(--ib-blue);font-weight:550}
    .im-body .history{display:grid;grid-template-columns:30% 1fr;border:1px solid var(--ib-line);border-radius:16px;overflow:hidden;height:clamp(350px,calc(100dvh - 290px),820px)}
    .im-body .inbox,.im-body .timeline{overflow:auto;min-width:0;overscroll-behavior:contain}
    .im-body .inbox{border-right:1px solid var(--ib-line);padding:7px}
    .im-body .thread{width:100%;display:block;text-align:left;border:0;padding:12px;line-height:1.6}
    .im-body .thread+.thread{margin-top:3px}
    .im-body .thread strong,.im-body .ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}
    .im-body .thread strong{font-weight:550;font-size:14px;margin:4px 0}
    .im-body .thread small{display:flex;justify-content:space-between;gap:6px;font-size:12px}
    .im-body .reader{display:flex;flex-direction:column;min-width:0;min-height:0}
    .im-body .reader header{padding:14px 20px;border-bottom:1px solid var(--ib-line);display:flex;align-items:center;gap:12px}
    .im-body .reader header small{white-space:nowrap;flex-shrink:0}
    .im-body .reader .thread-info{min-width:0;line-height:1.45}
    .im-body .reader .quote-switch{white-space:nowrap;flex-shrink:0;gap:9px}
    .im-body .quote-switch span{width:32px;height:19px;border-radius:12px;padding:3px;background:color-mix(in srgb,currentColor 28%,transparent)}
    .im-body .quote-switch span::before{display:block;content:"";width:13px;height:13px;border-radius:50%;background:white}
    .im-body .quote-switch[aria-checked=true] span{background:var(--ib-blue)}
    .im-body .quote-switch[aria-checked=true] span::before{transform:translateX(13px)}
    .im-body .reader .error{padding:8px 16px;font-size:13px}
    .im-body .timeline{padding:0 20px 16px;overflow-anchor:none}
    .im-body .message{display:flex;flex-direction:column;align-items:flex-start;margin-top:18px;gap:5px}
    .im-body .message.bot{align-items:flex-end}
    .im-body .message small{overflow-wrap:anywhere;font-size:12px}
    .im-body .message p{max-width:90%;white-space:pre-wrap;overflow-wrap:anywhere;padding:10px 15px;background:var(--ib-bg);border-radius:4px 14px 14px}
    .im-body .message.bot p{border-radius:14px 4px 14px 14px;background:color-mix(in srgb,var(--ib-blue) 10%,transparent)}
    .im-body .empty{display:grid;place-content:center;gap:8px;text-align:center;padding:26px;min-height:185px;overflow-wrap:anywhere}
    .im-body .more{margin:9px auto;display:block;color:var(--ib-blue)}
    .im-body .mobile-back{display:none}
    @container(max-width:700px){
      .im-body .history{display:flex;height:max(345px,calc(100dvh - 235px))}
      .im-body .history>:is(.inbox,.reader){width:100%;border:0}
      .im-body .history:not(.reading) .reader,.im-body .history.reading .inbox{display:none}
      .im-body .mobile-back{display:inline-flex;white-space:nowrap}
      .im-body .filters button{padding:7px}
      .im-body .reader header{padding:9px;gap:6px}
      .im-body .timeline{padding:0 12px 12px}
    }
    .im-body .count{display:inline-block;min-width:20px;padding:0 5px;font-size:12px;border-radius:8px;background:color-mix(in srgb,var(--ib-blue) 10%,transparent)}
    .im-body .reader header{flex-wrap:wrap}
    .im-body .reader .thread-info{flex:1 0 100px;max-width:100%}
    .im-body .reader .actions{margin-left:auto;gap:6px;flex-wrap:wrap}
    .im-body .expert-row{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:17px 0;border-bottom:1px solid var(--ib-line);overflow-wrap:anywhere}
    .im-body .expert-info{flex:1 1 300px;min-width:0}
    .im-body .expert-info strong{font-size:15px;font-weight:550;margin-right:8px}
    .im-body .expert-info p{margin-top:4px;font-size:13px}
    .im-body .expert-row .actions{flex-wrap:wrap}
    .im-body .expert-row .actions .danger{color:#da4949}
    .im-body .expert-tabs{border-bottom:1px solid var(--ib-line);padding-bottom:12px}
    .im-body :is(.expert-form,.session-policy) fieldset{min-width:0;border:0;padding:0;margin:0}
    .im-body .expert-form h2{margin:4px 0 15px;padding-top:18px;border-top:1px solid var(--ib-line)}
    .im-body .expert-form .field{min-width:0;margin-bottom:14px}
    .im-body .expert-form textarea{line-height:1.55}
    .im-body .context-number{display:flex;align-items:center;gap:8px;white-space:nowrap}
    .im-body .context-number input{width:78px;font-size:14px}
    .im-body .context-add{display:flex;gap:10px}
    .im-body .context-add input{min-width:0;flex:1;font-size:14px}
    .im-body .main-form{max-width:840px}
    .im-body .main-form .controls small{flex:1}
    .im-body .main-kind{display:grid;grid-template-columns:minmax(150px,1fr) minmax(0,3fr);align-items:center;gap:18px;margin:22px 0}
    .im-body .main-kind small{display:block;font-weight:400;margin-top:5px;line-height:1.55}
    .im-body .main-target{grid-template-columns:minmax(150px,1fr) minmax(0,2.5fr) auto;overflow-wrap:anywhere}
    .im-body .main-target .plain{color:var(--ib-blue);padding:7px 0}
    .im-body .main-form .target-box,.im-body .main-form fieldset>.actions{margin:14px 0}
    .im-body .main-form .candidates button{width:100%;text-align:left;justify-content:space-between;overflow-wrap:anywhere}
    .im-body .main-form .candidates small{margin-top:2px}
    .im-body .main-kind .expert-pair,.im-body .backup .expert-pair{grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:12px}
    .im-body :is(.main-kind,.backup) .field{margin:0}
    .im-body .backups{margin:15px 0}
    .im-body .backup{padding:12px 16px 16px;background:var(--ib-bg);border-radius:12px;margin:10px 0}
    .im-body .backup .title{margin-bottom:6px}
    .im-body .backup strong{cursor:grab;font-size:13px}
    @container(max-width:700px){
      .im-body .main-kind{grid-template-columns:minmax(0,1fr);gap:10px}
      .im-body .main-target{grid-template-columns:minmax(0,1fr) auto}
      .im-body .main-target .expert-pair{grid-column:1/-1;grid-row:2}
    }
    @container(max-width:500px){
      .im-body .main-kind .expert-pair,.im-body .backup .expert-pair{grid-template-columns:minmax(0,1fr)}
      .im-body .main-form .target-box .row{flex-wrap:wrap;justify-content:flex-end}
    }
    .im-body .expert-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 18px}
    .im-body .choices{display:flex;flex-wrap:wrap;gap:8px 18px;margin:0 0 14px}
    .im-body .choice{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;overflow-wrap:anywhere}
    .im-body .choice input{flex:none;margin:0;accent-color:var(--ib-blue);width:15px;height:15px}
    .im-body .candidates{overflow:auto;max-height:210px;margin:8px 0;overscroll-behavior:contain}
    .im-body .candidates label{padding:8px;border-radius:8px;line-height:1.5}
    .im-body .candidates label:hover{background:var(--ib-bg)}
    .im-body .candidates small{display:block;font-size:12px}
    .im-body .target-box{background:var(--ib-bg);padding:14px;border-radius:12px;min-width:0;margin-bottom:12px}
    .im-body .target-box :is(input:not([type=checkbox]),textarea),.im-body .target-search{width:100%;min-width:0;font-size:13px}
    .im-body .target-box .row button{flex:none}
    .im-body .target-box textarea{resize:vertical}
    .im-body .target-box strong{display:block;margin-bottom:8px}
    .im-body .chips{display:flex;flex-wrap:wrap;gap:6px;max-height:140px;overflow:auto}
    .im-body .chips button{overflow-wrap:anywhere;max-width:100%;margin-top:6px;padding:4px 8px;color:var(--ib-blue)}
    .im-body .grant{text-align:left;overflow-wrap:anywhere}
    .im-body .grant h2{margin-bottom:7px}
    .im-body .grant .candidates{margin-top:16px;max-height:40vh}
    .im-body .grant .candidates label{padding:10px}
    .im-body .grant .choice:has(input:checked){background:color-mix(in srgb,var(--ib-blue) 8%,transparent)}
    .im-body .grant .choice+.choice{margin-top:4px}
    .im-body .grant fieldset{min-width:0;border:0;padding:0}
    .im-body .expert-form .controls{position:sticky;bottom:0;margin:6px 0 0;border-top:1px solid var(--ib-line);padding:12px 0;background:var(--dsw-alias-bg-base,Canvas);flex-wrap:wrap}
    .im-body .controls [role=alert]{flex:1 1 250px;font-size:13px}
    @container(max-width:590px){
      .im-body .expert-pair{grid-template-columns:minmax(0,1fr)}
      .im-body .expert-row{gap:6px}
      .im-body .expert-row .actions{width:100%;justify-content:space-between}
      .im-body .expert-info{flex-basis:100%}
      .im-body .dialog.grant{width:92cqw;padding:17px}
    }
    @container(max-width:550px){
      .im-body .grid{grid-template-columns:minmax(0,1fr) auto}
      .im-body .grid .picker{grid-column:1/-1}
      .im-body .grid .actions{grid-row:3;grid-column:1/-1;justify-self:stretch;justify-content:space-between;flex-wrap:wrap}
    }
    `
    function icon(d, size = 16) {
      return h('svg', { width:size, height:size, viewBox:'0 0 24 24', stroke:'currentColor', strokeWidth:1.7,
        strokeLinecap:'round', strokeLinejoin:'round', fill:'none', 'aria-hidden':true }, h('path',{d}))
    }
    function RobotIcon({ size }) {
      return icon('M12 6V3H9M2 12v3m20-3v3M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM9 11v2m6-2v2M10 16h4', size)
    }
    const button = (text, onClick, props={}) => h('button',{type:'button',onClick,...props},text)
    const api = async (url, body) => {
      const res = await fetch('/api/im-bot/'+url, body === undefined ? {cache:'no-store'} : {
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error || '请求失败')
      return data
    }
    const same = (a,b) => a && b && a.model===b.model && a.provider===b.provider
    function effective(data, scope) {
      return data.overrides[scope] || data.overrides.default || data.web
    }
    function modelLabel(data, current) {
      if (!current || !data.models.length) return '未选择模型'
      const m = data.models.find(item => same(current,item))
      if (!m) return current.model+'（不可用）'
      const effort = current.reasoningEffort ?? m.defaultEffort
      const name = m.efforts.find(e=>e.id===effort)?.name || effort
      return [m.name,name].filter(Boolean).join(' · ')
    }
    function Picker({data,scope,open}) {
      if (!data) return h('small',null,'模型目录不可用')
      const inherited = !data.overrides[scope]
      const route = effective(data,scope)
      const label = inherited && scope!=='default' ? '跟随 IM 默认' : modelLabel(data,route)
      return h('button',{className:'picker',type:'button',onClick:()=>open(scope),title:modelLabel(data,route),
        'aria-label':(channels.find(c=>c[0]===scope)?.[1] || 'IM 默认')+' 模型与思考强度'},
        h('span',null,label),icon('M6 9l6 6 6-6',14))
    }

    function ModelEditor({data,scope,close,saved}) {
      const inherited = scope==='default' ? data.web : effective(data,'default')
      const [follow,setFollow] = useState(!data.overrides[scope])
      const [route,setRoute] = useState(effective(data,scope))
      const [saving,busy] = useState(false)
      const [error,fail] = useState('')
      const index = data.models.findIndex(item=>same(item,route))
      const model = data.models[index]
      const label = channels.find(c=>c[0]===scope)?.[1] || 'IM 默认'
      const submit = async () => {
        busy(true)
        try {
          const selection = follow ? null : {provider:route.provider,model:route.model,reasoningEffort:route.reasoningEffort}
          saved(await api('models',{scope,selection}))
        } catch (e) {fail(e.message);busy(false)}
      }
      return h('div',{className:'mask',onMouseDown:e=>{if(e.target===e.currentTarget&&!saving)close()},
        onKeyDown:e=>{if(e.key==='Escape'&&!saving)close()}},
        h('section',{className:'dialog',role:'dialog','aria-modal':true,'aria-label':label+'模型'},
          h('h2',null,label+'模型'),
          h('label',{className:'inherit'},h('input',{type:'checkbox',checked:follow,autoFocus:true,onChange:e=>setFollow(e.target.checked)}),
            scope==='default'?'跟随 Web 默认模型':'跟随 IM 默认模型'),
          follow ? h('p',{className:'muted'},modelLabel(data,inherited)) : h(React.Fragment,null,
            h('label',{className:'field'},'模型',h('select',{value:index,onChange:e=>{
              const m=data.models[Number(e.target.value)]
              setRoute({provider:m.provider,model:m.model,reasoningEffort:m.defaultEffort})
            }}, index<0 && h('option',{value:-1,disabled:true},'请选择模型'),
            data.models.map((m,i)=>h('option',{value:i,key:i},
              data.models.some(other=>other!==m && other.name===m.name) ? m.name+' · '+(m.source || m.provider) : m.name)))),
            model?.efforts.length>0 && h('label',{className:'field'},'思考强度',
              h('select',{value:route.reasoningEffort ?? model.defaultEffort ?? '',onChange:e=>setRoute({...route,reasoningEffort:e.target.value||undefined})},
                !model.defaultEffort && h('option',{value:''},'模型默认'),
                model.efforts.map(e=>h('option',{key:e.id,value:e.id},e.name))))),
          h('p',{className:'muted',style:{marginTop:16}},data.models.length?'从下一条消息开始生效，当前任务继续使用原模型。':'请先在 Web 设置中配置可用模型。'),
          error && h('p',{className:'error notice',role:'alert'},error),
          h('div',{className:'controls'},button('取消',close,{disabled:saving}),button(saving?'保存中…':'保存',submit,{className:'primary',disabled:saving||(!follow&&!model)}))))
    }

    function SessionEditor({close}) {
      const [draft,set] = useState(null)
      const [saving,busy] = useState(false)
      const [error,fail] = useState('')
      useEffect(()=>{
        api('session-policy').then(({version,session_gap_hours:hours,overrides})=>{
          set({version,enabled:hours>0,hours:hours||3,overrides})
        }).catch(e=>fail(e.message))
      },[])
      function override(id,value) {
        const overrides = {...draft.overrides}
        if (value===undefined) delete overrides[id]
        else overrides[id] = value
        set({...draft,overrides})
      }
      async function submit(event) {
        event.preventDefault()
        if (!draft || saving) return
        busy(true)
        try {
          await api('session-policy',{
            version:draft.version,session_gap_hours:draft.enabled ? Number(draft.hours) : 0,
            overrides:Object.fromEntries(Object.entries(draft.overrides).map(([id,value])=>[id,Number(value)])),
          })
          close()
        } catch(e) {fail(e.message);busy(false)}
      }
      const hours = (name,label,value,change) => h('label',{className:'context-number'},
        h('input',{name,type:'number',required:true,min:0.1,step:'any','aria-label':label+'空闲时长（小时）',
          value,onChange:e=>change(e.target.value)}),'小时')
      return h('div',{className:'mask',onMouseDown:e=>{if(e.target===e.currentTarget&&!saving)close()},
        onKeyDown:e=>{if(e.key==='Escape'&&!saving)close()}},
        h('form',{className:'dialog session-policy',role:'dialog','aria-modal':true,'aria-label':'会话设置',onSubmit:submit},
          h('h2',null,'会话设置'),
          !draft ? !error && h('p',{className:'muted'},'读取中…') :
          h('fieldset',{disabled:saving},
            h('p',{className:'muted'},'私聊和群聊分别计时。空闲达到设定时长后，下一条消息会开启新的模型会话。工作目录和聊天记录保留。'),
            h('div',{className:'title defaults'},
              h('label',{className:'choice'},h('input',{name:'sessionGapEnabled',type:'checkbox',checked:draft.enabled,autoFocus:true,
                onChange:e=>set({...draft,enabled:e.target.checked})}),'空闲后新建会话'),
              draft.enabled ? hours('session_gap_hours','默认',draft.hours,value=>set({...draft,hours:value})) : h('small',null,'默认关闭')),
            h('small',null,'任务结束、转后台或恢复原会话时重新计时。最短 0.1 小时（6 分钟）。'),
            h('div',{className:'bots'},h('strong',null,'按机器人设置'),
              channels.map(([id,title])=>{
                const value=draft.overrides[id]
                const mode=value===undefined?'inherit':value===0?'off':'custom'
                return h('div',{key:id,className:'title'},h('span',null,title),
                  h('div',{className:'row'},
                    h('select',{name:id+'-mode','aria-label':title+' 会话策略',value:mode,onChange:e=>{
                      const next=e.target.value
                      override(id,next==='inherit'?undefined:next==='off'?0:draft.hours||3)
                    }},h('option',{value:'inherit'},'跟随默认'),h('option',{value:'off'},'关闭'),h('option',{value:'custom'},'自定义')),
                    mode==='custom' && hours(id+'-hours',title,value,v=>override(id,v))))
              }))),
          error && h('p',{className:'error notice',role:'alert'},error),
          h('div',{className:'controls'},button('取消',close,{disabled:saving}),
            h('button',{type:'submit',className:'primary',disabled:saving||!draft},saving?'保存中…':'保存'))))
    }

    function LarkContextPage({back}) {
      const [data,load] = useState(null)
      const [draft,set] = useState(null)
      const [busy,wait] = useState(false)
      const [error,fail] = useState('')
      const [saved,success] = useState(false)
      const [query,search] = useState('')
      const url = 'lark/context'
      const changed = draft && (draft.count!==data.count || JSON.stringify(draft.overrides)!==JSON.stringify(data.overrides))
      const leave = () => !changed || window.confirm('放弃尚未保存的群聊上下文设置？')
      function update(patch) { set(old=>({...old,...patch}));success(false);fail('') }
      async function request(body) {
        wait(true);fail('');success(false)
        try {
          const result=await api(url,body)
          load(result);set(result);search('');success(!!body)
        } catch(e) { fail(e.message) }
        finally {wait(false)}
      }
      useEffect(()=>{request()},[])
      const id = query.trim()
      function add() {
        if(!/^oc_[a-zA-Z0-9_-]{1,160}$/.test(id)) return fail('请选择群聊，或填写以 oc_ 开头的群 ID。')
        if(data.privateGroups.includes(id)) return fail('该群为私聊式群，不自动补充历史。')
        if(Object.hasOwn(draft.overrides,id)) return fail('该群已有单独设置，请在下方修改。')
        update({overrides:{[id]:draft.count,...draft.overrides}})
        search('')
      }
      function submit(e) {
        e.preventDefault()
        if (!changed || busy) return
        const overrides=Object.fromEntries(Object.entries(draft.overrides).map(([k,v])=>[k,Number(v)]))
        return request({version:data.version,count:Number(draft.count),overrides})
      }
      const number=(name,value,change,label)=>h('label',{className:'context-number'},
        h('input',{name,type:'number',min:0,max:50,step:1,required:true,value,'aria-label':label,onChange:e=>change(e.target.value)}),' 条')
      return h(React.Fragment,null,
        button('‹ 返回机器人管理',()=>{if(leave())back()},{className:'plain muted back',disabled:busy}),
        h('div',{className:'title'},h('h1',null,'飞书 · 群聊上下文'),
          button('刷新',()=>{if(leave())request()},{className:'plain muted',disabled:busy})),
        !draft ? h('div',{className:'empty'},error||'读取中…') :
        h('form',{className:'form expert-form main-form',onSubmit:submit},
          h('fieldset',{disabled:busy},
            h('p',{className:'muted'},'普通群里只发「@机器人」且没有引用时，自动附上该消息之前的群聊记录。私聊和私聊式群不自动补充。'),
            h('div',{className:'line'},
              h('div',null,h('strong',null,'默认补充条数'),h('small',null,'可填 0 到 50。设为 0 仅关闭自动补充，仍可读取引用和按需查询。')),
              number('mentionContextCount',draft.count,count=>update({count}),'默认补充条数')),
            h('h2',null,'单群设置'),
            h('div',{className:'context-add'},
              h('input',{name:'chatId',list:'lark-groups',value:query,placeholder:'选择已有群聊或粘贴群 ID（oc_…）',
                'aria-label':'群聊 ID',onChange:e=>search(e.target.value),onKeyDown:e=>{if(e.key==='Enter'){e.preventDefault();add()}}}),
              h('datalist',{id:'lark-groups'},data.groups.filter(g=>!data.privateGroups.includes(g.id)&&!Object.hasOwn(draft.overrides,g.id))
                .map(g=>h('option',{key:g.id,value:g.id,label:g.name||g.id}))),
              button('添加群聊',add,{disabled:!id})),
            !Object.keys(draft.overrides).length && h('p',{className:'muted notice'},'所有普通群均跟随默认条数。'),
            Object.entries(draft.overrides).map(([chat,value])=>{
              const name=data.groups.find(g=>g.id===chat)?.name
              return h('div',{className:'expert-row',key:chat},
                h('div',{className:'expert-info'},h('strong',null,name||chat),name&&h('p',{className:'muted'},chat),
                  data.privateGroups.includes(chat)&&h('small',null,'私聊式群，当前不生效')),
                number('context-'+chat,value,count=>update({overrides:{...draft.overrides,[chat]:count}}),(name||chat)+' 补充条数'),
                button('恢复默认',()=>{const next={...draft.overrides};delete next[chat];update({overrides:next})},{className:'plain'}))
            })),
          h('div',{className:'controls'},
            error ? h('p',{className:'error',role:'alert'},error) :
              h('small',{role:'status'},saved?'已保存，下一条消息生效。':'与 Owner 私聊共用设置。'),
            button('取消',()=>{if(leave())back()},{disabled:busy}),
            h('button',{type:'submit',className:'primary',disabled:busy||!changed},busy?'处理中…':'保存'))))
    }

    function BotForm({channel,state,refresh,back}) {
      const [id,title] = channel
      const [fields,setFields] = useState([])
      const [context,openContext] = useState(false)
      const [config,set] = useState({})
      const [saving,busy] = useState(false)
      const [error,fail] = useState('')
      const [notice,notify] = useState('')
      useEffect(()=>{
        api(id+'/config').then(data=>{setFields(data.fields);set(data.config)}).catch(e=>fail(e.message))
      },[id])
      const perform = async action => {
        busy(true);fail('');notify('')
        try {
          if(action==='config'){
            const body = {}
            for (const {key,type} of fields) {
              if(type==='password' && !config[key]) continue
              body[key] = type==='number' ? Number(config[key]) : config[key]
            }
            const next = await api(id+'/config',body)
            set(next.config)
            notify(state?.enabled?'配置已更新。':'配置已保存，可以启动机器人。')
          } else {
            await api(id+'/'+action,{})
            notify(action==='start'?'机器人已启动。':'机器人已关闭。')
          }
        } catch(e) {fail(e.message)}
        finally {await refresh();busy(false)}
      }
      function field({key,label,type,options}) {
        const props = {
          name:key, value:Array.isArray(config[key])?config[key].join(', '):config[key]??'',
          onChange:e=>set({...config,[key]:e.target.value}),
        }
        return h('label',{className:'field',key},id==='lark' && key==='ownerNames' ? label : titles[key]||label,
          type==='textarea'?h('textarea',{...props,rows:2,placeholder:'多项用英文逗号分隔'}):
          type==='select'?h('select',props,options.map(o=>h('option',{value:o.value,key:o.value},
            ({mention:'仅 @ 机器人时回复',all:'回复所有群消息'})[o.value]||o.label))):
          h('input',{...props,type,autoComplete:type==='password'?'new-password':'off',
            placeholder:type==='password'?'首次配置时填写，留空保留已保存的凭据':''}))
      }
      if (context) return h(LarkContextPage,{back:()=>openContext(false)})
      const advanced = f=>['responseRoot','larkCli','apiBase','tokenUrl','host','port','path'].includes(f.key)
      return h(React.Fragment,null,
        button('‹  返回机器人列表',back,{className:'plain muted back',disabled:saving}),
        h('div',{className:'title'},h('h1',null,title+' 机器人'),
          h('div',{className:'actions'},
            id==='lark'&&button('群聊上下文',()=>openContext(true),{disabled:saving}),
            button(state?.enabled?'关闭机器人':'启动机器人',()=>perform(state?.enabled?'stop':'start'),{disabled:saving||!state}))),
        h('form',{className:'form',onSubmit:e=>{e.preventDefault();perform('config')}},
          fields.filter(f=>!advanced(f)).map(field),
          fields.some(advanced)&&h('details',null,h('summary',null,'高级设置'),fields.filter(advanced).map(field)),
          fields.length>0&&h('button',{type:'submit',className:'primary',disabled:saving},saving?'处理中…':'保存配置'),
          error && h('p',{className:'notice error',role:'alert'},error),
          notice && h('p',{className:'notice muted',role:'status'},notice)))
    }

    const readTools = ['read','read_image','glob','grep']
    const knownTools = [...readTools,'write','edit','apply_patch','str_replace_editor']
    const targetLabels = {owner:'Owner 私聊',users:'用户私聊',groups:'群聊'}
    const expertUrl = (channel,params={}) => 'experts?'+new URLSearchParams({channel,...params})
    const unique = values => [...new Set(values)]
    const splitIds = text => text.split(/[\s,，;；]+/).filter(Boolean)
    const toggleId = (values,id) => values.includes(id) ? values.filter(x=>x!==id) : [...values,id]
    const matches = ({name,id},query) => [name,id].some(s=>s?.toLowerCase().includes(query.trim().toLowerCase()))
    const choice = (text,checked,onChange,key) => h('label',{className:'choice',key},
      h('input',{type:'checkbox',checked,onChange:e=>onChange(e.target.checked)}),text)
    function expertModel(data,expert) {
      const inherit = expert.model==='inherit'
      if (inherit && !expert.reasoningEffort) return '按 DSH 子智能体设置'
      if (inherit && mixedMain(data)) return '跟随主模型 · '+expert.reasoningEffort
      const main = data.primary.owner
      const model = data.models.find(m=>m.key===(inherit?main.model:expert.model))
      if (!expert.reasoningEffort && mixedMain(data) && model && mainModels(data).some(r=>r.model===expert.model)) {
        return model.name+' · 按会话或模型默认强度'
      }
      const effort = expert.reasoningEffort || ((inherit||(!mixedMain(data)&&expert.model===main.model)) && main.reasoningEffort) || model?.defaultEffort
      const name = inherit ? '跟随主模型'+(model?'（'+model.name+'）':'') : model?.name || expert.modelName || '模型不可用'
      return name+' · '+(model?.efforts.find(e=>e.id===effort)?.name || effort || (inherit?'跟随主模型强度':'模型默认强度'))
    }
    function scopeLabel(expert) {
      return [expert.owner && 'Owner',expert.users.length && expert.users.length+' 位用户',
        expert.groups.length && expert.groups.length+' 个群聊'].filter(Boolean).join('、') || '未授权'
    }
    function expertTargets(data) {
      const targets = [{kind:'owner',id:'',name:'所有 Owner'}]
      for(const kind of ['users','groups']){
        const names = new Map(data.targets.filter(t=>t.kind===kind).map(t=>[t.id,t.name]))
        for(const e of data.experts) for(const id of e[kind]) if(!names.has(id)) names.set(id,'')
        for(const [id,name] of names) targets.push({kind,id,name})
      }
      return targets
    }
    const authorized = (expert,target) => target.kind==='owner'?expert.owner:expert[target.kind].includes(target.id)

    // Keep the version, expert list and authorization targets in a single snapshot.
    function useExpertData(channel,thread) {
      const [data,setData] = useState(null)
      const [loading,load] = useState(true)
      const [saving,busy] = useState(false)
      const [error,fail] = useState('')
      const revision = React.useRef(0)
      async function refresh(afterSave=false) {
        const request = ++revision.current
        load(true);fail('')
        try {
          const result = await api(expertUrl(channel,thread?{thread}:{}))
          if(request===revision.current) setData(result)
          return result
        } catch(e) {
          if(request===revision.current){setData(null);fail((afterSave?'保存成功，重新读取失败。':'')+e.message)}
        } finally {if(request===revision.current) load(false)}
      }
      useEffect(()=>{refresh()},[channel,thread])
      async function save(change,done) {
        busy(true);fail('')
        try {
          await api(expertUrl(channel),{version:data.version,...change,...(thread?{thread}:{})})
          const next = await refresh(true)
          if(next) done?.(next)
        } catch(e) {fail(e.message)}
        finally {busy(false)}
      }
      return {data,loading,saving,error,refresh,save,clear:()=>fail('')}
    }

    function ExpertList({data,edit,store}) {
      if(!data.experts.length) return h('div',{className:'empty'},
        h('strong',null,'暂无专家'),h('small',null,'主 Agent 仍可按需调用通用子智能体，模型按 DSH 设置选择。需要固定职责、工具或授权范围时，可新建专家。'))
      return data.experts.map(e=>h('div',{className:'expert-row',key:e.id},
        h('div',{className:'expert-info'},
          h('strong',null,e.name),h('small',null,e.id),
          h('p',{className:'muted'},expertModel(data,e)),
          h('p',null,h('i',{className:'dot'+(e.enabled?' live':'')}),e.enabled?'已启用':'已停用',' · ',scopeLabel(e))),
        h('div',{className:'actions'},
          button('编辑',()=>edit({expert:e}),{disabled:store.saving}),
          button('复制',()=>edit({expert:e,copy:true}),{className:'plain',disabled:store.saving}),
          button(e.enabled?'停用':'启用',()=>store.save({action:e.enabled?'disable':'enable',id:e.id}),
            {className:'plain',disabled:store.saving}),
          button('删除',()=>{
            if(window.confirm('确定删除专家「'+e.name+'」('+e.id+') 吗？已有的 SKILL.md 文件会保留。'))
              store.save({action:'remove',id:e.id})
          },{className:'plain danger',disabled:store.saving}))))
    }

    function ExpertPage({channel:[id,title],back}) {
      const store = useExpertData(id)
      const {data,error,saving,loading} = store
      const [editor,edit] = useState(null)
      const [access,tab] = useState(false)
      const open = next => {store.clear();edit(next)}
      const refresh = () => {
        if(editor && !window.confirm('刷新会放弃未保存的修改，确定刷新吗？')) return
        edit(null);store.refresh()
      }
      return h(React.Fragment,null,
        button(editor?'‹  返回专家列表':'‹  返回机器人列表',editor?()=>open(null):back,{className:'plain muted back',disabled:saving}),
        h('div',{className:'title'},h('h1',null,title+' · 专家管理'),
          h('div',{className:'row'},button(loading?'读取中…':'刷新',refresh,{className:'plain muted',disabled:loading||saving}),
            data?.configured && !editor && button('新建专家',()=>open({}),{className:'primary',disabled:saving}))),
        loading ? h('div',{className:'empty muted'},'读取中…') :
        !data ? h('div',{className:'empty error',role:'alert'},error,button('重试',refresh)) :
        !data.configured ? h('div',{className:'empty'},h('strong',null,'尚未绑定机器人'),
          h('small',null,'返回机器人列表，打开「管理」并保存机器人配置后即可创建专家。')) :
        editor ? h(ExpertEditor,{channel:id,store,...editor,cancel:()=>open(null)}) :
        h(React.Fragment,null,
          h('div',{className:'filters expert-tabs'},
            button('专家列表',()=>{store.clear();tab(false)},{'aria-pressed':!access,disabled:saving}),
            button('会话授权',()=>{store.clear();tab(true)},{'aria-pressed':access,disabled:saving})),
          !access && error && h('p',{className:'error',role:'alert'},error),
          !access && data.experts.length > 0 && h('p',{className:'muted notice'},
            '委派任务时优先使用匹配的授权专家。没有匹配时，主 Agent 可按 DSH 选模设置调用通用子智能体。'),
          saving && h('p',{className:'muted',role:'status'},'保存中…'),
          access ? h(AuthorizationList,{store}) : h(ExpertList,{data,edit:open,store})))
    }

    function TargetPicker({kind,targets,values,change,pending,type}) {
      const [search,filter] = useState('')
      const label = kind==='users'?'用户':'群聊'
      const candidates = targets.filter(t=>t.kind===kind)
      const visible = candidates.filter(t=>matches(t,search))
      const add = () => {change(unique([...values,...splitIds(pending)]));type('')}
      return h('div',{className:'target-box'},
        h('strong',null,targetLabels[kind]+' · '+values.length),
        h('input',{type:'search',value:search,placeholder:'搜索'+label+'名称或 ID','aria-label':'搜索'+label,
          onChange:e=>filter(e.target.value),onKeyDown:e=>{if(e.key==='Enter')e.preventDefault()}}),
        h('div',{className:'candidates'},visible.length ? visible.map(({id,name})=>
          choice(h('span',null,name||id,name&&name!==id&&h('small',null,id)),
            values.includes(id),()=>change(toggleId(values,id)),id)) : h('small',null,'暂无匹配项，可直接添加 ID')),
        h('div',{className:'row'},
          h('textarea',{name:kind,rows:2,value:pending,placeholder:'ID 用换行、逗号或空格分隔','aria-label':'添加'+label+' ID',
            onChange:e=>type(e.target.value),onKeyDown:e=>{
              if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();add()}
            }}),
          button('添加',add,{disabled:!splitIds(pending).length})),
        h('div',{className:'chips'},values.map(id=>button((candidates.find(t=>t.id===id)?.name||id)+' ×',
          ()=>change(toggleId(values,id)),{key:id,title:id,'aria-label':'移除'+label+' '+id}))))
    }

    const identityNames = {owner:'Owner 私聊',other:'其他用户私聊',group:'群聊'}
    const modelName = (models,m) => models.some(n=>n!==m&&n.name===m.name)&&m.source ? m.name+' · '+m.source : m.name
    const mainModels = data => [...Object.values(data.primary), ...data.targetModels]
    const mixedMain = data => new Set(mainModels(data).map(r=>JSON.stringify(r))).size>1

    function RouteFields({data,row,update,prefix='',inheritLabel,placeholder='请选择模型',autoFocus=false,exclude=[],expert=false}) {
      const {models,currentModel,currentEffort} = data
      const inherited = row.model==='inherit'
      const mixed = expert && mixedMain(data)
      const main = expert ? data.primary.owner : {model:currentModel,reasoningEffort:currentEffort}
      const options = key => {
        if(key==='inherit' && mixed){
          const available = mainModels(data).flatMap(r=>models.find(m=>m.key===r.model)?.efforts||[])
          return [...new Map(available.map(e=>[e.id,e])).values()]
        }
        return models.find(m=>m.key===(key==='inherit'?main.model:key))?.efforts || []
      }
      const selected = models.find(m=>m.key===(inherited?main.model:row.model))
      const efforts = options(row.model)
      const unavailable = row.reasoningEffort && !efforts.some(e=>e.id===row.reasoningEffort)
      const partialMatch = mixed && !inherited && mainModels(data).some(r=>r.model===row.model)
      const sameAsMain = expert && !mixed && row.model===main.model
      const active = (inherited || sameAsMain) && main.reasoningEffort || selected?.defaultEffort
      const defaultName = inherited && mixed ? '' : efforts.find(e=>e.id===active)?.name || active
      const change = model => update({model,reasoningEffort:options(model).some(e=>e.id===row.reasoningEffort)?row.reasoningEffort:''})
      return h('div',{className:'expert-pair'},
        h('label',{className:'field'},'模型',
          h('select',{name:prefix+'model',value:row.model,required:true,autoFocus,
            onChange:e=>change(e.target.value)},
            inheritLabel ? h('option',{value:'inherit'},expert && !row.reasoningEffort ? '按 DSH 子智能体设置'
              : inheritLabel+(!mixed&&main.model?' · '+(models.find(m=>m.key===main.model)?.name||'暂不可用'):''))
              : h('option',{value:'',disabled:true},placeholder),
            !inherited && row.model && !selected && h('option',{value:row.model,disabled:true},(row.modelName||'原模型')+'（不可用）'),
            models.map(m=>h('option',{value:m.key,key:m.key,disabled:exclude.includes(m.key)},modelName(models,m))))),
        h('label',{className:'field'},'思考强度',
          h('select',{name:prefix+'reasoningEffort',disabled:!efforts.length&&!unavailable,
            value:row.reasoningEffort,onChange:e=>update({model:row.model,reasoningEffort:e.target.value})},
            h('option',{value:''},expert && inherited ? '按 DSH 子智能体设置'
              : partialMatch?'按会话或模型默认强度':(inherited?inheritLabel:sameAsMain?'跟随主模型':'模型默认')+(defaultName?' · '+defaultName:'')),
            unavailable && h('option',{value:row.reasoningEffort,disabled:true},row.reasoningEffort+'（原设置，暂不可用）'),
            efforts.map(e=>h('option',{value:e.id,key:e.id},e.name)))))
    }

    function BackupList({data,rows,change}) {
      const drag = React.useRef(null)
      function move(from,to) {
        if(from===null||from===to||from<0||from>=rows.length||to<0||to>=rows.length) return
        const next=[...rows]
        next.splice(to,0,...next.splice(from,1))
        change(next)
      }
      return h('div',{className:'backups'},
        rows.map((row,index)=>h('div',{className:'backup',key:index,
          onDragOver:e=>{if(drag.current!==null)e.preventDefault()},
          onDrop:e=>{e.preventDefault();move(drag.current,index);drag.current=null}},
          h('div',{className:'title'},
            h('strong',{draggable:true,title:'拖动排序',onDragStart:e=>{
              drag.current=index;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',String(index))
            },onDragEnd:()=>{drag.current=null}},'⠿ 备用 '+(index+1)),
            h('div',{className:'actions'},
              button('上移',()=>move(index,index-1),{className:'plain',disabled:!index}),
              button('下移',()=>move(index,index+1),{className:'plain',disabled:index===rows.length-1}),
              button('移除',()=>change(rows.filter((_,i)=>i!==index)),{className:'plain'}))),
          h(RouteFields,{data,row,prefix:'backup-'+index+'-',placeholder:'请选择备用模型',
            exclude:rows.filter((_,i)=>i!==index).map(r=>r.model),
            update:next=>change(rows.map((r,i)=>i===index?next:r))}))),
        button('添加备用模型',()=>change([...rows,{model:'',reasoningEffort:''}]),{
          disabled:rows.some(r=>!r.model)||!data.models.some(m=>!rows.some(r=>r.model===m.key))}),
        h('p',{className:'muted notice'},'按顺序尝试，自动跳过与首选重复的模型。切换提供商后，原会话上下文也会发送给备用模型。'))
    }

    const routeKinds = ['users','groups']
    function mainChanges(data,draft) {
      const fields = [...Object.keys(identityNames),'fallback']
      const changes = Object.fromEntries(fields.filter(k=>JSON.stringify(draft[k])!==JSON.stringify(data[k])).map(k=>[k,draft[k]]))
      for(const kind of routeKinds) {
        const before = data[kind], after = draft[kind]
        const ids = unique([...Object.keys(before),...Object.keys(after)]).filter(id=>
          before[id]?.model!==after[id]?.model || before[id]?.reasoningEffort!==after[id]?.reasoningEffort)
        if(ids.length) changes[kind]=Object.fromEntries(ids.map(id=>[id,after[id]??null]))
      }
      return changes
    }

    function RoutePicker({channel,kind,targets,rows,add,cancel}) {
      const [query,search] = useState('')
      const label = kind==='users'?'用户':'群'
      const id = query.trim()
      const available = targets.filter(t=>t.kind===kind && matches(t,query))
      const duplicate = Object.hasOwn(rows,id)
      const prefix = channel==='lark' ? (kind==='users'?'ou_':'oc_') : ''
      const valid = id && id.length<=256 && !/[\s\p{Cc}\p{Cf}]/u.test(id) && !(id in Object.prototype) && id!=='prototype' &&
        (!prefix || id.startsWith(prefix) && /^[a-zA-Z0-9_-]{1,96}$/.test(id.slice(prefix.length)))
      return h('div',{className:'target-box'},
        h('div',{className:'title'},h('strong',null,'选择'+label),
          button('取消添加',cancel,{className:'plain'})),
        h('div',{className:'row'},
          h('input',{type:'search',name:'targetQuery',autoFocus:true,value:query,
            'aria-label':'搜索'+label+'名称或输入 ID',placeholder:'搜索名称或输入'+label+' ID'+(prefix?'（'+prefix+'…）':''),
            onChange:e=>search(e.target.value),onKeyDown:e=>{if(e.key==='Enter')e.preventDefault()}}),
          button('按'+label+' ID 添加',()=>add(id),{disabled:!valid||duplicate||available.some(t=>t.name===id&&t.id!==id)})),
        available.length ? h('div',{className:'candidates'},available.map(t=>{
          const exists=Object.hasOwn(rows,t.id)
          return button(h(React.Fragment,null,h('span',null,t.name||t.id,t.name&&t.name!==t.id&&h('small',null,t.id)),
            exists&&'已指定'),()=>add(t.id),{key:t.id,className:'plain',disabled:exists})
        })) : h('small',null,duplicate?'已指定模型，可直接在列表中修改。':
          id&&!valid?'请检查'+label+' ID'+(prefix?'，应以 '+prefix+' 开头':'')+'。':'未找到匹配项，可输入完整的'+label+' ID。'))
    }

    function MainTargets({channel,data,draft,update,picking,pick}) {
      const names = new Map(data.targets.map(t=>[t.kind+':'+t.id,t.name]))
      function change(kind,id,row) {
        const next = {...draft[kind]}
        if(row) next[id]=row
        else delete next[id]
        update({[kind]:next})
      }
      return h(React.Fragment,null,
        h('h2',null,'按用户或群指定模型'),
        data.configured===false ? h('p',{className:'muted'},'请先配置机器人并绑定账号，再为用户或群指定模型。') :
        h(React.Fragment,null,
          h('p',{className:'muted'},'用户设置仅用于私聊（含 Owner），群设置适用于群内所有人。单独指定的模型优先于上方设置，共用下方备用列表。'),
          data.targetError && h('p',{className:'error',role:'alert'},data.targetError),
          routeKinds.map(kind=>Object.entries(draft[kind]).map(([id,row])=>{
            const target={kind,id,name:names.get(kind+':'+id)}
            return h('div',{className:'main-kind main-target',key:kind+':'+id},
              h('strong',null,targetTitle(target),target.name&&target.name!==id&&h('small',null,id)),
              h(RouteFields,{data,row,prefix:kind+'-'+id+'-',autoFocus:!row.model,update:next=>change(kind,id,next)}),
              button('恢复默认',()=>change(kind,id,null),{className:'plain','aria-label':'恢复'+targetLabels[kind]+' '+id+' 默认模型'}))
          })),
          picking ? h(RoutePicker,{channel,kind:picking,targets:data.targets,rows:draft[picking],
            cancel:()=>pick(null),add:id=>{change(picking,id,{model:'',reasoningEffort:''});pick(null)}}) :
          h('div',{className:'actions'},
            button('添加用户',()=>pick('users')),button('添加群聊',()=>pick('groups')))))
    }

    function MainPage({channel:[id,title],back}) {
      const [data,load] = useState(null)
      const [draft,set] = useState(null)
      const [error,fail] = useState('')
      const [busy,wait] = useState(false)
      const [saved,success] = useState(false)
      const [picking,pick] = useState(null)
      const url = 'main-agent?channel='+encodeURIComponent(id)
      const changes = draft ? mainChanges(data,draft) : {}
      const changed = !!Object.keys(changes).length
      const incomplete = draft && routeKinds.some(kind=>Object.values(draft[kind]).some(row=>!row.model))
      const canSave = changed && !busy && !picking && !incomplete
      const leave = () => (!changed && !picking) || window.confirm('放弃尚未保存的主 Agent 设置？')
      function update(patch) { set(old=>({...old,...patch}));success(false) }
      async function refresh() {
        wait(true);fail('');success(false)
        try {
          const result=await api(url)
          load(result);set(result);pick(null)
        } catch(e) {fail(e.message)}
        finally {wait(false)}
      }
      useEffect(()=>{refresh()},[id])
      async function submit(event) {
        event.preventDefault()
        if(!canSave)return
        wait(true);fail('')
        try {
          const {version}=await api(url,{version:data.version,...changes})
          const next={...draft,version}
          load(next);set(next);success(true)
        } catch(e) {fail(e.message)}
        finally {wait(false)}
      }
      return h(React.Fragment,null,
        button('‹ 返回机器人列表',()=>{if(leave())back()},{className:'plain muted',disabled:busy}),
        h('div',{className:'title'},h('h1',null,title+' · 主 Agent'),
          button('刷新',()=>{if(leave())refresh()},{className:'plain muted',disabled:busy})),
        !draft ? h('div',{className:'empty'},error||'读取中…') :
        h('form',{className:'form expert-form main-form',onSubmit:submit},
          h('fieldset',{disabled:busy},
            h('p',{className:'muted'},'按会话类型选择模型和思考强度。定时任务和耗时归类跟随所属会话。'),
            Object.entries(identityNames).map(([key,label])=>h('div',{className:'main-kind',key},
              h('strong',null,label,key==='group'&&h('small',null,'含免 @ 群及 Owner 在群里的消息')),
              h(RouteFields,{data,row:draft[key],prefix:key+'-',inheritLabel:'跟随机器人',update:row=>update({[key]:row})}))),
            h(MainTargets,{channel:id,data,draft,update,picking,pick}),
            h('h2',null,'备用模型'),
            h('p',{className:'muted'},'三类会话和选择继承的专家共用此列表。通用委派只用其中获 DSH 授权的模型。留空就不自动切换。'),
            h(BackupList,{data,rows:draft.fallback,change:fallback=>update({fallback})})),
          h('div',{className:'controls'},
            error ? h('p',{className:'error',role:'alert'},error) :
              h('small',{role:'status'},picking?'请选择对象或取消添加。':incomplete?'请为新增的用户或群选择模型。':
                saved?'已保存，从下一条消息开始生效。':'当前任务不受更改影响。'),
            button('取消',()=>{if(leave())back()},{disabled:busy}),
            h('button',{type:'submit',className:'primary',disabled:!canSave},busy?'处理中…':'保存'))))
    }

    function ExpertModels({data,draft,update}) {
      const fallback=draft.fallback
      const mode = fallback==='inherit' ? 'inherit' : fallback.length ? 'custom' : 'off'
      const custom=mode==='custom'
      const change = rows => update({fallback:rows})
      const initial = draft.previousBackups || (data.fallback.length ? data.fallback : [{model:'',reasoningEffort:''}])
      const switchTo = value => update({
        fallback:value==='inherit'?'inherit':value==='custom'?initial:[],
        previousBackups:custom?fallback:draft.previousBackups,
      })
      return h(React.Fragment,null,
        h('h2',null,'模型与思考强度'),
        data.modelError && h('p',{className:'error',role:'alert'},data.modelError),
        h(RouteFields,{data,row:draft,update,expert:true,inheritLabel:'跟随主模型'}),
        h('p',{className:'muted notice'},draft.model==='inherit'
          ? '仅指定强度时使用主模型。两项都未指定时，主 Agent 可从 DSH 授权的模型中选择。未选择时使用子智能体默认模型，未设默认模型则跟随主会话。'
          : '未指定强度时，同一模型跟随主会话，跨模型使用模型默认强度。'),
        h('label',{className:'field'},'备用模型',
          h('select',{name:'fallbackMode',value:mode,onChange:e=>switchTo(e.target.value)},
            h('option',{value:'inherit'},'继承主 Agent 备用列表（'+data.fallback.length+'）'),
            h('option',{value:'custom'},'自定义备用列表'),
            h('option',{value:'off'},'禁用自动回退'))),
        custom && h(BackupList,{data,rows:fallback,change}),
        mode==='inherit' && data.fallback.length>0 && h('small',null,data.fallback.map(r=>data.models.find(m=>m.key===r.model)?.name||'不可用').join(' → ')))
    }

    function ExpertEditor({channel,store,expert,copy,cancel}) {
      const {data,saving,error,save} = store
      const create = !expert || !!copy
      const [detail,loaded] = useState(expert?null:{skillText:''})
      const [readError,fail] = useState('')
      const [pending,type] = useState({users:'',groups:''})
      const customTools = expert?.tools.filter(t=>!knownTools.includes(t)).join(', ')||''
      const [draft,set] = useState(()=>({
        id:'',name:'',description:'',instructions:'',enabled:true,tools:readTools,keywords:[],fallback:'inherit',
        model:'inherit',reasoningEffort:'',useSkill:false,...expert,
        ...(create?{id:'',owner:true,users:[],groups:[]}:{}),
        ...(copy?{name:expert.name+' 副本'}:{}),
        keywordText:expert?.keywords.join('\n')||'',customTools,
      }))
      const update = patch => set(old=>({...old,...patch}))
      useEffect(()=>{
        if(!expert) return
        let active = true
        api(expertUrl(channel,{id:expert.id})).then(result=>{
          if(!active) return
          if(result.version!==data.version) throw new Error('专家配置已变更，请刷新后重新打开。')
          loaded(result)
        }).catch(e=>{if(active) fail(e.message)})
        return ()=>{active=false}
      },[channel,expert,data.version])
      if(!detail) return h('div',{className:'empty',role:readError?'alert':'status'},
        h('p',{className:readError?'error':'muted'},readError||'读取专家指令…'),button('取消',cancel))
      const skillText = draft.skillText ?? detail.skillText ?? ''
      function submit(event) {
        event.preventDefault()
        const {id,name,description,instructions,enabled,owner,users,groups,fallback,model,reasoningEffort,useSkill} = draft
        const body = {action:'save',create,id,name,description,instructions,enabled,owner,useSkill,
          users:unique([...users,...splitIds(pending.users)]),groups:unique([...groups,...splitIds(pending.groups)]),
          tools:draft.customTools===customTools ? draft.tools :
            unique([...draft.tools.filter(t=>knownTools.includes(t)),...splitIds(draft.customTools)]),
          keywords:draft.keywordText===expert?.keywords.join('\n') ? expert.keywords :
            unique(draft.keywordText.split(/[\n,，]+/).map(w=>w.trim()).filter(Boolean))}
        // An unrelated edit must not revalidate a model missing from today's catalog.
        if(create || model!==expert.model || reasoningEffort!==expert.reasoningEffort) Object.assign(body,{model,reasoningEffort})
        if(create || JSON.stringify(fallback)!==JSON.stringify(expert.fallback)) body.fallback=fallback
        if(useSkill && (create || skillText!==detail.skillText)) body.skillText=skillText
        return save(body,cancel)
      }
      function field(name,label,props={}) {
        return h('label',{className:'field'},label,h(props.rows?'textarea':'input',{
          name,value:draft[name],onChange:e=>update({[name]:e.target.value}),...props}))
      }
      const targets = expertTargets(data)
      return h('form',{className:'form expert-form',onSubmit:submit},
        h('fieldset',{disabled:saving},
          h('div',{className:'title'},h('h2',{style:{border:0,paddingTop:0}},copy?'复制专家':create?'新建专家':'编辑专家'),
            choice('启用专家',draft.enabled,enabled=>update({enabled}))),
          copy && h('p',{className:'muted'},'请填写新 ID。副本默认只授权给 Owner。'),
          h('div',{className:'expert-pair'},
            field('id','专家 ID',{required:true,readOnly:!create,autoFocus:true,maxLength:48,pattern:'[a-z][a-z0-9_\\-]{0,47}',
              title:'小写字母开头，可包含小写字母、数字、下划线和短横线，最多 48 位',placeholder:'小写字母开头，创建后不可修改'}),
            field('name','名称',{required:true,maxLength:64,placeholder:'例如 报表审查'})),
          field('description','职责',{rows:2,required:true,maxLength:800,placeholder:'说明专家擅长什么，以及何时应委派给它'}),
          field('instructions','指令',{rows:4,maxLength:16000,placeholder:'描述工作步骤、约束和结果格式'}),
          field('keywordText','触发关键词',{rows:2,placeholder:'每行一项，或用逗号分隔。已授权会话中命中原文时自动委派。'}),
          h('div',{className:'choices'},choice('加载额外指令文件 SKILL.md',draft.useSkill,useSkill=>update({useSkill}))),
          draft.useSkill && h('label',{className:'field'},'SKILL.md',
            detail.skillError && h('span',{className:'error'},detail.skillError),
            h('textarea',{name:'skillText',rows:7,required:true,maxLength:32000,value:skillText,placeholder:'填写额外指令，支持 Markdown',
              onChange:e=>update({skillText:e.target.value})})),
          h(ExpertModels,{data,draft,update}),
          h('h2',null,'可用工具'),
          h('div',{className:'choices'},knownTools.map(id=>choice(id,draft.tools.includes(id),
            ()=>update({tools:toggleId(draft.tools,id)}),id))),
          field('customTools','自定义工具 ID',{placeholder:'多个 ID 用逗号或空格分隔，仅可使用当前会话已有的工具'}),
          h('h2',null,'授权范围'),
          h('div',{className:'choices'},choice('所有 Owner 私聊',draft.owner,owner=>update({owner}))),
          h('div',{className:'expert-pair'},['users','groups'].map(kind=>h(TargetPicker,{
            key:kind,kind,targets,values:draft[kind],change:values=>update({[kind]:values}),
            pending:pending[kind],type:text=>type({...pending,[kind]:text})})))),
        h('div',{className:'controls'},
          error && h('p',{className:'error',role:'alert'},error),
          button('取消',cancel,{disabled:saving}),
          h('button',{type:'submit',className:'primary',disabled:saving},saving?'保存中…':'保存')))
    }

    function targetTitle({kind,id,name}) {
      return kind==='owner' ? 'Owner 私聊' : targetLabels[kind]+' · '+(name||id)
    }
    function GrantDialog({store,target,close}) {
      const {data,error,loading,saving,save} = store
      const [ids,select] = useState(()=>target?data.experts.filter(e=>authorized(e,target)).map(e=>e.id):[])
      const submit = () => save({action:'authorize',kind:target.kind,targetId:target.kind==='owner'?'':target.id,ids},close)
      return h('div',{className:'mask',onMouseDown:e=>{if(e.target===e.currentTarget&&!saving)close()},
        onKeyDown:e=>{if(e.key==='Escape'&&!saving)close()}},
        h('section',{className:'dialog grant',role:'dialog','aria-modal':true,'aria-label':'授权专家'},
          h('h2',null,'授权专家'),
          loading ? h('p',{className:'muted'},'读取中…') :
          !data ? null : !target ? h('p',{className:'muted'},'当前机器人尚未绑定或会话不可用。') :
          h(React.Fragment,null,
            h('p',null,targetTitle(target)),
            target.kind==='owner' ? h('small',null,'此处的授权适用于所有 Owner 私聊。') :
              target.name && target.name!==target.id && h('small',null,target.id),
            data.experts.length ? h('fieldset',{className:'candidates',disabled:saving},data.experts.map(e=>
              choice(h('span',null,e.name,!e.enabled&&'（已停用）',h('small',null,e.id)),
                ids.includes(e.id),()=>select(toggleId(ids,e.id)),e.id))) :
              h('p',{className:'notice muted'},'暂无专家，请先在「专家管理」中新建。')),
          error && h('p',{className:'error notice',role:'alert'},error),
          h('div',{className:'controls'},
            button('取消',()=>close(),{disabled:saving,autoFocus:true}),
            !loading && !data && button('重试',()=>store.refresh()),
            target && !!data?.experts.length && button(saving?'保存中…':'保存',submit,{className:'primary',disabled:saving||loading}))))
    }

    function AuthorizationList({store}) {
      const {data} = store
      const [selected,open] = useState(null)
      const [query,search] = useState('')
      const id = query.trim()
      const targets = expertTargets(data).filter(t=>matches(t,query)||targetTitle(t).toLowerCase().includes(query.trim().toLowerCase()))
      return h(React.Fragment,null,
        h('input',{type:'search',name:'targetQuery',maxLength:256,className:'target-search','aria-label':'搜索授权会话',placeholder:'搜索用户、群聊名称或 ID',
          value:query,onChange:e=>search(e.target.value)}),
        !targets.length && h('div',{className:'empty muted'},'未找到匹配会话',
          id && !/[\s,，;；]/.test(id) && h(React.Fragment,null,
            h('small',null,'若已输入完整的平台 ID，可直接授权。'),
            h('div',{className:'row'},
              button('按用户 ID 授权',()=>open({kind:'users',id})),
              button('按群 ID 授权',()=>open({kind:'groups',id}))))),
        targets.map(t=>{
          const names = data.experts.filter(e=>authorized(e,t)).map(e=>e.name+(e.enabled?'':'（已停用）'))
          return h('div',{className:'expert-row',key:t.kind+':'+t.id},
            h('div',{className:'expert-info'},
              h('strong',null,targetTitle(t)),h('small',null,t.kind==='owner'?'适用于所有 Owner':t.name&&t.name!==t.id?t.id:''),
              h('p',{className:'muted'},names.join('、')||'未授权专家')),
            button('授权专家',()=>open(t),{disabled:store.saving}))
        }),
        selected && h(GrantDialog,{store,target:selected,close:()=>{store.clear();open(null)}}))
    }

    function ThreadGrant({channel,thread,close}) {
      const store = useExpertData(channel,thread)
      return h(GrantDialog,{key:store.data?.version??'loading',store,target:store.data?.target,close})
    }

    const categories = { '':'全部', owner:'Owner 私聊', other:'其他私聊', group:'群聊' }
    const when = (time,short=false) => {
      const d = new Date(time)
      const clock = d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
      if (!short) return d.toLocaleDateString('zh-CN')+' '+clock
      return d.toDateString()===new Date().toDateString()?clock:(d.getMonth()+1)+'/'+d.getDate()
    }

    // Each thread/filter mounts a fresh page. Late replies stay in the old component.
    function useHistory(channel,params) {
      const [rows,setRows] = useState([])
      const [quoteReplies,setQuoteReplies] = useState()
      const [next,setNext] = useState(null)
      const [loading,setLoading] = useState(true)
      const [error,fail] = useState('')
      const scroll = React.useRef(null)
      const anchor = React.useRef(0)
      async function load(before) {
        setLoading(true)
        fail('')
        try {
          const query = new URLSearchParams({channel,...params})
          if(before) query.set('before',before)
          const data = await api('history?'+query)
          if (!before) setQuoteReplies(data.quoteReplies)
          if (params.thread && before && scroll.current) {
            anchor.current = scroll.current.scrollHeight - scroll.current.scrollTop
          }
          setNext(data.next)
          setRows(old => {
            if (!before) return data.messages || data.threads
            return params.thread ? [...data.messages,...old] : [...old,...data.threads]
          })
        } catch(e) { fail(e.message) }
        finally { setLoading(false) }
      }
      useEffect(()=>{load()},[])
      React.useLayoutEffect(()=>{
        if(params.thread && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight - anchor.current
      },[rows])
      const control = error ? h('div',{className:'empty error',role:'alert'},error,button('重试',()=>load(next))) :
        next ? button(loading?'读取中…':params.thread?'查看更早消息':'更多会话',()=>load(next),
          {className:'plain more',disabled:loading}) :
          loading ? h('div',{className:'empty muted'},'读取中…') : null
      return {rows,scroll,control,quoteReplies,setQuoteReplies}
    }

    function Transcript({channel,entry,back}) {
      const {rows,scroll,control,quoteReplies,setQuoteReplies} = useHistory(channel,{thread:entry.thread})
      const [saving,setSaving] = useState(false)
      const [error,fail] = useState('')
      const [grant,open] = useState(false)
      const [count,setCount] = useState(null)
      function closeGrant(data) {
        if(data?.target) setCount(data.experts.filter(e=>authorized(e,data.target)).length)
        open(false)
      }
      async function toggleQuotes() {
        setSaving(true)
        fail('')
        try {
          const data = await api('lark/quote-replies',{thread:entry.thread,enabled:!quoteReplies})
          setQuoteReplies(data.quoteReplies)
        } catch(e) { fail(e.message) }
        finally { setSaving(false) }
      }
      return h('section',{className:'reader'},
        h('header',null,button('‹ 会话',back,{className:'plain mobile-back'}),
          h('div',{className:'thread-info'},
            h('strong',{className:'ellipsis',title:entry.peer},entry.title||entry.peer),
            h('small',{className:'ellipsis'},categories[entry.kind]+' · '+entry.total+' 条')),
          h('div',{className:'actions'},
            button(h(React.Fragment,null,'授权专家',count!==null && h('span',{className:'count'},count)),()=>open(true),{className:'plain'}),
            channel==='lark' && typeof quoteReplies==='boolean' &&
              button(h(React.Fragment,null,'引用回复',h('span',{'aria-hidden':true})),toggleQuotes,{
                className:'plain quote-switch',role:'switch','aria-checked':quoteReplies,disabled:saving,
                title:'在此聊天中引用触发消息发送回复和后台任务通知',
              }))),
        grant && h(ThreadGrant,{channel,thread:entry.thread,close:closeGrant,key:entry.thread}),
        error && h('div',{role:'alert',className:'error'},error),
        h('div',{className:'timeline',ref:scroll},control,
          !control&&!rows.length&&h('div',{className:'empty muted'},'该会话暂无消息'),
          rows.map(m=>h('div',{className:'message '+m.role,key:m.seq},
            h('small',{title:m.sender},m.role==='bot'?'机器人':m.name||m.sender,' · ',when(m.time),
              m.state==='edited'?' · 已编辑':''),
            m.state==='recalled'?h('small',null,'消息已撤回'):h('p',{dir:'auto'},m.text)))))
    }

    function Inbox({channel,kind,selection,choose}) {
      const {rows,control} = useHistory(channel,{kind})
      const selected = rows.find(row=>row.thread===selection)
      const current = selected || rows[0]
      if (!rows.length) return control || h('div',{className:'empty'},
        h('strong',null,kind?'暂无'+categories[kind]+'记录':'暂无聊天记录'),
        h('small',null,'机器人收到消息后，会在这里显示对话。'))
      return h('div',{className:'history'+(selected?' reading':'')},
        h('nav',{className:'inbox','aria-label':'会话列表'},
          rows.map(item=>button(h(React.Fragment,null,
            h('small',null,categories[item.kind],h('time',null,when(item.time,true))),
            h('strong',null,item.title||item.peer),
            h('span',{className:'ellipsis muted'},item.state==='recalled'?'消息已撤回':item.preview)),
            ()=>choose(item.thread),{key:item.thread,className:'thread',title:item.peer,'aria-current':item===current})),
          control),
        h(Transcript,{channel,entry:current,back:()=>choose(null),key:current.thread+(selected?'open':'')}))
    }

    function History({channel:[id,title],back}) {
      const [kind,filter] = useState('')
      const [revision,refresh] = useState(0)
      const [selection,choose] = useState(null)
      return h(React.Fragment,null,
        button('‹  返回机器人列表',back,{className:'plain muted back'}),
        h('div',{className:'title'},h('h1',null,title+' · 聊天记录'),
          button('刷新',()=>refresh(revision+1),{className:'plain muted'})),
        h('div',{className:'filters'},Object.entries(categories).map(([key,label])=>
          button(label,()=>{filter(key);choose(null)},{key,'aria-pressed':kind===key}))),
        h(Inbox,{channel:id,kind,selection,choose,key:kind+revision}))
    }

    function Page() {
      const [data,update] = useState(null)
      const [error,fail] = useState('')
      const [states,setStates] = useState({})
      const [scope,edit] = useState(null)
      const [detail,show] = useState(null)
      const [history,view] = useState(null)
      const [experts,manage] = useState(null)
      const [main,configure] = useState(null)
      const [sessionEditor,showSessions] = useState(false)
      const [counts,setCounts] = useState({})
      function refreshCounts() {
        api('experts').then(result=>setCounts(result.counts)).catch(()=>setCounts({}))
      }
      const [loading,load] = useState(true)
      async function refresh() {
        load(true)
        refreshCounts()
        try {
          const fresh = await Promise.all(channels.map(async ([id])=>{
            try {return [id,await api(id+'/state')]} catch {return [id,null]}
          }))
          setStates(Object.fromEntries(fresh))
          update(await api('models'))
          fail('')
        } catch(e) {fail(e.message)}
        finally {load(false)}
      }
      useEffect(()=>{refresh()},[])
      return h('div',{className:'im-shell'},h('style',null,css),h('div',{className:'im-body'},
        main ? h(MainPage,{channel:main,back:()=>{configure(null);refresh()}}) :
        experts ? h(ExpertPage,{channel:experts,back:()=>{manage(null);refreshCounts()}}) :
        history ? h(History,{channel:history,back:()=>view(null)}) :
        detail ? h(BotForm,{channel:detail,state:states[detail[0]],refresh,back:()=>show(null)}) :
        h(React.Fragment,null,
          h('div',{className:'title'},h('h1',null,'IM机器人'),
            h('div',{className:'row'},button('会话设置',()=>showSessions(true)),
              button(loading?'读取中…':'刷新',refresh,{disabled:loading,className:'plain muted'}))),
          h('div',{className:'line'},
            h('div',null,h('strong',null,'IM 默认模型'),
              h('small',null,data?.overrides.default?'仅用于 IM，不影响 Web 对话':'跟随 Web 默认模型和思考强度')),
            !data&&loading?h('small',null,'读取中…'):h(Picker,{data,scope:'default',open:edit})),
          error && h('p',{className:'error',role:'alert'},error),
          data?.failures>0 && h('p',{className:'muted'},'部分模型暂时无法读取，请稍后刷新。'),
          h('h2',null,'机器人管理'),
          h('div',{className:'grid head muted'},...['平台','状态','模型与思考强度','操作'].map(s=>h('span',{key:s},s))),
          channels.map(channel=>{
            const [id,title,color,d] = channel
            const status = states[id]
            return h('div',{className:'grid',key:id},
              h('div',{className:'row'},h('span',{className:'logo',style:{background:color}},icon(d,22)),title),
              h('span',{className:'muted'},h('i',{className:'dot'+(status?.running?' live':'')}),
                !status?(loading?'读取中':'不可用'):status.running?'运行中':status.enabled?'未运行':'已关闭'),
              h(Picker,{data,scope:id,open:edit}),
              h('div',{className:'actions'},
                button('主 Agent',()=>configure(channel),{className:'plain','aria-label':title+' 主 Agent'}),
                button(h(React.Fragment,null,'专家管理',h('span',{className:'count'},counts[id]??'–')),
                  ()=>manage(channel),{className:'plain','aria-label':title+' 专家管理'}),
                button('聊天记录',()=>view(channel),{className:'plain','aria-label':title+' 聊天记录'}),
                button('管理',()=>show(channel),{disabled:!status,'aria-label':'管理 '+title})))
          }),
          sessionEditor && h(SessionEditor,{close:()=>showSessions(false)}),
          scope&&h(ModelEditor,{data,scope,close:()=>edit(null),saved:next=>{update(next);edit(null)}})
        )))
    }

    return {
      inject:['slots'],
      apply(ctx) {
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'im-bots'},Page))
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({
          name:'sidebar.panellist',id:'im-bots',order:-10,label:()=> 'IM机器人',
        },RobotIcon))
      },
    }
  },
})
