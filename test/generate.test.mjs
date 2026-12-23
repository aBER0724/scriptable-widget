import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import http from "node:http"
import { GenerateError, createGenerator } from "../server/generate.mjs"

const ENV = Object.freeze({
  OPENAI_BASE_URL: "https://model.example.test/v1/",
  OPENAI_MODEL: "widget-model",
  OPENAI_API_KEY: "sk-test-secret-key"
})
const DUSK = JSON.parse(readFileSync(new URL("../examples/dusk.json", import.meta.url), "utf8"))

function assertSystemPrompt(content) {
  assert.match(content, /v1/)
  assert.match(content, /only/i)
  assert.match(content, /JSON/)
  assert.match(content, /protocol/i)
  assert.match(content, /markdown/i)
  assert.match(content, /code fences/i)
  assert.match(content, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(content, /viewBox="0 0 160 160"/)
  assert.match(content, /viewBox="0 0 344 160"/)
  assert.match(content, /viewBox="0 0 344 360"/)
  assert.match(content, /extraLargePortrait/)
  assert.match(content, /viewBox="0 0 360 712"/)
  assert.match(content, /extraLarge/)
  assert.match(content, /viewBox="0 0 712 360"/)
  assert.match(content, /\{\{key\}\}/)
  assert.match(content, /<text>/)
  assert.match(content, /<tspan>/)
  assert.match(content, /defaults/)
  assert.match(content, /static/i)
  assert.match(content, /scripts/)
  assert.match(content, /event attributes/)
  assert.match(content, /external resources/)
  assert.match(content, /visual style.*free/i)
}

function writeCompletion(res, content) {
  res.writeHead(200, { "Content-Type": "application/json" })
  res.end(JSON.stringify({ choices: [{ message: { content } }] }))
}

async function startLocalModel(handler) {
  const requests = []
  const server = http.createServer(async (req, res) => {
    let raw = ""
    for await (const chunk of req) raw += chunk
    const request = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: raw ? JSON.parse(raw) : null
    }
    requests.push(request)
    try {
      await handler(request, res)
    } catch (error) {
      if (!res.headersSent) res.writeHead(500)
      res.end(String(error))
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  }
}

function localEnv(baseUrl) {
  return { OPENAI_BASE_URL: baseUrl, OPENAI_MODEL: "local-model", OPENAI_API_KEY: "local-test-key" }
}

function makeWidget(id = "draft-1") {
  return {
    protocol: 1,
    id,
    name: "日落卡片",
    views: {
      small:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#f6a24a"/></svg>',
      medium:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><rect width="344" height="160" fill="#f6a24a"/></svg>',
      large:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"><rect width="344" height="360" fill="#f6a24a"/></svg>'
    },
    defaults: { title: "18:30" }
  }
}

function makeValidator({
  valid = (widget) => widget?.protocol === 1 && widget?.id === "draft-1",
  message = "Invalid widget"
} = {}) {
  const calls = []
  const validateWidget = (widget) => {
    calls.push(widget)
    if (!valid(widget)) throw new Error(message)
    return widget
  }
  return { validateWidget, calls }
}

function completion(content, { status = 200 } = {}) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status,
    headers: { "Content-Type": "application/json" }
  })
}

function makeFetch(handler) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const call = {
      url,
      method: init.method,
      headers: init.headers,
      signal: init.signal,
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body
    }
    calls.push(call)
    return handler(call, calls.length)
  }
  return { fetchImpl, calls }
}

async function rejectsGenerate(promise, { status, code, message, forbidden = [] }) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GenerateError)
    assert.equal(error.name, "GenerateError")
    assert.equal(error.status, status)
    assert.equal(error.code, code)
    assert.equal(typeof error.message, "string")
    assert.ok(error.message.length > 0)
    if (message) assert.match(error.message, message)
    if (forbidden.length > 0) {
      const serialized = `${error.message} ${JSON.stringify(error)}`
      for (const value of forbidden) assert.equal(serialized.includes(value), false)
    }
    return true
  })
}

test("unconfigured model reports unavailable without calling transport or validator", async () => {
  const cases = [
    {},
    { ...ENV, OPENAI_BASE_URL: "" },
    { ...ENV, OPENAI_BASE_URL: "   " },
    { ...ENV, OPENAI_MODEL: undefined },
    { ...ENV, OPENAI_API_KEY: "" }
  ]
  for (const env of cases) {
    const { fetchImpl, calls } = makeFetch(() => completion(JSON.stringify(makeWidget())))
    const { validateWidget, calls: validatorCalls } = makeValidator()
    const generator = createGenerator({ env, fetchImpl, validateWidget })
    await rejectsGenerate(generator.generate("画一张日落卡片"), {
      status: 503,
      code: "MODEL_UNAVAILABLE",
      message: /not configured/i,
      forbidden: [ENV.OPENAI_API_KEY]
    })
    assert.equal(calls.length, 0)
    assert.equal(validatorCalls.length, 0)
  }
})

test("configured generator sends one bounded chat completion request and returns only the validated draft", async () => {
  const widget = makeWidget()
  const { fetchImpl, calls } = makeFetch(() => completion(JSON.stringify(widget)))
  const { validateWidget, calls: validatorCalls } = makeValidator()
  const generator = createGenerator({ env: ENV, fetchImpl, validateWidget, timeoutMs: 1000 })
  const result = await generator.generate("画一张日落卡片，暖橙色背景，时间用大字靠左排。")

  assert.equal(calls.length, 1)
  const call = calls[0]
  assert.equal(call.url, "https://model.example.test/v1/chat/completions")
  assert.equal(call.method, "POST")
  assert.equal(call.headers.Authorization, `Bearer ${ENV.OPENAI_API_KEY}`)
  assert.equal(call.headers["Content-Type"], "application/json")
  assert.equal(call.headers.Accept, "application/json")
  assert.equal(call.signal instanceof AbortSignal, true)
  assert.equal(call.body.model, ENV.OPENAI_MODEL)
  assert.equal(Array.isArray(call.body.messages), true)
  assert.equal(call.body.messages.length, 2)
  assert.equal(call.body.messages[0].role, "system")
  assert.equal(call.body.messages[1].role, "user")
  assert.equal(call.body.messages[1].content, "画一张日落卡片，暖橙色背景，时间用大字靠左排。")
  assertSystemPrompt(call.body.messages[0].content)
  assert.equal(Number.isInteger(call.body.max_tokens), true)
  assert.equal(call.body.max_tokens > 0, true)
  assert.equal(call.body.max_tokens <= 4096, true)
  assert.equal(JSON.stringify(call.body).includes(ENV.OPENAI_API_KEY), false)
  assert.deepEqual(Object.keys(result), ["widget"])
  assert.deepEqual(result.widget, widget)
  assert.equal(validatorCalls.length, 1)
  assert.deepEqual(validatorCalls[0], widget)
  assert.equal(JSON.stringify(result).includes(ENV.OPENAI_API_KEY), false)
})

test("transport option can be injected in place of fetchImpl", async () => {
  const widget = makeWidget()
  const { fetchImpl, calls } = makeFetch(() => completion(JSON.stringify(widget)))
  const { validateWidget } = makeValidator()
  const generator = createGenerator({ env: ENV, transport: fetchImpl, validateWidget })
  const result = await generator.generate("draw")
  assert.equal(calls.length, 1)
  assert.deepEqual(result, { widget })
})

test("prompt validation rejects empty, non-string and oversized prompts before transport", async () => {
  for (const prompt of [undefined, null, 42, "", "   ", "x".repeat(2001)]) {
    const { fetchImpl, calls } = makeFetch(() => completion(JSON.stringify(makeWidget())))
    const { validateWidget, calls: validatorCalls } = makeValidator()
    const generator = createGenerator({ env: ENV, fetchImpl, validateWidget })
    await rejectsGenerate(generator.generate(prompt), { status: 400, code: "INVALID_PROMPT" })
    assert.equal(calls.length, 0)
    assert.equal(validatorCalls.length, 0)
  }
  const widget = makeWidget()
  const { fetchImpl, calls } = makeFetch(() => completion(JSON.stringify(widget)))
  const { validateWidget } = makeValidator()
  const generator = createGenerator({ env: ENV, fetchImpl, validateWidget })
  const result = await generator.generate("x".repeat(2000))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.messages[1].content.length, 2000)
  assert.deepEqual(result, { widget })
})

test("invalid JSON envelopes, missing content and non-JSON model content are parse errors", async () => {
  const responses = [
    () => new Response("not-json", { status: 200 }),
    () => new Response(JSON.stringify({ choices: [] }), { status: 200 }),
    () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 123 } }] }), { status: 200 }),
    () => completion('```json\n{"protocol":1}\n```'),
    () => completion('Here is your widget: {"protocol":1}'),
    () => completion("")
  ]
  for (const respond of responses) {
    const { fetchImpl } = makeFetch(respond)
    const { validateWidget, calls: validatorCalls } = makeValidator()
    const generator = createGenerator({ env: ENV, fetchImpl, validateWidget })
    await rejectsGenerate(generator.generate("draw"), {
      status: 502,
      code: "MODEL_PARSE_ERROR",
      forbidden: [ENV.OPENAI_API_KEY]
    })
    assert.equal(validatorCalls.length, 0)
  }
})

test("HTTP errors and transport failures are distinguishable and never leak credentials or upstream bodies", async () => {
  const httpFetch = makeFetch(
    () =>
      new Response(`upstream body with ${ENV.OPENAI_API_KEY}`, {
        status: 429,
        headers: { "Content-Type": "text/plain" }
      })
  )
  const httpValidator = makeValidator()
  const httpGenerator = createGenerator({
    env: ENV,
    fetchImpl: httpFetch.fetchImpl,
    validateWidget: httpValidator.validateWidget
  })
  await rejectsGenerate(httpGenerator.generate("draw"), {
    status: 502,
    code: "MODEL_HTTP_ERROR",
    message: /429/,
    forbidden: [ENV.OPENAI_API_KEY, "upstream body"]
  })
  assert.equal(httpValidator.calls.length, 0)

  const networkFetch = async () => {
    throw new Error(`socket failed with ${ENV.OPENAI_API_KEY}`)
  }
  const networkValidator = makeValidator()
  const networkGenerator = createGenerator({
    env: ENV,
    fetchImpl: networkFetch,
    validateWidget: networkValidator.validateWidget
  })
  await rejectsGenerate(networkGenerator.generate("draw"), {
    status: 502,
    code: "MODEL_REQUEST_FAILED",
    forbidden: [ENV.OPENAI_API_KEY, "socket failed"]
  })
  assert.equal(networkValidator.calls.length, 0)
})

test(
  "non-2xx response cancels an open error stream and aborts without waiting for cancel",
  { timeout: 1000 },
  async () => {
    const secretBody = `upstream body with ${ENV.OPENAI_API_KEY}`
    let requestSignal = null
    let cancelled = false
    let bodyRead = false
    const openBody = {
      cancel() {
        cancelled = true
        return new Promise(() => undefined)
      },
      getReader() {
        bodyRead = true
        return { read: () => new Promise(() => undefined) }
      },
      text() {
        bodyRead = true
        return Promise.resolve(secretBody)
      }
    }
    const fetchImpl = async (...args) => {
      requestSignal = args[1].signal
      return { ok: false, status: 503, body: openBody }
    }
    const { validateWidget, calls: validatorCalls } = makeValidator()
    const generator = createGenerator({ env: ENV, fetchImpl, validateWidget, timeoutMs: 10000 })
    await rejectsGenerate(generator.generate("draw"), {
      status: 502,
      code: "MODEL_HTTP_ERROR",
      message: /503/,
      forbidden: [ENV.OPENAI_API_KEY, "upstream body"]
    })
    assert.equal(requestSignal.aborted, true)
    assert.equal(cancelled, true)
    assert.equal(bodyRead, false)
    assert.equal(validatorCalls.length, 0)
  }
)

test(
  "oversized response aborts the request without waiting for a hanging cancel",
  { timeout: 1000 },
  async () => {
    let requestSignal = null
    let cancelled = false
    let reads = 0
    const chunk = new Uint8Array(64 * 1024).fill(120)
    const body = {
      getReader() {
        return {
          read() {
            reads += 1
            return Promise.resolve({ done: false, value: chunk })
          },
          cancel() {
            cancelled = true
            return new Promise(() => undefined)
          },
          releaseLock() {}
        }
      }
    }
    const fetchImpl = async (...args) => {
      requestSignal = args[1].signal
      return { ok: true, status: 200, body }
    }
    const { validateWidget, calls: validatorCalls } = makeValidator()
    const generator = createGenerator({ env: ENV, fetchImpl, validateWidget, timeoutMs: 10000 })
    await rejectsGenerate(generator.generate("draw"), {
      status: 502,
      code: "MODEL_RESPONSE_TOO_LARGE"
    })
    assert.equal(requestSignal.aborted, true)
    assert.equal(cancelled, true)
    assert.equal(reads, 5)
    assert.equal(validatorCalls.length, 0)
  }
)

test("timeouts abort the transport and report a distinct timeout error", async () => {
  let seenSignal = null
  const hangingFetch = (...args) => {
    seenSignal = args[1].signal
    return new Promise(() => undefined)
  }
  const { validateWidget, calls: validatorCalls } = makeValidator()
  const generator = createGenerator({
    env: ENV,
    fetchImpl: hangingFetch,
    validateWidget,
    timeoutMs: 10
  })
  await rejectsGenerate(generator.generate("draw"), {
    status: 504,
    code: "GENERATE_TIMEOUT",
    forbidden: [ENV.OPENAI_API_KEY]
  })
  assert.equal(seenSignal.aborted, true)
  assert.equal(validatorCalls.length, 0)

  const slowBodyFetch = async () => ({ ok: true, text: () => new Promise(() => {}) })
  const bodyValidator = makeValidator()
  const bodyGenerator = createGenerator({
    env: ENV,
    fetchImpl: slowBodyFetch,
    validateWidget: bodyValidator.validateWidget,
    timeoutMs: 10
  })
  await rejectsGenerate(bodyGenerator.generate("draw"), { status: 504, code: "GENERATE_TIMEOUT" })
  assert.equal(bodyValidator.calls.length, 0)
})

test("model output is revalidated and invalid widgets return a distinct error", async () => {
  const invalidWidget = { protocol: 1, id: "broken" }
  const { fetchImpl } = makeFetch(() => completion(JSON.stringify(invalidWidget)))
  const { validateWidget, calls: validatorCalls } = makeValidator({
    valid: () => false,
    message: `invalid with ${ENV.OPENAI_API_KEY}`
  })
  const generator = createGenerator({ env: ENV, fetchImpl, validateWidget })
  await rejectsGenerate(generator.generate("draw"), {
    status: 502,
    code: "MODEL_INVALID_WIDGET",
    forbidden: [ENV.OPENAI_API_KEY, "invalid with"]
  })
  assert.equal(validatorCalls.length, 1)
  assert.deepEqual(validatorCalls[0], invalidWidget)
})

test("oversized model responses are rejected before validation", async () => {
  const huge = "x".repeat(300 * 1024)
  const { fetchImpl } = makeFetch(() => completion(huge))
  const { validateWidget, calls: validatorCalls } = makeValidator()
  const generator = createGenerator({ env: ENV, fetchImpl, validateWidget })
  await rejectsGenerate(generator.generate("draw"), {
    status: 502,
    code: "MODEL_RESPONSE_TOO_LARGE",
    forbidden: [ENV.OPENAI_API_KEY]
  })
  assert.equal(validatorCalls.length, 0)
})

test("model output accepts extraLargePortrait and rejects wrong portrait viewBox or unknown family", async () => {
  const portraitSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 712"><rect width="360" height="712" fill="#123456"/></svg>'
  const portraitOnly = {
    protocol: 1,
    id: "portrait-only",
    name: "竖版",
    views: { extraLargePortrait: portraitSvg },
    defaults: {}
  }
  const run = async (widget) => {
    const { fetchImpl } = makeFetch(() => completion(JSON.stringify(widget)))
    return createGenerator({ env: ENV, fetchImpl }).generate("draw portrait")
  }
  assert.deepEqual(await run(portraitOnly), { widget: portraitOnly })
  const badViewBox = {
    ...portraitOnly,
    views: {
      extraLargePortrait: portraitSvg.replace('viewBox="0 0 360 712"', 'viewBox="0 0 712 360"')
    }
  }
  await rejectsGenerate(run(badViewBox), { status: 502, code: "MODEL_INVALID_WIDGET" })
  const unknownFamily = {
    ...portraitOnly,
    views: { extraLargePortrait2: portraitSvg }
  }
  await rejectsGenerate(run(unknownFamily), { status: 502, code: "MODEL_INVALID_WIDGET" })
})

test("local OpenAI-compatible HTTP model uses default fetch and the real protocol validator", async (t) => {
  const invalidSvg = {
    ...DUSK,
    views: {
      ...DUSK.views,
      small: DUSK.views.small.replace('viewBox="0 0 160 160"', 'viewBox="0 0 160 161"')
    }
  }
  const server = await startLocalModel((request, res) => {
    const prompt = request.body.messages[1].content
    writeCompletion(res, JSON.stringify(prompt.includes("invalid-svg") ? invalidSvg : DUSK))
  })
  t.after(() => server.close())
  const generator = createGenerator({ env: localEnv(server.baseUrl), timeoutMs: 2000 })
  const result = await generator.generate("valid dusk widget")
  assert.deepEqual(Object.keys(result), ["widget"])
  assert.deepEqual(result.widget, DUSK)
  await rejectsGenerate(generator.generate("invalid-svg dusk"), {
    status: 502,
    code: "MODEL_INVALID_WIDGET",
    forbidden: ["local-test-key"]
  })
  assert.equal(server.requests.length, 2)
  const request = server.requests[0]
  assert.equal(request.method, "POST")
  assert.equal(request.url, "/v1/chat/completions")
  assert.equal(request.headers.authorization, "Bearer local-test-key")
  assert.equal(request.body.model, "local-model")
  assert.equal(request.body.messages.length, 2)
  assert.equal(request.body.messages[1].content, "valid dusk widget")
  assertSystemPrompt(request.body.messages[0].content)
})

test("local HTTP model timeout aborts the request and closes the connection", async (t) => {
  let releaseClose
  const closed = new Promise((resolve) => {
    releaseClose = resolve
  })
  const server = await startLocalModel((...args) => {
    args[1].on("close", releaseClose)
  })
  t.after(() => server.close())
  const generator = createGenerator({ env: localEnv(server.baseUrl), timeoutMs: 40 })
  await rejectsGenerate(generator.generate("slow model"), { status: 504, code: "GENERATE_TIMEOUT" })
  await closed
  assert.equal(server.requests.length, 1)
})

test("local HTTP 503 open stream is cancelled and aborted promptly", async (t) => {
  let chunksSent = 0
  let releaseClose
  const closed = new Promise((resolve) => {
    releaseClose = resolve
  })
  const server = await startLocalModel((...args) => {
    const res = args[1]
    res.writeHead(503, { "Content-Type": "application/json" })
    res.on("close", releaseClose)
    const chunk = Buffer.alloc(64 * 1024, 120)
    const pump = () => {
      if (res.destroyed || chunksSent >= 2048) return
      chunksSent += 1
      if (res.write(chunk)) setImmediate(pump)
      else res.once("drain", pump)
    }
    pump()
  })
  t.after(() => server.close())
  const generator = createGenerator({ env: localEnv(server.baseUrl), timeoutMs: 1000 })
  await rejectsGenerate(generator.generate("error stream"), {
    status: 502,
    code: "MODEL_HTTP_ERROR",
    message: /503/,
    forbidden: ["local-test-key"]
  })
  await closed
  assert.equal(server.requests.length, 1)
  assert.ok(chunksSent < 256, `sent ${chunksSent} chunks before cancellation`)
})

test("local HTTP model oversized stream is cancelled at the byte limit before it ends", async (t) => {
  let chunksSent = 0
  let releaseClose
  const closed = new Promise((resolve) => {
    releaseClose = resolve
  })
  const server = await startLocalModel((...args) => {
    const res = args[1]
    res.writeHead(200, { "Content-Type": "application/json" })
    res.on("close", releaseClose)
    const chunk = Buffer.alloc(64 * 1024, 120)
    const pump = () => {
      if (res.destroyed || chunksSent >= 2048) return
      chunksSent += 1
      if (res.write(chunk)) setImmediate(pump)
      else res.once("drain", pump)
    }
    pump()
  })
  t.after(() => server.close())
  const generator = createGenerator({ env: localEnv(server.baseUrl), timeoutMs: 1000 })
  await rejectsGenerate(generator.generate("huge stream"), {
    status: 502,
    code: "MODEL_RESPONSE_TOO_LARGE"
  })
  await closed
  assert.equal(server.requests.length, 1)
  assert.ok(chunksSent < 256, `sent ${chunksSent} chunks before cancellation`)
})

test("generator uses the shared protocol validator and has no storage or filesystem dependency", () => {
  const source = readFileSync(new URL("../server/generate.mjs", import.meta.url), "utf8")
  assert.match(
    source,
    /import\s*\{[^}]*validateWidget[^}]*\}\s*from\s*"\.\.\/protocol\/index\.mjs"/
  )
  assert.doesNotMatch(source, /PROTOCOL_MODULE|VALIDATOR_UNAVAILABLE/)
  assert.doesNotMatch(source, /node:fs|from "fs"|writeFile|appendFile|mkdir|store\.mjs/)
})
