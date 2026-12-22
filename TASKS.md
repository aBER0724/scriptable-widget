# Agent Widget · 可从网页换内容的 Scriptable 小组件

目标：Agent 和用户都能创作、试画、入库，在 Web 为手机每一个固定槽位选作品、改参数。一次装好本地脚本后，自动重绘或点按同步，无需复制新的脚本。第一版交付可本地运行、可自行部署的单用户实现、协议与样例，不动用户既有脚本、不上传私人配置、不代开付费服务或部署。真实 iPhone、外部模型及托管环境单列实测状态。

验收主线：空库 → 用外部 API 上传 A/B 两种风格 → Web 预览、调参、切换同一槽位 → 设备读取最新快照 → 断网仍有上次成功内容。另一槽位不变，旧写入不覆盖新值。Web 生成只产草稿。基线只有独立 JS，无上述链路。统一验收命令 `npm run verify`，安装用 `npm ci`（Node 22+，根目录 npm，ES modules）。

## 决策和接口约束

- v1 作品包 `{protocol:1,id,name,views,defaults}`。`views` 是以 small/medium/large 为键的非空子集，值是完整静态 SVG 字符串（安全子集），`defaults` 为参数名→字符串，`{{key}}` 仅绑定文本，通过转义替换。设计坐标 160×160 / 344×160 / 344×360，非 iOS 固定尺寸。画布内沿 12 为内容安全参考线，外扩 4 为可选出血；允许背景越界、导出裁切。SVG 必须是 viewBox="0 0 W H"，不符拒绝；PNG 只导出画布 [0,W]×[0,H] 的 2 倍像素。安全线含边界，关键文字建议放线内；线外至裁切线显示风险带，外扩 4 为出血示意，再远也只裁切，不因图形越线拒绝。Web 标线是视觉检查，不声称检测所有路径或文字边界。不规定配色、构图、字体或组件模板。服务端使用 @resvg/resvg-js 栅格化，传给手机和网页的都是同一份 PNG 预览；不执行作品代码，不将 SVG 插入 DOM。
- 同源服务，Bearer 令牌由环境配置，管理、Agent（创作/试画/上传）、设备（仅读快照）分权。`/api/v1` 下：`POST /preview {widget,family,params?}` → `{image}`；`POST /widgets` 传作品包，返回存入的 `{widget,version}`；`GET /widgets` → `{widgets:[{widget,version}]}`（含历史）；`GET /slots` → `{slots:[slot]}`；`PUT /slots/:id {widgetId,version,family,params,expectedRevision}` → slot `{id,widgetId,version,family,params,revision}`，0 表示新建，冲突 409；`GET /slots/:id/snapshot?family=medium` → `{protocol:1,slotId,revision,family,image}`，image 均为无前缀 PNG base64；`POST /generate {prompt}` → `{widget}`，未配置返回 503。错误 `{error:{code,message}}`。所有写操作先验证再落盘。Web 手输管理令牌，仅存内存；管理可调全部接口，Agent 仅 POST /preview 和 /widgets，设备仅 GET 快照。未认证 401、越权 403。版本、修订均为从 1 起的整数，id 和槽位名均为 /^[a-zA-Z0-9_-]{1,64}$/。缺作品、版本或槽位 404；未声明视图或非法参数 422；槽位 family 为准，设备 family 必填且不符 409 FAMILY_MISMATCH，Web 不允许缺视图的绑定。参数只覆盖已声明键，未覆盖取默认值。Agent 可用 JSON 上传，不必调用模型。
- Scriptable 用 `args.widgetParameter` 固定槽位。每次重绘都请求快照。优先用支持的交互控件（`WidgetStack.setAction` 或 `addRefreshButton`）触发，旧版 URL 运行脚本刷新缓存并预览。不可把网页已保存说成桌面已刷新，不承诺 iOS 定时。官方参考 https://scriptable.app/docs/reference/listwidget/ 和 https://scriptable.app/docs/reference/widgetstack/ 。

## 任务

- [x] T1 基础门禁（dev-1，cc9151b，合入 15900da，复审 PASS，main verify 通过，2 个语法检查，尚无测试）。依赖无。`package.json`、`package-lock.json`、`scripts/verify.mjs`、`AGENTS.md`、`.gitignore`。提供 npm ci、npm run verify；预装 T2 需要的 @resvg/resvg-js、saxes、ajv，不引入前端构建。最小检查现有跟踪 JS 的 Scriptable 语法（支持顶层 await），发现 test/*.test.mjs；不得扫描其他工作树。验收 `npm ci && npm run verify`，不要求将无关本地脚本入库。
- [!] T2 作品协议及渲染（dev-3，复审未过，未合入；保留在 `failed/feat/T2-widget-protocol`，末端 `03e5202`）。依赖 T1 合入后验收。`protocol/`、`examples/`、`test/protocol.test.mjs`。提供 schema、Agent 编写规范、两个风格明显不同且三尺寸齐全的作品、共享校验与栅格化，校验 viewBox 和输出裁切/非法 SVG/资源上限与文本转义。验收 `node --test test/protocol.test.mjs`，含 6 张 PNG 尺寸与拒绝用例。
  - 阻断：`protocol/index.mjs:194` 的偏移映射固定使用 XML 1.0 规则。声明 XML 1.1 时，同一文本节点中出现 `{{label}}` 和 U+0085、U+2028 或 CR 后接 U+0085，`ca36054` 接受，`03e5202` 报 `cannot map text node bytes to decoded text`。现有 14 项测试通过，但未覆盖 XML 1.1。重启时按解析器实际 XML 版本同时覆盖两版及 CRLF 对照，保留字符引用与 64 KiB 边界测试。
- [x] T3 Scriptable 客户端（dev-4，96a2c23，复审 PASS，已合入 2833ee6，main verify 通过，19 项测试）。依赖 T1 合入后验收。`scriptable/`、`test/scriptable.test.mjs`。首次配置与 Keychain、槽位、刷新、交互降级、独立缓存及错误提示。验收 `node --test test/scriptable.test.mjs`，以本地模拟验证切换、离线、错误快照、动作与回退，标明真机差异。
- [x] T4 Web 工作台（dev-2，fc67754，复审 PASS，已合入 9e38632，main verify 通过，28 项测试）。依赖 T1 合入后验收。`web/`、`test/web.test.mjs`。原生 HTML/CSS/JS，移动与桌面适配；作品库、上传/编辑、三尺寸预览与可切换的安全线/出血线、调参、选择槽位和历史版本、切换、内嵌 Agent 生成及试画、错误反馈。验收 `node --test test/web.test.mjs` 覆盖请求/状态和失败；浏览器走查由 T7 负责。
- [~] T5a 作品库及槽位。依赖 T2。`server/store.mjs`、`test/store.test.mjs`。持久化与原子更新、历史版本、参数和尺寸约束、快照。验收 `node --test test/store.test.mjs` 含重启、版本、并发、失败与隔离。
- [~] T5b 模型接口。依赖 T2。`server/generate.mjs`、`test/generate.test.mjs`。可配置 OpenAI 兼容生成（超时、受限、重新校验），只返回草稿。验收 `node --test test/generate.test.mjs` 本地模型替身，覆盖未配置、失败和无效作品。
- [~] T5c 云端服务。依赖 T4、T5a、T5b、T6。`server/index.mjs`、`server/http.mjs`、`package.json`、`test/server.test.mjs`。静态页、全部 API、分权、npm start（node server/index.mjs）。验收 `node --test test/server.test.mjs` 真实本地 HTTP 测全部端点、错误和权限矩阵。
- [!] T6 完整门禁和 CI（dev-1，最新主线合入后 T9 两个文件格式检查失败，已撤回合并，待最后整合）。依赖 T1。`scripts/`、`package*.json`、lint 配置、`.github/workflows/`。跨三系统 `npm ci && npm run verify`，加适用的 lint/格式、未使用代码、手写源码行数检查；不修改其他任务文件，不检查第三方代码。无编译和类型构建的纯 JS 不引入空步骤。T5、T7 的真实运行用例随 test 自动纳入。
- [~] T8 回归检查。依赖 T2、T3。`test/invariants.test.mjs`：针对两轮审查重复发现的边界问题，复用现有渲染器和模拟宿主，组合不同 XML 表示及替换后字节边界、三次同步的不同返回顺序和离线读取，验证相同内容渲染一致、画面与缓存不倒退。不重复已有单例。`node --test test/invariants.test.mjs` 通过并由 verify 自动运行。
- [x] T9 径向无限组件画布（dev-5，487de91，复审 PASS，已合入 1155afe，main verify 通过，9 项测试；尚未接入 Web 页面）。依赖 T4 合入后接入界面；本阶段先交付独立布局引擎和可验证的交互契约。`web/radial-layout.js`、`test/radial-layout.test.mjs`、`docs/radial-canvas.md`。确定中心焦点、向外扩散的环带/螺旋布局、稳定重复环带、缩放和视口坐标转换、点击命中范围；相同作品在更外层按固定顺序重复出现，布局不依赖随机数和屏幕尺寸。验收 `node --test test/radial-layout.test.mjs`：同一输入坐标稳定、中心项稳定、缩放可逆、重复环带可继续生成、点击命中正确、空库和单项库有明确结果。
- [~] T7 串联与交付。依赖 T3、T5c。`README.md`、`docs/`、`test/integration.test.mjs`、`scripts/browser-smoke.mjs`、`package*.json`、部署示例。提供本地启动、云端持久卷与 HTTPS、外部调用、手机安装及真机验收清单。`node --test test/integration.test.mjs` 真实启动本地临时服务，在模拟宿主中执行实际 Scriptable 脚本，验证正常重绘与点按后重绘都能取到切换后的 PNG、离线可读上次结果，再清理。`node scripts/browser-smoke.mjs` 浏览器实测桌面/窄屏，无横向溢出，上传、生成（本地替身）和试画前后对比库与槽位保证草稿不写入，再保存切换并比对预览与快照，提供复跑说明与证据。报告未实测范围。
