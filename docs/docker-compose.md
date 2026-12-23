# Agent Widget Docker Compose 部署指南

Docker Compose deployment guide (Chinese)。安装与本地运行见 [agent-widget.md](./agent-widget.md)。

## 准备

准备好 Docker 和 Docker Compose v2，在仓库根目录使用 `compose.yaml` 构建并启动工作台。网页和 API 由同一个服务提供。

## 令牌

在仓库根目录的 `.env.local` 中设置 `ADMIN_TOKEN`、`AGENT_TOKEN` 和 `DEVICE_TOKEN`。三枚令牌必须各不相同，不能为空或含空白字符。已有令牌可直接沿用，不要把文件提交到仓库。只有使用「生成草稿」时才需要配置 `OPENAI_BASE_URL`、`OPENAI_MODEL` 和 `OPENAI_API_KEY`。

生成一份新的 `.env.local`（文件已被 `.gitignore` 忽略）。宿主机有 Node.js 时：

```sh
node -e "
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
fs.writeFileSync(
  '.env.local',
  ['ADMIN_TOKEN=' + randomBytes(32).toString('hex'), 'AGENT_TOKEN=' + randomBytes(32).toString('hex'), 'DEVICE_TOKEN=' + randomBytes(32).toString('hex')].join('\n') + '\n',
  { encoding: 'utf8', flag: 'wx', mode: 0o600 }
)
"
```

宿主机没装 Node.js 时，用镜像同款 Node 生成（只需 Docker，会拉取 node:22 基础镜像）。`--user` 让文件以当前宿主用户身份落盘（属主和读写权都是宿主用户，权限 0600，不会产生 root 所有文件）：

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/w" -w /w node:22-bookworm-slim node -e "
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
fs.writeFileSync(
  '.env.local',
  ['ADMIN_TOKEN=' + randomBytes(32).toString('hex'), 'AGENT_TOKEN=' + randomBytes(32).toString('hex'), 'DEVICE_TOKEN=' + randomBytes(32).toString('hex')].join('\n') + '\n',
  { encoding: 'utf8', flag: 'wx', mode: 0o600 }
)
"
```

两条命令都只在文件不存在时创建（`flag: 'wx'`）；`.env.local` 已存在时会报 `EEXIST` 错并退出，原文件保持不变，令牌不会被覆盖。需要「生成草稿」时，把下面三行追加进 `.env.local` 后重启服务：

```sh
OPENAI_BASE_URL=https://你的模型地址/v1
OPENAI_MODEL=模型名
OPENAI_API_KEY=你的密钥
```

## 启动

所有命令都用 `-p` 显式指定项目名（示例用 `agent-widget`），这样卷名和容器都能被准确追踪。首次启动：

```sh
docker compose -p agent-widget up -d --build
```

启动后，在运行 Docker 的电脑上打开 `http://127.0.0.1:3000`，输入管理令牌，点「连接」。默认只有本机能访问这个地址。更新代码后，按下面「升级」一节的三步独立执行（`git pull`、构建、切换容器），不要把更新和重建合成一条命令。

默认把宿主机的 `127.0.0.1:3000` 映射到容器的 3000 端口。要改端口或绑定地址，在启动时覆盖变量（不要把服务直接暴露到公网，用下面的 HTTPS 入口）：

```sh
AGENT_WIDGET_PORT=8080 docker compose -p agent-widget up -d --build
```

容器内的服务监听 `0.0.0.0:3000`，容器内和同一 Docker 网络里的其他容器都可以直接访问 `agent-widget:3000`。

## 数据与持久卷

作品、历史版本和槽位保存在持久卷中。重建容器时沿用原卷，数据就会保留。同一个卷只允许一个服务进程写入，不要同时启动多个副本。

卷随 Compose 项目隔离：数据卷固定叫 `agent-widget-data`，实际卷名是 `<项目名>_agent-widget-data`，不同项目互不共享。所有操作都带 `-p 项目名`，服务实际挂载的卷随时可以核对：

```sh
docker inspect "$(docker compose -p agent-widget ps -q agent-widget)" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}'
```

## 停止

停服时保留持久卷。使用 `docker compose -p agent-widget down` 时不要加 `-v`，否则会一并删除项目的数据卷。

## 备份与恢复

备份前先停服，将持久卷的全部内容复制到卷外，再启动服务。另行妥善保管 `.env.local`。恢复时先把备份还原到空卷，再用该卷启动服务，核对作品版本和槽位设置。

## 备份原项目

整段在受控子 shell 里运行：`set -eu` 保证任何一步失败都以非零码退出；备份开始前记录原项目是否在运行，重启 trap 在 `stop` 之前安装，备份成功或失败后都按记录恢复原运行状态（原来已停止的项目不会被启动），`stop` 失败时原错误码原样返回且不会被吞掉；打包写入独立的 `.new` 临时文件，在备份容器内扫描确认其中没有 `.env.local` 等凭证文件并校验可读后，才覆盖正式备份，失败不会破坏上一份备份：

```sh
(
  set -eu
  VOLUME="$(docker inspect "$(docker compose -p agent-widget ps -aq agent-widget)" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}')"
  test -n "$VOLUME" || { echo "未找到数据卷" >&2; exit 1; }
  echo "数据卷：$VOLUME"
  ORIG_RUNNING="$(docker inspect -f '{{.State.Running}}' "$(docker compose -p agent-widget ps -aq agent-widget)" 2>/dev/null || echo false)"
  echo "原项目状态：running=$ORIG_RUNNING"
  restore_orig() {
    if [ "$ORIG_RUNNING" = "true" ]; then
      docker compose -p agent-widget start > /dev/null
    fi
  }
  mkdir -p "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}"
  STAGING="${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data.tar.gz.new"
  trap 'rc=$?; restore_orig || { echo "恢复原项目运行状态失败，请手动检查" >&2; [ "$rc" -eq 0 ] && rc=1; }; exit "$rc"' EXIT
  docker compose -p agent-widget stop
  docker run --rm -v "$VOLUME":/data:ro -v "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}":/backup alpine sh -c '
    tar czf /backup/agent-widget-data.tar.gz.new -C /data .
    if tar tzf /backup/agent-widget-data.tar.gz.new | grep -q -E "(^|/)\.env\.local$"; then
      echo "备份包含凭证文件，拒绝发布" >&2
      exit 1
    fi
    tar tzf /backup/agent-widget-data.tar.gz.new > /dev/null
  '
  mv -f "$STAGING" "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data.tar.gz"
)
```

## 恢复到独立新项目

恢复到一个独立的新项目（示例用 `agent-widget-restored`）。所有命令都在仓库根目录执行，与原项目共用同一份 `compose.yaml`，只靠 `-p` 和端口变量区分，不复制目录、不移动或改写任何凭证文件。端口通过块内的 `export AGENT_WIDGET_PORT=3001` 固定为 `3001`，与原项目的 3000 不冲突，两个项目可以同时运行；后续对该项目的每一段命令都请整块复制，保留同一行 export（手工单条命令若不带这个变量，端口会按 `compose.yaml` 默认回退到 3000）。

恢复块在受控子 shell 里一次完成，`set -eu` 失败即停：开始前先记录原项目的运行状态与容器镜像；确认备份存在、可读、不含 `.env.local` 等凭证文件、目标项目没有任何容器与数据卷（逻辑卷无论空或非空都视作遗留，一律拒绝，遗留卷的数据指纹全程不变，绝不 create/extract/remove 它）之后，才停止原项目；`trap` 在 `stop` 之前安装。任何一步失败（包括创建目标项目、解包写入或启动目标失败）都会：用 `down -v` 清理本次创建的恢复目标（撤销部分解包的数据卷和容器，重试不会被遗留卷阻挡），并按记录恢复原项目运行状态（原来已停止就保持停止），绝不自动启动不完整的目标，并保留非零退出码；恢复成功后再按提示启动原项目：

```sh
(
  set -eu
  export AGENT_WIDGET_PORT=3001
  ORIG_RUNNING="$(docker inspect -f '{{.State.Running}}' "$(docker compose -p agent-widget ps -aq agent-widget)" 2>/dev/null || echo false)"
  ORIG_IMAGE="$(docker inspect -f '{{.Image}}' "$(docker compose -p agent-widget ps -aq agent-widget)" 2>/dev/null || echo unknown)"
  echo "原项目状态：running=$ORIG_RUNNING image=$ORIG_IMAGE"
  TARGET_CREATED=false
  cleanup_target() {
    if [ "$TARGET_CREATED" = "true" ]; then
      docker compose -p agent-widget-restored down -v > /dev/null
    fi
  }
  restore_orig() {
    if [ "$ORIG_RUNNING" = "true" ]; then
      docker compose -p agent-widget start > /dev/null
    fi
  }
  trap 'rc=$?; if [ "$rc" -ne 0 ]; then cleanup_target || echo "清理恢复目标失败，请手动检查" >&2; restore_orig || echo "恢复原项目运行状态失败，请手动检查" >&2; fi; exit "$rc"' EXIT
  BACKUP_FILE="${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data.tar.gz"
  test -f "$BACKUP_FILE" || { echo "备份不存在" >&2; exit 1; }
  tar tzf "$BACKUP_FILE" > /dev/null
  if tar tzf "$BACKUP_FILE" | grep -q -E '(^|/)\.env\.local$'; then
    echo "备份包含凭证文件，拒绝恢复" >&2
    exit 1
  fi
  test -z "$(docker compose -p agent-widget-restored ps -aq)" || { echo "目标项目已有容器，拒绝恢复" >&2; exit 1; }
  test -z "$(docker volume ls --format '{{.Name}}' | grep -x 'agent-widget-restored_agent-widget-data')" || { echo "目标项目已有遗留数据卷（空或非空都视为遗留），请先手工清理后再恢复" >&2; exit 1; }
  docker compose -p agent-widget stop
  TARGET_CREATED=true
  docker compose -p agent-widget-restored create
  VOLUME="$(docker inspect "$(docker compose -p agent-widget-restored ps -aq agent-widget)" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}')"
  test -n "$VOLUME" || { echo "未找到数据卷" >&2; exit 1; }
  echo "恢复目标卷：$VOLUME"
  docker run --rm -v "$VOLUME":/data -v "$BACKUP_FILE":/backup/agent-widget-data.tar.gz:ro alpine sh -c '
    set -eu
    test -f /backup/agent-widget-data.tar.gz
    tar tzf /backup/agent-widget-data.tar.gz > /dev/null
    [ -z "$(ls -A /data)" ] || { echo "目标卷非空，拒绝恢复" >&2; exit 1; }
    tar xzf /backup/agent-widget-data.tar.gz -C /data
    chown -R 1000:1000 /data
  '
  docker compose -p agent-widget-restored up -d
  docker inspect "$(docker compose -p agent-widget-restored ps -q agent-widget)" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}'
)
```

实际挂载卷应为 `agent-widget-restored_agent-widget-data`（项目名加固定逻辑卷名）。恢复成功后原项目保持停止状态；确认恢复项目正常后，再用 `docker compose -p agent-widget start` 启动原项目，两个项目使用各自独立的卷，互不影响。重试失败过的恢复时，上一次失败已由 trap 清理本次创建的目标，直接重新整块执行即可。若 trap 报告清理或恢复原项目失败，按提示手动检查。

## 升级

升级与原项目一样在仓库根目录执行，分三步独立进行，任何一步失败都不要继续：

```sh
git pull
```

`git pull` 失败或发生冲突时，正在运行的旧容器保持不变；先解决冲突再重试，不要跳过这一步直接构建。

构建单独执行；构建失败时正在运行的旧容器保持不变（端口、数据卷、快照均不受影响）：

```sh
(
  set -eu
  docker compose -p agent-widget build
)
```

构建成功后才切换容器：

```sh
(
  set -eu
  docker compose -p agent-widget up -d
)
```

恢复项目的升级方式相同，把每条命令换成 `-p agent-widget-restored` 并在块首导出同一端口（端口对所有后续命令一致生效）：

```sh
(
  set -eu
  export AGENT_WIDGET_PORT=3001
  docker compose -p agent-widget-restored build
)
```

```sh
(
  set -eu
  export AGENT_WIDGET_PORT=3001
  docker compose -p agent-widget-restored up -d
)
```

再次备份恢复项目（备份文件名区分项目，同样记录运行状态，trap 在 stop 之前安装并按原状态恢复；先写 `.new` 在容器内扫描凭证并校验后才发布）：

```sh
(
  set -eu
  export AGENT_WIDGET_PORT=3001
  ORIG_RUNNING="$(docker inspect -f '{{.State.Running}}' "$(docker compose -p agent-widget-restored ps -aq agent-widget)" 2>/dev/null || echo false)"
  echo "恢复项目状态：running=$ORIG_RUNNING"
  restore_original() {
    if [ "$ORIG_RUNNING" = "true" ]; then
      docker compose -p agent-widget-restored start > /dev/null
    fi
  }
  VOLUME="$(docker inspect "$(docker compose -p agent-widget-restored ps -aq agent-widget)" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}')"
  test -n "$VOLUME" || { echo "未找到数据卷" >&2; exit 1; }
  mkdir -p "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}"
  STAGING="${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data-restored.tar.gz.new"
  trap 'rc=$?; restore_original || { echo "恢复恢复项目运行状态失败，请手动检查" >&2; [ "$rc" -eq 0 ] && rc=1; }; exit "$rc"' EXIT
  docker compose -p agent-widget-restored stop
  docker run --rm -v "$VOLUME":/data:ro -v "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}":/backup alpine sh -c '
    tar czf /backup/agent-widget-data-restored.tar.gz.new -C /data .
    if tar tzf /backup/agent-widget-data-restored.tar.gz.new | grep -q -E "(^|/)\.env\.local$"; then
      echo "备份包含凭证文件，拒绝发布" >&2
      exit 1
    fi
    tar tzf /backup/agent-widget-data-restored.tar.gz.new > /dev/null
  '
  mv -f "$STAGING" "${AGENT_WIDGET_BACKUP_DIR:-/tmp/agent-widget-backups}/agent-widget-data-restored.tar.gz"
)
```

备份目录默认为 `/tmp/agent-widget-backups`（在仓库和用户目录之外，`/tmp` 重启后会被系统清理，长期归档请自行复制到其他存储）；可用 `AGENT_WIDGET_BACKUP_DIR` 覆盖。

## HTTPS 入口

Scriptable 只接受 HTTPS，iPhone 或 iPad 上的 `localhost` 指向设备自身。在 Docker 宿主机上配置反向代理，使用设备信任的证书，将网页和 `/api/v1/` 一起转发到 `127.0.0.1:3000`，保留 `Authorization` 请求头。脚本里填写 HTTPS 服务根地址，不含 `/api/v1`。

Caddy 示例（自动签发证书，`widgets.example.com` 换成你的域名）：

```caddyfile
widgets.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

## 中文字体

服务在容器内把 SVG 渲染为 PNG，中文显示取决于容器里的字体。镜像已安装 Noto Sans CJK，并通过 fontconfig 把作品常用的 `sans-serif`/`Arial` 字体族映射到它。若中文缺字或排版有变化，先检查镜像中的中文字体和作品的 `font-family`，再点「试画」核对。

在容器里直接核对渲染：从仓库根目录把真实作品包经标准输入交给容器，用真实协议渲染两次（默认标题与另一个中文标题），PNG 相同即为缺字，命令以非零码失败：

```sh
docker compose -p agent-widget exec -T agent-widget node -e "
const { readFileSync } = require('node:fs')
const { renderWidget } = require('/app/protocol/index.mjs')
const widget = JSON.parse(readFileSync(0, 'utf8'))
const baseline = renderWidget(widget, 'medium')
const probe = renderWidget(widget, 'medium', { title: '字体自检' })
if (baseline === probe) {
  console.error('中文缺字：请检查镜像中的中文字体与作品的 font-family')
  process.exit(1)
}
console.log('中文字体正常，PNG', Buffer.from(probe, 'base64').length, '字节')
" < examples/dusk.json
```

也可以不上传文件，直接在工作台点「试画」看中文是否出现。

## 未实测项

反向代理 HTTPS 入口与真实域名部署未实测（本指南只验证了本地 `127.0.0.1` 的构建、启动、上传、试画、槽位绑定、快照、重建保留数据与清理）；`OPENAI_*` 模型配置在容器内的行为未实测。
