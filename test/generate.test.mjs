import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { GenerateError, createGenerator } from "../server/generate.mjs"

const ENV = Object.freeze({
  OPENAI_BASE_URL: "https://model.example.test/v1/",
  OPENAI_MODEL: "widget-model",
  OPENAI_API_KEY: "sk-test-secret-key"
})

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
  assert.match(call.body.messages[0].content, /only/i)
  assert.match(call.body.messages[0].content, /JSON/)
  assert.match(call.body.messages[0].content, /protocol/i)
  assert.match(call.body.messages[0].content, /markdown|code fence/i)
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

test("generator source has no storage or filesystem dependency", () => {
  const source = readFileSync(new URL("../server/generate.mjs", import.meta.url), "utf8")
  assert.doesNotMatch(source, /node:fs|from "fs"|writeFile|appendFile|mkdir|store\.mjs/)
})
