import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { fork } from "node:child_process"
import { readFileSync } from "node:fs"

const ROOT_DIR = path.resolve(import.meta.dirname, "..", "..")
const SERVER_ENTRY = path.join(ROOT_DIR, "server", "index.mjs")

test("server entry SIGTERM handler performs graceful close on any platform", async () => {
  const source = readFileSync(SERVER_ENTRY, "utf8")
  assert.match(source, /process\.once\("SIGTERM", shutdown\)/)
  assert.match(source, /process\.once\("SIGINT", shutdown\)/)

  const dataDir = await fs.mkdtemp(path.join(ROOT_DIR, ".tmp", "shutdown-fixture-"))
  let child
  try {
    const fixtureSource = [
      "import { pathToFileURL } from 'node:url'",
      "import path from 'node:path'",
      `const entry = path.resolve(${JSON.stringify(SERVER_ENTRY)})`,
      "const isMain =",
      "  process.argv[1] !== undefined &&",
      "  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url",
      "if (!isMain) throw new Error('fixture must run as main')",
      "const server = await import(pathToFileURL(entry).href)",
      "const instance = await server.startServer({",
      "  env: {",
      "    ADMIN_TOKEN: process.env.ADMIN_TOKEN,",
      "    AGENT_TOKEN: process.env.AGENT_TOKEN,",
      "    DEVICE_TOKEN: process.env.DEVICE_TOKEN",
      "  },",
      "  port: process.env.PORT,",
      "  host: process.env.HOST,",
      "  dataDir: process.env.DATA_DIR",
      "})",
      "const report = (kind) => {",
      "  if (typeof process.send === 'function') process.send({ kind })",
      "}",
      "report('listening')",
      "process.once('SIGTERM', () => {",
      "  report('handler')",
      "  server.closeServer(instance).then(",
      "    () => report('closed'),",
      "    (error) => report('close-failed: ' + (error instanceof Error ? error.message : String(error)))",
      "  )",
      "})"
    ].join("\n")
    const fixturePath = path.join(dataDir, "shutdown-fixture.mjs")
    await fs.writeFile(fixturePath, fixtureSource)
    child = fork(fixturePath, [], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        ADMIN_TOKEN: "fixture-admin-token",
        AGENT_TOKEN: "fixture-agent-token",
        DEVICE_TOKEN: "fixture-device-token",
        PORT: "0",
        HOST: "127.0.0.1",
        DATA_DIR: dataDir
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"]
    })
    const stderrOutput = []
    child.stderr.on("data", (chunk) => stderrOutput.push(chunk.toString()))

    const waitFor = (kind) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(new Error(`fixture never reported ${kind}; stderr: ${stderrOutput.join("")}`)),
          10000
        )
        const onMessage = (message) => {
          if (message && typeof message === "object" && message.kind === kind) {
            clearTimeout(timer)
            child.off("message", onMessage)
            resolve(message)
          }
        }
        child.on("message", onMessage)
        child.once("exit", (code) => {
          clearTimeout(timer)
          reject(new Error(`fixture exited before reporting ${kind}: ${code}`))
        })
        child.once("error", (error) => {
          clearTimeout(timer)
          reject(error)
        })
      })

    const listening = await waitFor("listening")
    assert.ok(listening)

    child.kill("SIGTERM")
    await waitFor("handler")
    await waitFor("closed")

    const exit = await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve({ code: child.exitCode, signal: child.signalCode })
        return
      }
      child.once("exit", (code, signal) => resolve({ code, signal }))
    })

    assert.equal(exit.code, 0)
    assert.equal(exit.signal, null)
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})
