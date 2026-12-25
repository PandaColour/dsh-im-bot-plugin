# Web 专家管理 Implementation Plan

目标是让 Web 管理员和 Owner 私聊维护同一份专家配置，并把每个专家的模型与思考强度传到 DSH 子会话。

## Global Constraints

Node 24、现有 React 模块、SQLite、YAML，不引入构建或联网依赖。已认证的 Web 管理后台和经过真实身份校验的 Owner 私聊分开鉴权。普通私聊按用户 ID，群聊按聊天 ID 使用专家，群内 Owner 同样按群授权。各机器人只访问当前 profile 的 extensions/<channel>/subagents.yaml 和 subagents/<id>/SKILL.md。专家权限受当前会话和工作区约束，原生 Web Agent 不挂载 IM 工具。默认无内置专家，不查询用量，不跨机器人复制。

### Task 1: Web 管理界面

仅编辑 client.js，在已有 DSH 模块内实现完整中文界面，复用现有 api()、CSS 变量和 React 写法。仅改 Web 客户端，不改后端、安装包配置或真实服务。
- [x] 在当前工作区以外的上级临时目录先写界面验收脚本，验证初始代码没有入口。为四平台每一行添加「专家管理」和数量，保留聊天记录、管理，适配窄屏。点击进入当前机器人的独立页面，包含返回、刷新、新建专家、专家列表和会话授权。未配置机器人给出绑定提示，已绑定且关闭时可管理。空状态、加载、错误、保存中状态需处理。
- [x] 专家列表显示名称、模型和思考强度、授权范围、启停状态。支持编辑、新建、复制到新 ID（默认仅 Owner，不照搬授权）、启停、确认删除。编辑器提供 ID（创建后不可变）、名称、职责、指令、触发关键词、启用状态、可编辑 SKILL.md、工具多选和自定义工具 ID（默认 read/read_image/glob/grep，可选 write/edit/apply_patch 等）、模型、思考强度、模型失败回退。支持跟随主模型时单独覆盖思考强度。只显示对应模型支持的强度，切换模型清理不兼容值，无提供商配置。遵循现有风格，紧凑易读，明确保存/取消。旧配置或模型目录不可用时不要丢失未动的值。
- [x] 权限编辑支持 Owner 开关、用户和群聊分开多选、按名称/ID 搜索、批量手输 ID 与移除。会话授权反向列表包括 Owner 私聊（统一开关，明确适用所有 Owner）、用户、群、已有手工 ID，支持按会话勾选多个专家，包括停用专家。聊天记录右上方在引用回复旁加「授权专家」快捷入口，使用相同勾选控件，保存成功后更新。切换会话时不得串状态。写入发生版本冲突保留输入，提示刷新。保持原 IM 页面、聊天记录、模型选择功能。
- [x] 运行 node --check client.js 和界面验收，报告覆盖项。集成浏览器验证、后端及部署由主任务负责。

接口约定（此处 URL 均为 api() 参数）。GET experts 返回 {ok:true,counts:{lark:0,...}}。GET experts?channel=lark 返回 {ok:true,configured,version,experts,targets,models,currentModel,currentEffort,modelError?}。未绑定时 configured=false。experts 为数组，字段 {id,name,description,instructions,enabled,owner,users,groups,tools,keywords,fallback,model,modelName,reasoningEffort,useSkill}，model 是 'inherit' 或不透明模型 key，reasoningEffort 为 '' 或强度 ID。targets 是 [{kind:'users'|'groups',id,name}]，不含 Owner。models 是 [{key,name,source,model,defaultEffort,efforts:[{id,name}]}]，currentModel 为主模型 key，currentEffort 为当前强度 ID。打开已有专家编辑或复制时读取 GET experts?channel=lark&id=audit，返回 {ok:true,version,skillText,skillError?}，与列表 version 比较。打开聊天记录快捷授权时 GET experts?channel=lark&thread=...，返回上述完整列表和 target:{kind:'owner'|'users'|'groups',id,name}。提交时附同一 thread，服务端核实归属。
所有写入 POST experts?channel=lark，均需 version，返回 {ok:true} 或 {ok:false,error}，成功后重新获取。保存传 {version,action:'save',id,create:boolean,name,description,instructions,enabled,owner,users,groups,tools,keywords,fallback,model,reasoningEffort,useSkill,skillText?}，不要发 modelName 等额外字段。仅在修改指令文件或新建并启用文件时提交 skillText。可跳过未变的 model 和 reasoningEffort。启停或删除 {version,action:'enable'|'disable'|'remove',id}。按会话保存 {version,action:'authorize',kind:'owner'|'users'|'groups',targetId,ids:[专家ID],thread?}，owner 时 targetId 为空字符串。不发送文件路径、身份、机器人凭据或原始聊天正文。

### Task 2: 配置、权限和运行

- [x] 在 packages/task-orchestrator/test 下为共用配置、版本冲突、授权和文件读写添加测试，运行 node --test 验证旧版未提供这些能力。
- [x] 在 src/experts.js 共用写队列、账号检查、配置版本、批量授权，防止旧页面覆盖 Owner 的修改。只写入指定专家的固定文件名，校验路径和符号链接。src/expert-tools.js 扩展私聊管理。
- [x] 在 src/expert-admin.js 注册鉴权接口，src/history.js 提供按机器人隔离的授权候选，index.js 挂载。src/expert-runtime.js 传递模型强度并验证续接边界。用节点测试验证四个平台、热更新与撤权。

### Task 3: 联调、安装

- [x] 更新 docs/im-web.md，运行 npm test。隔离 DSH_HOME 和本地模型、模拟飞书验证 Web ↔ Owner 双向配置和调用参数。检查桌面、手机、未配置与已停用状态。
- [x] 记录现有配置校验值，确认待安装包等于隔离验证包，安装到 web 并重启 3080，检查模型和渠道状态、配置及专家管理接口。保留用户已有数据。
