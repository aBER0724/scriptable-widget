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

test("browser smoke waits on real readiness instead of sleep polling", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.doesNotMatch(script, /\bsleep\(/)
  assert.doesNotMatch(script, /Atomics\.wait/)
  assert.match(script, /DevTools listening on/)
  assert.match(script, /addEventListener\("close"/)
  assert.match(script, /commandTimeoutMs/)
})

test("browser smoke boots the stub and chromium inside the guarded scope", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  const mainStart = script.indexOf("async function main()")
  const tryStart = script.indexOf("try {", mainStart)
  const stubStart = script.indexOf("= await startModelStub(", mainStart)
  const launchStart = script.indexOf("= launchChromium(", mainStart)
  assert.ok(tryStart > mainStart, "main must open its guarded scope")
  assert.ok(stubStart > tryStart, "model stub must start inside try/finally")
  assert.ok(launchStart > tryStart, "chromium launch must happen inside try/finally")
})

test("browser smoke compares the real server library and slots around draft actions", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.match(script, /\/api\/v1\/widgets/)
  assert.match(script, /\/api\/v1\/slots/)
  assert.match(script, /"#preview-button"/)
  const slotCreate = script.indexOf('"#create-slot-button"')
  const generate = script.indexOf('"#generate-button"')
  const previewButton = script.indexOf('"#preview-button"')
  assert.ok(
    slotCreate > -1 && generate > slotCreate,
    "slot binding must exist before the generate comparison"
  )
  assert.ok(
    previewButton > slotCreate,
    "the standalone preview run must happen against a bound slot"
  )
})

test("browser smoke waits on real DOM events instead of page-side polling", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.match(script, /new MutationObserver\(check\)/)
  assert.match(script, /addEventListener\("load", check, true\)/)
  assert.doesNotMatch(script, /setTimeout\(check/)
})

test("browser smoke handles spawn errors and unready chromium with bounded waits", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  assert.match(script, /child\.on\("error"/)
  assert.match(script, /was not ready within/)
  assert.match(script, /CHROME_PATH/)
})

test("browser smoke uploads against the bound slot and compares full raw server state", () => {
  const script = readRepoFile("../scripts/browser-smoke.mjs")
  const slotCreate = script.indexOf('"#create-slot-button"')
  const nightUpload = script.lastIndexOf('"night-run.json"')
  assert.ok(slotCreate > -1)
  assert.ok(nightUpload > slotCreate, "night-run upload must happen against the bound slot")
  assert.match(script, /library:\s*await widgetsRes\.json\(\)/)
  assert.match(script, /slots:\s*await slotsRes\.json\(\)/)
  assert.match(script, /revision: 2/)
  assert.match(script, /revision: 3/)
  const unsavedComparisons = [...script.matchAll(/deepStrictEqual\(\s*await fetchServerState\(/g)]
    .length
  assert.ok(
    unsavedComparisons >= 3,
    `each draft action must deep-compare the full raw server state (found ${unsavedComparisons})`
  )
})
