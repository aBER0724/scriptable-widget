# Scriptable Widgets Collection

Personal [Scriptable](https://apps.apple.com/cn/app/scriptable/id1405459188) widgets configs collection.

|                      Widget                      |                              Usage                               |                         Preview                          |
| :----------------------------------------------: | :--------------------------------------------------------------: | :------------------------------------------------------: |
|    [Year Progress](./year-progress/README.md)    |                 Current passed days of the year.                 | ![year-progress-preview](./screenshot/year-progress.jpg) |
|      [Agent Widget](./docs/agent-widget.md)      | Web studio + API + Scriptable client for swappable widget slots. |                            —                             |
| [Agent Widget Compose](./docs/docker-compose.md) |            Docker Compose deployment guide (Chinese).            |                            —                             |

## Agent Widget quick start

Requires Node.js 22+. Install dependencies, generate three distinct tokens into a git-ignored `.env.local` (tokens only live in the shell sessions that load it), then start the local studio:

```sh
npm ci
node -e "
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
fs.writeFileSync(
  '.env.local',
  ['ADMIN_TOKEN=' + randomBytes(32).toString('hex'), 'AGENT_TOKEN=' + randomBytes(32).toString('hex'), 'DEVICE_TOKEN=' + randomBytes(32).toString('hex')].join('\n') + '\n',
  { encoding: 'utf8', flag: 'wx', mode: 0o600 }
)
"
set -a
. ./.env.local
set +a
npm start
```

Open `http://127.0.0.1:3000` on the same computer, enter the admin token, and click 「连接」. To start or restart the server in another terminal, run `set -a; . ./.env.local; set +a` there first, then `npm start`. The full Chinese guide (roles, API examples for external agents, Scriptable install, HTTPS deployment, troubleshooting) is in [docs/agent-widget.md](./docs/agent-widget.md).

Prefer containers? The Docker Compose deployment guide is in [docs/docker-compose.md](./docs/docker-compose.md) (`docker compose up -d --build` with a persistent volume, Chinese fonts, and an HTTPS entry point).
