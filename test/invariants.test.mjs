import test from "node:test"
import assert from "node:assert/strict"
import { validateWidget, renderWidget } from "../protocol/index.mjs"
import {
  COPY,
  configuredHost,
  snapshotResponse,
  latestCacheEntry,
  collectTexts,
  renderedImageBuffer,
  makePngForFamily,
  makeSnapshot
} from "./helpers/scriptable-host.mjs"

const XML_10 = '<?xml version="1.0"?>'
const XML_11 = '<?xml version="1.1"?>'
const BASE_VALUE = "Hi <&>"

const XML_VARIANTS = [
  {
    name: "default XML 1.0 literal placeholder",
    declaration: "",
    content: "{{label}} &amp; &apos; &quot;\ntail"
  },
  {
    name: "XML 1.0 numeric entities with CRLF",
    declaration: XML_10,
    content: "&#123;&#123;label&#125;&#125; &#38; &#39; &#34;\r\ntail"
  },
  {
    name: "XML 1.1 mixed placeholder key with CR",
    declaration: XML_11,
    content: "{{l&#97;bel}} &amp; &#x27; &#x22;\rtail"
  },
  {
    name: "XML 1.1 NEL normalization",
    declaration: XML_11,
    content: "&#123;&#123;label&#125;&#125; &amp; &apos; &quot;\u0085tail"
  },
  {
    name: "XML 1.1 LS normalization",
    declaration: XML_11,
    content: "{{label}} &#38; &#39; &#34;\u2028tail"
  },
  {
    name: "XML 1.1 CR+NEL normalization",
    declaration: XML_11,
    content: "&#123;&#123;label&#125;&#125; &#x26; &#x27; &#x22;\r\u0085tail"
  }
]

function svgShell({ declaration = "", content, padToBytes = null }) {
  const open = `${declaration}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect x="0" y="0" width="160" height="160" fill="#111111"/><text x="12" y="80" font-family="sans-serif" font-size="24" fill="#ffffff">`
  const base = `${open}${content}</text></svg>`
  if (padToBytes === null) return base
  const padding = padToBytes - Buffer.byteLength(base)
  assert.ok(padding >= 0, `SVG base exceeds ${padToBytes} bytes`)
  return `${open}${content}</text>${" ".repeat(padding)}</svg>`
}

function makeWidget(svg, defaults = {}) {
  return {
    protocol: 1,
    id: "invariant",
    name: "invariant",
    views: { small: svg },
    defaults
  }
}

function renderSmall(widget, params) {
  const png =
    params === undefined ? renderWidget(widget, "small") : renderWidget(widget, "small", params)
  const bytes = Buffer.from(png, "base64")
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  assert.equal(bytes.readUInt32BE(16), 320)
  assert.equal(bytes.readUInt32BE(20), 320)
  return png
}

test("XML 1.0 and 1.1 equivalent text representations render identical PNGs", () => {
  const expected = renderSmall(makeWidget(svgShell(XML_VARIANTS[0]), { label: BASE_VALUE }))
  for (const variant of XML_VARIANTS) {
    const widget = makeWidget(svgShell(variant), { label: BASE_VALUE })
    assert.equal(validateWidget(widget), widget, variant.name)
    assert.equal(renderSmall(widget), expected, variant.name)
    assert.equal(renderSmall(widget, { label: BASE_VALUE }), expected, `${variant.name} override`)
  }
})

test("XML variants padded to exactly 64 KiB stay valid and render identically", () => {
  const expected = renderSmall(makeWidget(svgShell(XML_VARIANTS[0]), { label: "Hi" }))
  for (const variant of XML_VARIANTS) {
    const svg = svgShell({ ...variant, padToBytes: 65536 })
    assert.equal(Buffer.byteLength(svg), 65536)
    assert.ok(svg.length <= 65536)
    const widget = makeWidget(svg, { label: "Hi" })
    assert.equal(validateWidget(widget), widget, variant.name)
    assert.equal(renderSmall(widget), expected, variant.name)
  }
})

test("64 KiB limits are checked before XML line normalization", () => {
  const overTemplate = svgShell({
    declaration: XML_11,
    content: "{{label}}\u2028tail",
    padToBytes: 65537
  })
  assert.equal(Buffer.byteLength(overTemplate), 65537)
  assert.ok(overTemplate.length <= 65536)
  const templateWidget = makeWidget(overTemplate, { label: "Hi" })
  assert.throws(() => validateWidget(templateWidget), /exceeds 65536 bytes/)

  const exactTemplate = svgShell({
    declaration: XML_11,
    content: "{{label}}\u2028tail",
    padToBytes: 65536
  })
  assert.equal(Buffer.byteLength(exactTemplate), 65536)
  assert.ok(exactTemplate.length <= 65536)
  const exactWidget = makeWidget(exactTemplate, { label: "Hi" })
  assert.equal(validateWidget(exactWidget), exactWidget)
  renderSmall(exactWidget)
  renderSmall(exactWidget, { label: "123456789" })
  assert.throws(() => renderSmall(exactWidget, { label: "1234567890" }), /exceeds 65536 bytes/)
})

test("exact 64 KiB substitution boundary respects UTF-8 and XML escaping", () => {
  const svg = svgShell({ content: "{{label}}", padToBytes: 65536 })
  assert.equal(Buffer.byteLength(svg), 65536)
  const widget = makeWidget(svg, { label: "Hi" })
  assert.equal(validateWidget(widget), widget)

  for (const value of ["123456789", "&aaaa", "ééééa"]) {
    const withDefault = makeWidget(svg, { label: value })
    assert.equal(validateWidget(withDefault), withDefault)
    renderSmall(withDefault)
    renderSmall(widget, { label: value })
  }
  for (const value of ["1234567890", "&aaaaa", "ééééé"]) {
    const withDefault = makeWidget(svg, { label: value })
    assert.throws(() => validateWidget(withDefault), /exceeds 65536 bytes/, value)
    assert.throws(() => renderSmall(widget, { label: value }), /exceeds 65536 bytes/, value)
  }
})

test("three concurrent syncs keep rendered image and offline cache monotonic", async (t) => {
  const pngs = {
    1: makePngForFamily("medium", "#111111"),
    2: makePngForFamily("medium", "#222222"),
    3: makePngForFamily("medium", "#333333"),
    4: makePngForFamily("medium", "#444444"),
    5: makePngForFamily("medium", "#555555")
  }
  const options = {
    runsInWidget: true,
    widgetFamily: "medium",
    widgetParameter: "slot-a"
  }
  const scenarios = [
    {
      name: "three valid syncs complete out of order",
      outcomes: {
        A: { type: "valid", revision: 2 },
        B: { type: "valid", revision: 4 },
        C: { type: "valid", revision: 3 }
      },
      order: ["C", "A", "B"]
    },
    {
      name: "newest valid, corrupt, then stale valid",
      outcomes: {
        A: { type: "valid", revision: 2 },
        B: { type: "valid", revision: 4 },
        C: { type: "invalid", revision: 5 }
      },
      order: ["B", "C", "A"]
    },
    {
      name: "corrupt first, newest valid, then stale valid",
      outcomes: {
        A: { type: "valid", revision: 2 },
        B: { type: "valid", revision: 4 },
        C: { type: "invalid", revision: 5 }
      },
      order: ["C", "B", "A"]
    },
    {
      name: "stale valid, controlled write failure, newest valid",
      outcomes: {
        A: { type: "valid", revision: 2 },
        B: { type: "valid", revision: 4 },
        C: { type: "write-fail", revision: 3 }
      },
      order: ["A", "C", "B"]
    },
    {
      name: "controlled write failure, newest valid, stale valid",
      outcomes: {
        A: { type: "valid", revision: 2 },
        B: { type: "valid", revision: 4 },
        C: { type: "write-fail", revision: 3 }
      },
      order: ["C", "B", "A"]
    },
    {
      name: "newest valid, offline failure, stale valid",
      outcomes: {
        A: { type: "valid", revision: 2 },
        B: { type: "valid", revision: 4 },
        C: { type: "offline" }
      },
      order: ["B", "C", "A"]
    },
    {
      name: "stale valid, offline failure, newest valid",
      outcomes: {
        A: { type: "valid", revision: 2 },
        B: { type: "valid", revision: 4 },
        C: { type: "offline" }
      },
      order: ["A", "C", "B"]
    }
  ]

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const host = configuredHost()
      host.requestHandler = async () =>
        snapshotResponse(
          makeSnapshot({
            slotId: "slot-a",
            revision: 1,
            family: "medium",
            image: pngs[1]
          })
        )
      const seed = await host.run(options)
      assert.deepEqual(renderedImageBuffer(seed.widget), Buffer.from(pngs[1], "base64"))
      assert.equal(latestCacheEntry(host).parsed.revision, 1)

      const writeFailRevisions = new Set(
        Object.values(scenario.outcomes)
          .filter((outcome) => outcome.type === "write-fail")
          .map((outcome) => outcome.revision)
      )
      host.failWrites =
        writeFailRevisions.size === 0
          ? null
          : (filePath) =>
              [...writeFailRevisions].some((revision) => filePath.includes(`-${revision}.json`))

      const labels = ["A", "B", "C"]
      const pending = new Map()
      let notifyAll = null
      const allRequested = new Promise((resolve) => {
        notifyAll = resolve
      })
      host.requestHandler = () =>
        new Promise((resolve, reject) => {
          const label = labels[pending.size]
          pending.set(label, { resolve, reject })
          if (pending.size === 3) notifyAll()
        })
      const runs = {}
      for (const label of labels) runs[label] = host.run(options)
      await allRequested

      let cachedRevision = 1
      let lastScreenRevision = 1
      for (const label of scenario.order) {
        const outcome = scenario.outcomes[label]
        const request = pending.get(label)
        if (outcome.type === "offline") {
          request.reject(new Error("offline"))
        } else {
          const image =
            outcome.type === "invalid" ? "data:image/png;base64,not-valid" : pngs[outcome.revision]
          request.resolve(
            snapshotResponse(
              makeSnapshot({
                slotId: "slot-a",
                revision: outcome.revision,
                family: "medium",
                image
              })
            )
          )
        }
        const result = await runs[label]
        let expectedScreen
        if (outcome.type === "valid") {
          cachedRevision = Math.max(cachedRevision, outcome.revision)
          expectedScreen = cachedRevision
        } else if (outcome.type === "write-fail") {
          expectedScreen = Math.max(cachedRevision, outcome.revision)
        } else {
          expectedScreen = cachedRevision
        }
        assert.ok(expectedScreen >= lastScreenRevision)
        lastScreenRevision = expectedScreen
        assert.deepEqual(
          renderedImageBuffer(result.widget),
          Buffer.from(pngs[expectedScreen], "base64"),
          `${label} screen`
        )
        assert.equal(latestCacheEntry(host).parsed.revision, cachedRevision, `${label} cache`)
        assert.ok(
          host
            .cacheEntries()
            .every((entry) => entry.parsed && entry.parsed.revision <= cachedRevision)
        )
        const texts = collectTexts(result.widget)
        if (outcome.type === "invalid") {
          assert.ok(texts.includes(COPY.invalidSnapshot))
          assert.ok(texts.includes(COPY.showingCached))
        } else if (outcome.type === "offline") {
          assert.ok(texts.includes(COPY.offline))
          assert.ok(texts.includes(COPY.showingCached))
        } else if (outcome.type === "write-fail") {
          assert.ok(texts.includes(COPY.syncFailed))
          assert.ok(result.logs.some((entry) => entry.level === "error"))
        } else {
          assert.equal(texts.length, 0)
        }
        assert.equal(result.requests.length, 1)
        assert.equal(result.completed, true)
      }

      const cacheBeforeOffline = host.cacheEntries().map((entry) => entry.content)
      host.failWrites = null
      host.requestHandler = async () => {
        throw new Error("offline")
      }
      const offline = await host.run(options)
      assert.deepEqual(
        renderedImageBuffer(offline.widget),
        Buffer.from(pngs[cachedRevision], "base64")
      )
      const offlineTexts = collectTexts(offline.widget)
      assert.ok(offlineTexts.includes(COPY.offline))
      assert.ok(offlineTexts.includes(COPY.showingCached))
      assert.equal(latestCacheEntry(host).parsed.revision, cachedRevision)
      assert.deepEqual(
        host.cacheEntries().map((entry) => entry.content),
        cacheBeforeOffline
      )
      assert.equal(offline.completed, true)
    })
  }
})
