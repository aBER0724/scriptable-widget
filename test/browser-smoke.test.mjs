import test from "node:test"
import assert, { AssertionError } from "node:assert/strict"
import { readFileSync } from "node:fs"
import http from "node:http"
import { fetchServerState } from "../scripts/browser-smoke.mjs"

const readRepoFile = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8")

function startStateStub() {
  const duskWidget = JSON.parse(
    readFileSync(new URL("../examples/dusk.json", import.meta.url), "utf8")
  )
  const nightRunWidget = JSON.parse(
    readFileSync(new URL("../examples/night-run.json", import.meta.url), "utf8")
  )
  const stub = {
    state: {
      library: {
        widgets: [
          { widget: duskWidget, version: 1 },
          { widget: nightRunWidget, version: 1 }
        ]
      },
      slots: {
        slots: [
          {
            id: "home-1",
            widgetId: "night-run",
            version: 1,
            family: "medium",
            params: nightRunWidget.defaults,
            revision: 3
          }
        ]
      }
    }
  }
  const server = http.createServer((request, response) => {
    const authorized = request.headers.authorization === "Bearer stub-admin-token"
    const body = !authorized
      ? null
      : request.url === "/api/v1/widgets"
        ? stub.state.library
        : request.url === "/api/v1/slots"
          ? stub.state.slots
          : null
    if (!body) {
      response.writeHead(401, { "Content-Type": "application/json" })
      response.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "no" } }))
      return
    }
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
    response.end(JSON.stringify(body))
  })
  const ready = new Promise((resolve) => {
    server.once("listening", () => {
      stub.url = `http://127.0.0.1:${server.address().port}`
      resolve()
    })
  })
  server.listen(0, "127.0.0.1")
  return Object.assign(stub, {
    ready,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeIdleConnections?.()
      })
  })
}

const completeState = {
  library: {
    widgets: [
      {
        widget: JSON.parse(readFileSync(new URL("../examples/dusk.json", import.meta.url), "utf8")),
        version: 1
      },
      {
        widget: JSON.parse(
          readFileSync(new URL("../examples/night-run.json", import.meta.url), "utf8")
        ),
        version: 1
      }
    ]
  },
  slots: {
    slots: [
      {
        id: "home-1",
        widgetId: "night-run",
        version: 1,
        family: "medium",
        params: JSON.parse(
          readFileSync(new URL("../examples/night-run.json", import.meta.url), "utf8")
        ).defaults,
        revision: 3
      }
    ]
  }
}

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

test("smoke state reader returns the complete raw server state unchanged", async () => {
  const stub = startStateStub()
  try {
    await stub.ready
    const state = await fetchServerState(stub.url, "stub-admin-token")
    assert.deepEqual(state, completeState)
  } finally {
    await stub.close()
  }
})

test("any single changed field surfaces and fails the smoke state comparison", async () => {
  const stub = startStateStub()
  try {
    await stub.ready
    const mutations = [
      [
        "widget views",
        (state) => {
          state.library.widgets[0].widget.views.medium = '<svg viewBox="0 0 344 160"/>'
        }
      ],
      [
        "widget defaults",
        (state) => {
          state.library.widgets[0].widget.defaults.time = "19:00"
        }
      ],
      [
        "binding params",
        (state) => {
          state.slots.slots[0].params.time = "19:00"
        }
      ],
      [
        "binding revision",
        (state) => {
          state.slots.slots[0].revision = 4
        }
      ]
    ]
    for (const [field, mutate] of mutations) {
      const mutated = structuredClone(completeState)
      mutate(mutated)
      stub.state = mutated
      const actual = await fetchServerState(stub.url, "stub-admin-token")
      assert.throws(
        () => assert.deepEqual(actual, completeState),
        AssertionError,
        `a changed ${field} must fail the full state comparison`
      )
    }
  } finally {
    await stub.close()
  }
})
