# Agent Widget 安装与部署指南

## 概览

Agent Widget 是一个单用户小组件工作台。你或外部 Agent 可以用静态 SVG 创作作品。桌面上的每个 Scriptable 小组件按槽位名取图，换作品或改参数只需在网页操作，不用重装脚本。

## 快速开始

准备 Node.js 22 或更高版本，在仓库根目录安装依赖，设置三种令牌后启动服务。用同一台电脑打开 `http://127.0.0.1:3000`，输入管理令牌，点「连接」。首次使用空数据目录时，作品库为空。

```sh
npm ci

# 生成三枚随机令牌，写入仓库根目录的 .env.local（已被 .gitignore 忽略，不会提交）
node -e "
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
fs.writeFileSync(
  '.env.local',
  ['ADMIN_TOKEN=' + randomBytes(32).toString('hex'), 'AGENT_TOKEN=' + randomBytes(32).toString('hex'), 'DEVICE_TOKEN=' + randomBytes(32).toString('hex')].join('\n') + '\n',
  { flag: 'wx', mode: 0o600 }
)
"

# 读取令牌后启动服务
set -a
. ./.env.local
set +a
npm start
```

令牌只在当前 shell 会话中有效：直接 `export` 过的令牌在关闭终端后就没了。要在另一个终端启动或重启服务，先在新终端里执行同样的 `set -a; . ./.env.local; set +a` 再 `npm start`，不要重复生成令牌（否则旧令牌会失效，已配置的脚本和网页会话都要重新填写）。以上命令在 macOS 和 Linux 的 bash/zsh 可直接照做；Windows 请在 Git Bash 或 WSL 里执行。生成命令本身不产生任何输出，令牌值只落在 `.env.local` 里；不要把生成好的令牌值手动粘贴进终端命令，避免留在 shell history。`.env.local` 已被 `.gitignore` 忽略（`.env.*`），不会进入提交。写入用 `flag: 'wx'`：首次创建成功；`.env.local` 已存在时会拒绝并保留原文件，避免覆盖已有令牌让旧会话失效。要重新生成，先手动删除 `.env.local` 再执行同一命令。

`npm start` 即 `node server/index.mjs`，默认监听 `127.0.0.1:3000`（回环地址，仅本机可访问）。可用 `PORT` 和 `HOST` 环境变量覆盖，数据目录由 `DATA_DIR` 指定（默认 `data`，相对当前工作目录）。服务启动成功会打印 `server: listening on http://127.0.0.1:3000`。

## 令牌与角色

`ADMIN_TOKEN`、`AGENT_TOKEN` 和 `DEVICE_TOKEN` 必须各不相同，不能为空或含空白字符。管理令牌可调用全部接口，网页只在内存中保留它。外部 Agent 只能试画和上传，设备只能读取快照。调用 API 时用 `Authorization` 请求头传递 Bearer 令牌。

实际接口权限（其余返回 401 未认证 / 403 越权）：

| 方法与路径                                | 管理令牌 | Agent 令牌 | 设备令牌 |
| ----------------------------------------- | -------- | ---------- | -------- |
| `POST /api/v1/preview`                    | ✅       | ✅         | —        |
| `POST /api/v1/widgets`                    | ✅       | ✅         | —        |
| `GET /api/v1/widgets`                     | ✅       | —          | —        |
| `GET /api/v1/slots`                       | ✅       | —          | —        |
| `PUT /api/v1/slots/:id`                   | ✅       | —          | —        |
| `GET /api/v1/slots/:id/snapshot?family=…` | ✅       | —          | ✅       |
| `POST /api/v1/generate`                   | ✅       | —          | —        |

## 导入示例作品

依次导入 `examples/dusk.json`（暮色）和 `examples/night-run.json`（夜跑记录），每次导入后都点「存为新版本」。两件作品都有小、中、大、竖屏特大号和横向特大号五种尺寸。试着把暮色的 `time` 改为另一个日落时间，再点「试画」；「特大号」用于手机竖屏构图，标有「横向」的「特大号」用于 iPad 横向构图。

只有特大号视图的作品也能单独入库和使用：编辑器只会显示可用的尺寸，旧作品不会出现假的特大号按钮。

各尺寸对应的设计画布与导出 PNG：

| 视图 | 设计尺寸 | SVG `viewBox` | 导出 PNG |
| --- | --- | --- | --- |
| `small` | 160×160 | `0 0 160 160` | 320×320 |
| `medium` | 344×160 | `0 0 344 160` | 688×320 |
| `large` | 344×360 | `0 0 344 360` | 688×720 |
| `extraLargePortrait` | 360×712 | `0 0 360 712` | 720×1424 |
| `extraLarge` | 712×360 | `0 0 712 360` | 1424×720 |

`extraLargePortrait` 是 iPhone 竖屏特大号小组件，使用 360×712 设计画布并导出 720×1424 像素的 PNG。它是 Scriptable 官方视图名，要求 iOS/iPadOS 27 或更新版本的 Scriptable；缺少 `presentExtraLargePortrait` 的旧版会显示「当前 Scriptable 版本不支持特大号竖屏，请升级到 iOS/iPadOS 27+ 的最新版本。」，不会静默回退到其他尺寸。

`extraLarge` 是 iPad 横向特大号小组件，使用 712×360 设计画布并导出 1424×720 像素的 PNG。两种特大号是彼此独立的视图与槽位尺寸，也是项目约定，不是设备的实际尺寸；完整 SVG 安全规则见 `protocol/GUIDE.md`。旧三尺寸作品和只有横版 `extraLarge` 的作品无需补齐竖版视图，原有槽位可继续使用。

浏览器走查用 `npm run browser-smoke` 复跑：脚本会用本地临时数据和隔离令牌启动真实服务与 Chromium，覆盖原九阶段、横纵两种特大号设计画布与调参重画、应用后设备快照 PNG 逐字节一致、仅竖版/仅横版/旧三尺寸可选性、桌面和 320px 控件与安全线/出血线、无横向溢出，以及用真实仅竖版 PNG 检查 Bento 中心完整、比例和相邻实图边缘 4–8 CSS px；截图与 `measurements.json` 保存在 `.tmp/browser-smoke-screens/`。

暮色默认参数为 `title: "暮色"`、`subtitle: "今日日落"`、`time: "18:42"`；夜跑记录默认参数为 `title: "夜跑记录"`、`metric: "本周跑量"`、`value: "12.8 km"`。

## 上传与版本

网页的「上传作品包」只打开草稿。「编辑源码」里的「保存」也只更新草稿，点「存为新版本」才入库。外部 Agent 则把作品包本身作为 JSON 请求体发到 `POST /api/v1/widgets`，成功即入库。同一 `id` 每次入库都会新增一个 `version`，已有槽位不会自动切换。

```sh
curl -H "Authorization: Bearer $AGENT_TOKEN" \
     -H "Content-Type: application/json" \
     --data-binary @examples/dusk.json \
     http://127.0.0.1:3000/api/v1/widgets
# => {"widget":{...},"version":1}
```

## 试画

外部 Agent 可先向 `POST /api/v1/preview` 提交 `widget`、`family` 和可选的 `params`。返回的 `image` 是不带前缀的 PNG Base64 字符串。试画不写入作品库或槽位。网页可打开「显示辅助线」检查排版，重要文字建议放在安全线内，画布外的内容会被裁切。

```sh
node -e "
const { readFileSync } = require('node:fs')
const widget = JSON.parse(readFileSync('examples/dusk.json', 'utf8'))
process.stdout.write(JSON.stringify({ widget, family: 'medium', params: { time: '19:12' } }))
" | curl -H "Authorization: Bearer $AGENT_TOKEN" \
     -H "Content-Type: application/json" \
     --data-binary @- \
     http://127.0.0.1:3000/api/v1/preview
# => {"image":"iVBORw0KGgo…"}
```

请求体里的 `params` 只覆盖已声明的 `time`，其余参数取默认值。上例返回的 `image` 为 53476 字符 Base64，解码后是 688×320 像素的暮色 PNG（约 40 KB）。

## 应用到槽位

选好已入库的作品、尺寸和参数，输入 `home-1`，点「新建槽位」即可绑定。要改已有槽位，先选槽位，再选作品版本、尺寸和参数，点「应用到槽位」。参数随槽位保存，不改作品默认值。每次写入只增加该槽位的修订号 `revision`，网页保存成功不代表桌面已刷新。

```sh
# 新建槽位：expectedRevision 为 0
curl -X PUT -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H "Content-Type: application/json" \
     --data '{"widgetId":"dusk","version":1,"family":"medium","params":{"time":"19:12"},"expectedRevision":0}' \
     http://127.0.0.1:3000/api/v1/slots/home-1
# => {"id":"home-1","widgetId":"dusk","version":1,"family":"medium","params":{…},"revision":1}
```

设备读取快照时必须带 `family` 查询参数，且要与槽位尺寸一致：

```sh
curl -H "Authorization: Bearer $DEVICE_TOKEN" \
     "http://127.0.0.1:3000/api/v1/slots/home-1/snapshot?family=medium"
# => {"protocol":1,"slotId":"home-1","revision":1,"family":"medium","image":"iVBORw0KGgo…"}
```

特大号槽位用 `family=extraLarge` 返回横版 1424×720 PNG；竖屏特大号槽位用 `family=extraLargePortrait` 返回 720×1424 PNG（见上面的尺寸表）。

## 回退版本

要换回旧版，先选目标槽位，再从作品库选历史版本，重新核对尺寸和参数后点「应用到槽位」。作品可以换回旧版本，槽位修订号仍会递增。切换版本会载入该版本的默认参数，不会恢复当时的槽位参数。

## 生成草稿

网页的「生成草稿」需要在服务端配置 `OPENAI_BASE_URL`、`OPENAI_MODEL` 和 `OPENAI_API_KEY`。服务会在基础地址后追加 `/chat/completions`，并把提示词发送给模型。`POST /api/v1/generate` 只返回草稿，不入库、不改槽位。配置不全时返回 503，仍可手动编辑或由外部 Agent 上传。

## 安装 Scriptable 脚本

在 Scriptable 新建脚本，粘贴 `scriptable/AgentWidget.js` 的完整内容并运行。填入设备可访问的 HTTPS 服务根地址（不含 `/api/v1`）和设备令牌，点「保存」写入钥匙串。首次运行若提示填写槽位名，在主屏幕添加与槽位同尺寸的 Scriptable 小组件，选中该脚本，在参数栏填入 `home-1`。手机竖屏特大号需要 iOS/iPadOS 27+ 的 Scriptable，并使用 `extraLargePortrait` 尺寸；旧版会停在明确的不支持提示，不请求快照。iPad 横向特大号使用 `extraLarge` 尺寸。

脚本把服务根地址存入钥匙串键 `agent-widget.server`，设备令牌存入 `agent-widget.token`。生产脚本只接受 `https://` 地址；填入普通 HTTP 会被拒绝。

## 刷新与真机验收

每次重绘时，脚本都会按槽位名和尺寸请求快照。可点按作品或「刷新」触发同步；旧版 Scriptable 会打开脚本更新缓存并预览。桌面何时重绘由系统决定。真机验收时，先确认暮色已显示，再把同一槽位切到夜跑记录，检查点按后的画面和另一槽位是否不变；同步成功后断网重绘，检查是否仍显示上次内容和离线提示。

脚本按服务根地址、设备令牌、槽位名和小组件尺寸分别缓存，缓存文件在 Scriptable 文档目录的 `AgentWidgetCache/` 与 `AgentWidgetPending/` 下。

## Mac 实测状态

本机 Mac 的 Scriptable 1.6.2（build 174）仅在应用内成功预览了测试脚本内嵌的暮色 PNG。尚未添加桌面小组件，也未在该应用中实测网络同步或点按刷新。此结果不代表 iPhone 或 iPad 真机验证通过。手机竖屏特大号（`extraLargePortrait`，仅 iOS/iPadOS 27+）在未有对应真机前不宣称已测；浏览器自动化与模拟宿主结果也不替代真机验证。

## 部署与 HTTPS

默认服务只在回环地址提供 HTTP。Mac 和 iPhone 的 `localhost` 各指设备自身，生产脚本只接受 HTTPS。可在同一台服务器上用反向代理提供设备信任的 HTTPS 入口，把网页和 `/api/v1/` 一起转发到 `127.0.0.1:3000`，保留 `Authorization` 请求头。将 `DATA_DIR` 指向可写的持久卷，只运行一个 Node.js 服务进程写入该目录。

Caddy 示例（自动签发证书，`widgets.example.com` 换成你的域名）：

```caddyfile
widgets.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

nginx 示例（证书路径换成你的实际路径）：

```nginx
server {
    listen 443 ssl;
    server_name widgets.example.com;

    ssl_certificate     /etc/letsencrypt/live/widgets.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/widgets.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Authorization $http_authorization;
        proxy_set_header Host $host;
    }
}
```

服务启动示例（生产环境令牌建议写入受保护的环境文件，不要提交进仓库）：

```sh
export DATA_DIR=/srv/agent-widget/data
export ADMIN_TOKEN="$(openssl rand -hex 32)"
export AGENT_TOKEN="$(openssl rand -hex 32)"
export DEVICE_TOKEN="$(openssl rand -hex 32)"
npm start
```

之后手机端填的服务根地址为 `https://widgets.example.com`（不含 `/api/v1`）。

## 故障排查

遇到 401，检查令牌是否正确；403 表示当前角色无权调用该接口。读取快照返回 404 时核对槽位名，返回 409 `FAMILY_MISMATCH` 时核对小组件尺寸。写入返回 409 `REVISION_CONFLICT` 时，刷新工作台并重新选择槽位，确认最新设置后再应用。

## 限制

作品只支持静态 SVG，参数只能替换已声明的文字，示例中的时间和跑量不会自动更新。设备收到的是 PNG，不执行作品代码。离线显示需要同一服务、设备令牌、槽位和尺寸下已有可用缓存。竖屏特大号 `extraLargePortrait` 需要 iOS/iPadOS 27+ 的 Scriptable；真实 iPhone/iPad 尚未实测。尚未实测外部模型或托管部署。
