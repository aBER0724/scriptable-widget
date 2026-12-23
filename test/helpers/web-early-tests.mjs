import test from "node:test"
import assert from "node:assert/strict"
import { createApi, parseSlot, parseWidget } from "../../web/api.js"
import {
  COPY,
  FAMILY_LABELS,
  effectiveParams,
  formatWidgetSource,
  groupLibrary,
  parseWidgetText,
  pickFamily,
  widgetsEqual
} from "../../web/model.js"
import {
  IMAGE,
  REQUIRED_COPY,
  TEXT,
  jsonResponse,
  makeFetch,
  makeSlot,
  makeWidget,
  rejectsApi
} from "./web-host.mjs"

test("writer copy is used verbatim and complete", () => {
  assert.deepEqual(Object.values(COPY).sort(), [...REQUIRED_COPY].sort())
  assert.equal(FAMILY_LABELS.small, "小号")
  assert.equal(FAMILY_LABELS.medium, "中号")
  assert.equal(FAMILY_LABELS.large, "大号")
  assert.equal(FAMILY_LABELS.extraLarge, "特大号")
  const htmlText = [...TEXT.html.matchAll(/>([^<>]+)</g)]
    .map((match) => match[1].trim())
    .filter(Boolean)
  assert.ok(htmlText.length > 20)
  for (const text of htmlText) {
    assert.ok(REQUIRED_COPY.includes(text), `unexpected visible HTML text: ${text}`)
  }
})
test("web shell uses root-relative assets, semantic controls and safe rendering primitives", () => {
  assert.match(TEXT.html, /<html lang="zh-CN">/)
  assert.match(TEXT.html, /<title>Agent Widget<\/title>/)
  assert.match(TEXT.html, /<meta name="viewport"/)
  assert.match(TEXT.html, /data-family="extraLarge"/)
  assert.match(TEXT.html, /特大号/)
  assert.match(TEXT.html, /<link rel="stylesheet" href="\/styles\.css" \/>/)
  assert.match(TEXT.html, /<script type="module" src="\/app\.js"><\/script>/)
  assert.doesNotMatch(TEXT.html, /href="\.\/|src="\.\//)
  assert.doesNotMatch(TEXT.html, /<style\b|\son[a-z]+=/i)
  for (const id of [
    "token-input",
    "library-list",
    "upload-input",
    "preview-image",
    "show-guides",
    "params-fields",
    "source-input",
    "slots-list",
    "slot-input",
    "agent-prompt"
  ]) {
    assert.match(TEXT.html, new RegExp(`id="${id}"`))
  }
  const scripts = [TEXT.app, TEXT.model, TEXT.api].join("\n")
  assert.doesNotMatch(scripts, /localStorage|sessionStorage|document\.cookie|indexedDB/)
  assert.doesNotMatch(scripts, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
  assert.doesNotMatch(scripts, /eval\s*\(|new Function|DOMParser|createContextualFragment/)
  assert.doesNotMatch(scripts, /image\/svg\+xml/)
  assert.match(TEXT.app, /data:image\/png;base64,/)
  assert.match(TEXT.app, /createElement\("img"\)|byId\("preview-image"\)/)
  assert.match(TEXT.app, /textContent/)
})
test("stylesheet keeps responsive, focus, motion and theme safeguards", () => {
  assert.match(TEXT.css, /:root\s*\{/)
  assert.match(TEXT.css, /@media \(prefers-color-scheme: dark\)/)
  assert.match(TEXT.css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(TEXT.css, /:focus-visible/)
  assert.match(TEXT.css, /overflow-x: clip/)
  assert.match(TEXT.css, /@media \(max-width: 820px\)/)
  assert.doesNotMatch(TEXT.css, /transition:\s*all/)
  assert.doesNotMatch(TEXT.css, /overflow-x:\s*hidden/)
  assert.doesNotMatch(TEXT.css, /100vw/)
  assert.match(TEXT.css, /\.canvas-wrap\.family-small/)
  assert.match(TEXT.css, /\.canvas-wrap\.family-medium/)
  assert.match(TEXT.css, /\.canvas-wrap\.family-large/)
  assert.match(TEXT.css, /\.canvas-wrap\.family-extraLarge/)
  assert.match(TEXT.css, /712 \/ 360/)
})
test("widget parsing validates the v1 package and never executes SVG", () => {
  const fourViews = makeWidget("card-1", { views: ["small", "medium", "large", "extraLarge"] })
  assert.deepEqual(Object.keys(parseWidget(fourViews).views).sort(), [
    "extraLarge",
    "large",
    "medium",
    "small"
  ])
  const valid = makeWidget("card-1", { views: ["small", "large"] })
  const parsed = parseWidget({ ...valid, extra: "ignored" })
  assert.deepEqual(Object.keys(parsed), ["protocol", "id", "name", "views", "defaults"])
  assert.deepEqual(Object.keys(parsed.views), ["small", "large"])
  assert.equal(parsed.extra, undefined)
  const rejects = [
    null,
    [],
    { ...valid, protocol: 2 },
    { ...valid, id: "bad id" },
    { ...valid, id: "x".repeat(65) },
    { ...valid, name: "" },
    { ...valid, views: {} },
    { ...valid, views: { tiny: "<svg></svg>" } },
    { ...valid, views: { small: "" } },
    { ...valid, views: { small: 12 } },
    { ...valid, defaults: null },
    { ...valid, defaults: [] },
    { ...valid, defaults: { title: 4 } }
  ]
  for (const candidate of rejects) assert.equal(parseWidget(candidate), null)
  assert.equal(parseWidget({ ...valid, name: "   " }).name, "   ")
  const hostile = makeWidget("safe")
  hostile.views.small = '<svg viewBox="0 0 160 160"><script>globalThis.pwned = true</script></svg>'
  const parsedHostile = parseWidget(hostile)
  assert.match(parsedHostile.views.small, /<script>/)
  assert.equal(parseWidgetText("{not json"), null)
  assert.deepEqual(parseWidgetText(JSON.stringify(valid)), parsed)
  assert.equal(formatWidgetSource(parsed).trim().startsWith("{"), true)
})
test("web API parses five views including extraLargePortrait and rejects unknown portrait families", () => {
  const fiveViews = makeWidget("five-views", {
    views: ["small", "medium", "large", "extraLargePortrait", "extraLarge"]
  })
  assert.deepEqual(Object.keys(parseWidget(fiveViews).views).sort(), [
    "extraLarge",
    "extraLargePortrait",
    "large",
    "medium",
    "small"
  ])
  const portraitOnly = makeWidget("portrait-only", { views: ["extraLargePortrait"] })
  assert.deepEqual(Object.keys(parseWidget(portraitOnly).views), ["extraLargePortrait"])
  const legacyThree = makeWidget("legacy-three", { views: ["small", "medium", "large"] })
  assert.deepEqual(Object.keys(parseWidget(legacyThree).views), ["small", "medium", "large"])
  assert.equal(
    parseWidget({
      ...fiveViews,
      views: { ...fiveViews.views, extraLargePortrait2: "<svg></svg>" }
    }),
    null
  )
  assert.equal(parseWidget({ ...fiveViews, views: { extraLargePortrait2: "<svg></svg>" } }), null)
  const portraitSlot = makeSlot("portrait-slot", "portrait-only", 1, "extraLargePortrait")
  assert.deepEqual(parseSlot(portraitSlot), portraitSlot)
  assert.equal(parseSlot({ ...portraitSlot, family: "extraLargePortrait2" }), null)
})

test("API client sends extraLargePortrait preview and upload bodies", async () => {
  const widget = makeWidget("portrait", { views: ["extraLargePortrait", "extraLarge"] })
  const storedSlot = makeSlot("portrait-slot", "portrait", 1, "extraLargePortrait")
  const { fetchImpl, requests } = makeFetch((request) => {
    if (request.url === "/api/v1/preview" && request.method === "POST") {
      return jsonResponse(200, { image: IMAGE })
    }
    if (request.url === "/api/v1/widgets" && request.method === "POST") {
      return jsonResponse(200, { widget: request.body, version: 1 })
    }
    if (request.url === "/api/v1/slots/portrait-slot" && request.method === "PUT") {
      return jsonResponse(200, storedSlot)
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`)
  })
  const api = createApi({ fetchImpl })
  assert.deepEqual(await api.preview("t", widget, "extraLargePortrait", { title: "ASCII" }), {
    image: IMAGE
  })
  assert.equal(requests[0].body.family, "extraLargePortrait")
  const saved = await api.putWidget("t", widget)
  assert.deepEqual(Object.keys(saved.widget.views).sort(), ["extraLarge", "extraLargePortrait"])
  const slot = await api.putSlot("t", "portrait-slot", {
    widgetId: "portrait",
    version: 1,
    family: "extraLargePortrait",
    params: { title: "ASCII" },
    expectedRevision: 0
  })
  assert.equal(slot.family, "extraLargePortrait")
})

test("slot and helper functions merge only declared parameters", () => {
  const widget = makeWidget("merge", { defaults: { title: "标题", tone: "暖" } })
  assert.deepEqual(effectiveParams(widget, { title: "新标题", unknown: "x", tone: 7 }), {
    title: "新标题",
    tone: "暖"
  })
  assert.equal(pickFamily(widget, "large"), "large")
  assert.equal(
    pickFamily(makeWidget("no-medium", { views: ["small", "large"] }), "medium"),
    "small"
  )
  assert.equal(widgetsEqual(widget, { ...widget, views: { ...widget.views } }), true)
  assert.equal(
    widgetsEqual(widget, makeWidget("merge", { defaults: { title: "标题", tone: "冷" } })),
    false
  )
  const grouped = groupLibrary([
    { widget: makeWidget("a"), version: 1 },
    { widget: makeWidget("a"), version: 3 },
    { widget: makeWidget("b"), version: 1 }
  ])
  assert.deepEqual(
    grouped.map((group) => [group.id, group.versions.map((entry) => entry.version)]),
    [
      ["a", [3, 1]],
      ["b", [1]]
    ]
  )
  const validSlot = makeSlot("home-1", "card", 2)
  assert.deepEqual(parseSlot(validSlot), validSlot)
  assert.equal(parseSlot({ ...validSlot, revision: 0 }), null)
  assert.equal(parseSlot({ ...validSlot, id: "../home" }), null)
  assert.equal(parseSlot({ ...validSlot, family: "tiny" }), null)
  assert.equal(parseSlot({ ...validSlot, params: { title: 1 } }), null)
})
test("API client sends v1 requests with bearer auth and exact JSON bodies", async () => {
  const widget = makeWidget("sunset")
  const storedSlot = makeSlot("home-1", "sunset", 3, "medium", { title: "A" }, 4)
  const { fetchImpl, requests } = makeFetch((request) => {
    if (request.url === "/api/v1/widgets" && request.method === "GET") {
      return jsonResponse(200, { widgets: [{ widget, version: 3 }] })
    }
    if (request.url === "/api/v1/slots" && request.method === "GET") {
      return jsonResponse(200, { slots: [storedSlot] })
    }
    if (request.url === "/api/v1/preview") return jsonResponse(200, { image: IMAGE })
    if (request.url === "/api/v1/widgets" && request.method === "POST") {
      return jsonResponse(200, { widget: request.body, version: 4 })
    }
    if (request.url === "/api/v1/slots/home-1" && request.method === "PUT") {
      return jsonResponse(200, storedSlot)
    }
    if (request.url === "/api/v1/generate") {
      return jsonResponse(200, { widget: makeWidget("generated") })
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`)
  })
  const api = createApi({ fetchImpl })
  assert.deepEqual(await api.listWidgets("admin-token"), [
    { widget: parseWidget(widget), version: 3 }
  ])
  assert.deepEqual(await api.listSlots("admin-token"), [storedSlot])
  assert.deepEqual(await api.preview("admin-token", widget, "large", { title: "A" }), {
    image: IMAGE
  })
  const saved = await api.putWidget("admin-token", { ...widget, extra: true })
  assert.equal(saved.version, 4)
  assert.deepEqual(saved.widget, parseWidget(widget))
  assert.deepEqual(
    await api.putSlot("admin-token", "home-1", {
      widgetId: "sunset",
      version: 3,
      family: "medium",
      params: { title: "A" },
      expectedRevision: 4
    }),
    storedSlot
  )
  const generated = await api.generate("admin-token", "画日落")
  assert.equal(generated.widget.id, "generated")
  assert.equal(requests.length, 6)
  for (const request of requests) {
    assert.equal(request.headers.Authorization, "Bearer admin-token")
    assert.equal(request.headers.Accept, "application/json")
  }
  assert.equal(
    requests.every((request) => request.url.startsWith("/api/v1/")),
    true
  )
  assert.equal(requests[0].method, "GET")
  assert.equal(requests[0].cache, "no-store")
  assert.equal(requests[2].body.widget.id, "sunset")
  assert.equal(requests[2].body.family, "large")
  assert.deepEqual(requests[2].body.params, { title: "A" })
  assert.equal(requests[3].headers["Content-Type"], "application/json")
  assert.equal(requests[3].body.extra, undefined)
  assert.equal(requests[4].method, "PUT")
  assert.equal(requests[4].body.expectedRevision, 4)
  assert.deepEqual(requests[5].body, { prompt: "画日落" })
})
test("API client exposes HTTP, network and malformed response failures", async () => {
  const widget = makeWidget("x")
  const apiFor = (fetchImpl) => createApi({ fetchImpl })
  await rejectsApi(
    apiFor(async () =>
      jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "bad token" } })
    ).listWidgets("t"),
    401,
    "UNAUTHORIZED"
  )
  await rejectsApi(
    apiFor(async () =>
      jsonResponse(409, { error: { code: "CONFLICT", message: "stale" } })
    ).putSlot("t", "home-1", {}),
    409,
    "CONFLICT"
  )
  await rejectsApi(
    apiFor(async () => {
      throw new TypeError("offline")
    }).preview("t", widget, "medium", {}),
    0,
    "NETWORK_ERROR"
  )
  await rejectsApi(
    apiFor(async () => new Response("not json", { status: 500 })).listSlots("t"),
    500,
    "HTTP_500"
  )
  await rejectsApi(
    apiFor(async () => new Response("not json", { status: 200 })).listWidgets("t"),
    undefined,
    "INVALID_RESPONSE"
  )
  await rejectsApi(
    apiFor(async () => jsonResponse(200, { image: `data:image/png;base64,${IMAGE}` })).preview(
      "t",
      widget,
      "medium",
      {}
    ),
    undefined,
    "INVALID_RESPONSE"
  )
  await rejectsApi(
    apiFor(async () =>
      jsonResponse(200, { widgets: [{ widget: { protocol: 1 }, version: 1 }] })
    ).listWidgets("t"),
    undefined,
    "INVALID_RESPONSE"
  )
})
