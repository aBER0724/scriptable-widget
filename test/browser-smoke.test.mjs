import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const readRepoFile = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8")

test("browser smoke command and script exist for the T7 walkthrough", () => {
  const pkg = JSON.parse(readRepoFile("../package.json"))
  assert.equal(pkg.scripts["browser-smoke"], "node scripts/browser-smoke.mjs")
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.ok(script.length > 0)
})

test("browser smoke boots the real server with isolated random port, data dir and tokens", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.match(script, /startServer\(/)
  assert.match(script, /port:\s*0/)
  assert.match(script, /randomBytes\(/)
  assert.match(script, /ADMIN_TOKEN|admin:/)
  assert.match(script, /DEVICE_TOKEN|device:/)
  assert.match(script, /\.tmp[,"']/)
  assert.match(script, /mkdtemp|browser-smoke-/)
})

test("browser smoke generates drafts through a loopback-only local model stub", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.match(script, /OPENAI_BASE_URL/)
  assert.match(script, /chat\/completions/)
  assert.match(script, /127\.0\.0\.1/)
  assert.match(script, /choices/)
  assert.doesNotMatch(script, /https:\/\/(?!127\.0\.0\.1)[a-z]/i)
})

test("browser smoke walks the real UI through upload, generate, slots and refresh", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  const markers = [
    "token-input",
    "connect-button",
    "library-empty",
    "还没有作品",
    "upload-input",
    "dusk.json",
    "night-run.json",
    "save-version-button",
    "agent-prompt",
    "generate-button",
    "slot-input",
    "create-slot-button",
    "apply-slot-button",
    "snapshot?family",
    "refresh-button",
    "preview-image",
    "library-view-toggle",
    "scrollWidth",
    "screenshot"
  ]
  for (const marker of markers) {
    assert.ok(script.includes(marker), `browser smoke script must reference ${marker}`)
  }
})

test("browser smoke checks desktop and 320px layouts and cleans everything up", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.match(script, /1280/)
  assert.match(script, /320/)
  assert.match(script, /remote-debugging-port/)
  assert.match(script, /webSocketDebuggerUrl|WebSocket/)
  assert.match(script, /closeServer|server\.close/)
  assert.match(script, /kill\(|rmSync/)
  assert.match(script, /finally/)
})
