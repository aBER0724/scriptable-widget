# Scriptable Widgets Collection

Personal [Scriptable](https://apps.apple.com/cn/app/scriptable/id1405459188) widgets configs collection.

|                   Widget                   |                              Usage                               |                         Preview                          |
| :----------------------------------------: | :--------------------------------------------------------------: | :------------------------------------------------------: |
| [Year Progress](./year-progress/README.md) |                 Current passed days of the year.                 | ![year-progress-preview](./screenshot/year-progress.jpg) |
|   [Agent Widget](./docs/agent-widget.md)   | Web studio + API + Scriptable client for swappable widget slots. |                            —                             |

## Agent Widget quick start

Requires Node.js 22+. Install dependencies, generate three distinct tokens, then start the local studio:

```sh
npm ci
export ADMIN_TOKEN="$(openssl rand -hex 32)"
export AGENT_TOKEN="$(openssl rand -hex 32)"
export DEVICE_TOKEN="$(openssl rand -hex 32)"
npm start
```

Open `http://127.0.0.1:3000` on the same computer, enter the admin token, and click 「连接」. The full Chinese guide (roles, API examples for external agents, Scriptable install, HTTPS deployment, troubleshooting) is in [docs/agent-widget.md](./docs/agent-widget.md).
