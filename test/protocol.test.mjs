import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"
import { validateWidget, renderWidget } from "../protocol/index.mjs"

const EXPECTED_SIZES = {
  small: { width: 320, height: 320 },
  medium: { width: 688, height: 320 },
  large: { width: 688, height: 720 },
  extraLargePortrait: { width: 720, height: 1424 },
  extraLarge: { width: 1424, height: 720 }
}

const FONT = 'font-family="sans-serif"'

const XML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;"
}

function escapeXml(value) {
  return value.replace(/[&<>"']/g, (character) => XML_ESCAPES[character])
}

function textTemplateSvg(content, xmlVersion = null) {
  const declaration = xmlVersion === null ? "" : `<?xml version="${xmlVersion}"?>`
  return `${declaration}${makeSvg(
    160,
    160,
    `<rect x="0" y="0" width="160" height="160" fill="#111111"/><text x="12" y="80" ${FONT} font-size="24" fill="#ffffff">${content}</text>`
  )}`
}

function textTemplateWidget(defaults) {
  return smallWidget(textTemplateSvg("{{label}}"), defaults)
}

function literalTextPng(value, xmlVersion = null) {
  return renderWidget(smallWidget(textTemplateSvg(escapeXml(value), xmlVersion)), "small")
}

function backgroundOnlyPng() {
  return renderWidget(
    smallWidget(makeSvg(160, 160, '<rect x="0" y="0" width="160" height="160" fill="#111111"/>')),
    "small"
  )
}

function loadExample(name) {
  return JSON.parse(readFileSync(new URL(`../examples/${name}.json`, import.meta.url), "utf8"))
}

function makeSvg(width, height, body = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>`
}

function makeWidget(views, defaults = {}) {
  return { protocol: 1, id: "test-widget", name: "测试", views, defaults }
}

function smallWidget(svg, defaults = {}) {
  return makeWidget({ small: svg }, defaults)
}

function pngInfo(base64) {
  assert.equal(typeof base64, "string")
  assert.ok(base64.length > 0)
  assert.ok(!base64.startsWith("data:"))
  assert.match(base64, /^[A-Za-z0-9+/]+=*$/)
  const buffer = Buffer.from(base64, "base64")
  assert.equal(buffer.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  let offset = 8
  let ihdr = null
  const idatChunks = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString("ascii", offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === "IHDR") {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9]
      }
    } else if (type === "IDAT") {
      idatChunks.push(data)
    }
    offset += length + 12
  }
  assert.ok(ihdr, "PNG must contain IHDR")
  return { ...ihdr, idatChunks }
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft
  const leftDistance = Math.abs(estimate - left)
  const upDistance = Math.abs(estimate - up)
  const upLeftDistance = Math.abs(estimate - upLeft)
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left
  if (upDistance <= upLeftDistance) return up
  return upLeft
}

function decodePng(base64) {
  const info = pngInfo(base64)
  assert.equal(info.bitDepth, 8)
  assert.equal(info.colorType, 6)
  const { width, height } = info
  const bytesPerPixel = 4
  const stride = width * bytesPerPixel
  const raw = inflateSync(Buffer.concat(info.idatChunks))
  assert.equal(raw.length, (stride + 1) * height)
  const data = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const outStart = y * stride
    for (let x = 0; x < stride; x += 1) {
      const value = raw[rowStart + x]
      const left = x >= bytesPerPixel ? data[outStart + x - bytesPerPixel] : 0
      const up = y > 0 ? data[outStart - stride + x] : 0
      const upLeft = y > 0 && x >= bytesPerPixel ? data[outStart - stride + x - bytesPerPixel] : 0
      let result
      if (filter === 0) result = value
      else if (filter === 1) result = value + left
      else if (filter === 2) result = value + up
      else if (filter === 3) result = value + Math.floor((left + up) / 2)
      else if (filter === 4) result = value + paeth(left, up, upLeft)
      else throw new Error(`Unsupported PNG filter: ${filter}`)
      data[outStart + x] = result & 0xff
    }
  }
  return { width, height, data }
}

function pixelAt(image, x, y) {
  const index = (y * image.width + x) * 4
  return [...image.data.subarray(index, index + 4)]
}

test("examples validate and render ten PNGs at fixed 2x dimensions", () => {
  const examples = [
    ["dusk", { title: "暮色", subtitle: "今日日落", time: "18:42" }],
    ["night-run", { title: "夜跑记录", metric: "本周跑量", value: "12.8 km" }]
  ]
  const families = ["small", "medium", "large", "extraLargePortrait", "extraLarge"]
  const images = new Set()
  for (const [name, defaults] of examples) {
    const widget = loadExample(name)
    assert.deepEqual(widget.defaults, defaults)
    assert.deepEqual(Object.keys(widget.views).sort(), families.slice().sort())
    assert.equal(validateWidget(widget), widget)
    for (const family of families) {
      const image = renderWidget(widget, family)
      const info = pngInfo(image)
      assert.equal(info.width, EXPECTED_SIZES[family].width)
      assert.equal(info.height, EXPECTED_SIZES[family].height)
      assert.equal(info.bitDepth, 8)
      assert.equal(info.colorType, 6)
      assert.ok(!images.has(image), `${name}/${family} must be a distinct PNG`)
      images.add(image)
    }
  }
  assert.equal(images.size, 10)
})

test("renderWidget applies params only as escaped text", () => {
  const widget = loadExample("dusk")
  const base = renderWidget(widget, "medium")
  assert.equal(renderWidget(widget, "medium", {}), base)
  assert.equal(renderWidget(widget, "medium", { title: "暮色" }), base)

  const textWidget = textTemplateWidget({ label: "Hello" })
  validateWidget(textWidget)
  const defaultPng = renderWidget(textWidget, "small")
  assert.equal(defaultPng, literalTextPng("Hello"))
  assert.notEqual(defaultPng, backgroundOnlyPng())
  assert.notEqual(defaultPng, literalTextPng("Other"))

  const specialValue = `</text><script>alert(1)</script> & " ' < >`
  const specialPng = renderWidget(textWidget, "small", {
    label: specialValue
  })
  const specialInfo = pngInfo(specialPng)
  assert.equal(specialInfo.width, 320)
  assert.equal(specialInfo.height, 320)
  assert.equal(specialPng, literalTextPng(specialValue))
  assert.notEqual(specialPng, defaultPng)
  assert.equal(renderWidget(textWidget, "small", { label: "Hello" }), defaultPng)
  assert.equal(pngInfo(renderWidget(textWidget, "small", { label: "{{label}}" })).width, 320)
})

test("validateWidget rejects defaults that cannot render", () => {
  const control = textTemplateWidget({ label: "bad\u0000text" })
  assert.throws(() => validateWidget(control), /Invalid SVG/)
  assert.throws(() => renderWidget(control, "small"), /Invalid SVG/)

  const prefix = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><text x="12" y="80" ${FONT} font-size="12">{{label}}</text>`
  const suffix = "</svg>"
  const padding = " ".repeat(65536 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix) - 20)
  const oversized = smallWidget(`${prefix}${padding}${suffix}`, {
    label: "x".repeat(512)
  })
  assert.ok(Buffer.byteLength(oversized.views.small) < 65536)
  assert.throws(() => validateWidget(oversized), /exceeds 65536 bytes/)
  assert.throws(() => renderWidget(oversized, "small"), /exceeds 65536 bytes/)
})

test("placeholders formed by XML character references are substituted", () => {
  const encoded = smallWidget(textTemplateSvg("&#123;&#123;label&#125;&#125;"), { label: "Hello" })
  assert.equal(validateWidget(encoded), encoded)
  assert.equal(renderWidget(encoded, "small"), literalTextPng("Hello"))

  const partiallyEncoded = smallWidget(textTemplateSvg("{{ti&#116;le}}"), {
    title: "Hello"
  })
  assert.equal(validateWidget(partiallyEncoded), partiallyEncoded)
  assert.equal(renderWidget(partiallyEncoded, "small"), literalTextPng("Hello"))
})

test("minimal substitution does not inflate unrelated XML toward the 64 KiB limit", () => {
  const makeNearLimitSvg = (withPlaceholder) => {
    const prefix = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">${
      withPlaceholder ? `<text x="12" y="80" ${FONT} font-size="12">{{label}}</text>` : ""
    }`
    const suffix = "</svg>"
    const rects = "<rect/>".repeat(398)
    const base = `${prefix}${rects}${suffix}`
    const padding = " ".repeat(65300 - Buffer.byteLength(base))
    return `${prefix}${rects}${padding}${suffix}`
  }

  const plainSvg = makeNearLimitSvg(false)
  assert.equal(Buffer.byteLength(plainSvg), 65300)
  const plain = smallWidget(plainSvg)
  assert.equal(validateWidget(plain), plain)
  assert.equal(pngInfo(renderWidget(plain, "small")).width, 320)

  const boundSvg = makeNearLimitSvg(true)
  assert.equal(Buffer.byteLength(boundSvg), 65300)
  const bound = smallWidget(boundSvg, { label: "Hi" })
  assert.equal(validateWidget(bound), bound)
  assert.equal(pngInfo(renderWidget(bound, "small")).width, 320)
  assert.throws(
    () => renderWidget(bound, "small", { label: "x".repeat(512) }),
    /exceeds 65536 bytes/
  )

  const entityText = `<text x="12" y="80" ${FONT} font-size="12">{{label}}${"&#39;".repeat(1000)}</text>`
  const entityPrefix = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">'
  const entitySuffix = "</svg>"
  const entityBase = `${entityPrefix}${entityText}${entitySuffix}`
  const entitySvg = `${entityPrefix}${entityText}${" ".repeat(65300 - Buffer.byteLength(entityBase))}${entitySuffix}`
  assert.equal(Buffer.byteLength(entitySvg), 65300)
  const entityBound = smallWidget(entitySvg, { label: "Hi" })
  assert.equal(validateWidget(entityBound), entityBound)
  assert.equal(pngInfo(renderWidget(entityBound, "small")).width, 320)

  const encodedText = `<text x="12" y="80" ${FONT} font-size="12">&#123;&#123;label&#125;&#125;${"&#39;".repeat(1000)}</text>`
  const encodedBase = `${entityPrefix}${encodedText}${entitySuffix}`
  const encodedSvg = `${entityPrefix}${encodedText}${" ".repeat(65300 - Buffer.byteLength(encodedBase))}${entitySuffix}`
  assert.equal(Buffer.byteLength(encodedSvg), 65300)
  const encodedBound = smallWidget(encodedSvg, { label: "Hi" })
  assert.equal(validateWidget(encodedBound), encodedBound)
  assert.equal(pngInfo(renderWidget(encodedBound, "small")).width, 320)
  assert.equal(pngInfo(renderWidget(encodedBound, "small", { label: "Yo" })).width, 320)
})

function assertEncodedTextMapping(suffix, xmlVersion = null) {
  const widget = smallWidget(
    textTemplateSvg(`&#123;&#123;label&#125;&#125;${suffix}`, xmlVersion),
    {
      label: "Hi"
    }
  )
  assert.equal(validateWidget(widget), widget)
  const png = renderWidget(widget, "small")
  assert.equal(pngInfo(png).width, 320)
  assert.equal(png, literalTextPng(`Hi${suffix}`, xmlVersion))
}

test("XML 1.0 preserves NEL, LS and CR+NEL", () => {
  for (const xmlVersion of [null, "1.0"]) {
    assertEncodedTextMapping("\u0085tail", xmlVersion)
    assertEncodedTextMapping("\u2028tail", xmlVersion)
    assertEncodedTextMapping("\r\u0085tail", xmlVersion)
  }
})

test("XML 1.0 normalizes CRLF and CR", () => {
  for (const xmlVersion of [null, "1.0"]) {
    assertEncodedTextMapping("\r\ntail", xmlVersion)
    assertEncodedTextMapping("\rtail", xmlVersion)
    assertEncodedTextMapping("\r\u2028tail", xmlVersion)
  }
})

test("XML 1.1 normalizes NEL and LS", () => {
  assertEncodedTextMapping("\u0085tail", "1.1")
  assertEncodedTextMapping("\u2028tail", "1.1")
})

test("XML 1.1 normalizes CR+NEL, CRLF and CR", () => {
  assertEncodedTextMapping("\r\u0085tail", "1.1")
  assertEncodedTextMapping("\r\ntail", "1.1")
  assertEncodedTextMapping("\rtail", "1.1")
  assertEncodedTextMapping("\r\u2028tail", "1.1")
})

test("XML 1.1 binds literal placeholder beside normalized NEL", () => {
  const widget = smallWidget(textTemplateSvg("{{label}}\u0085tail", "1.1"), {
    label: "Hi"
  })
  assert.equal(validateWidget(widget), widget)
  assert.equal(renderWidget(widget, "small"), literalTextPng("Hi\u0085tail", "1.1"))
})

test("defaults and override values share the Unicode length limit", () => {
  const longEmoji = "😀".repeat(512)
  const widget = textTemplateWidget({ label: longEmoji })
  assert.equal(validateWidget(widget), widget)
  const base = renderWidget(widget, "small")
  assert.equal(pngInfo(base).width, 320)
  assert.equal(renderWidget(widget, "small", { label: longEmoji }), base)
  assert.throws(() => renderWidget(widget, "small", { label: "😀".repeat(513) }), /exceeds 512/)
  const tooLongDefault = textTemplateWidget({ label: "😀".repeat(513) })
  assert.throws(() => validateWidget(tooLongDefault), /Invalid widget structure/)
})

test("renderWidget rasterizes at 2x and crops to canvas bounds", () => {
  const bleed = smallWidget(
    makeSvg(160, 160, '<rect x="-4" y="-4" width="168" height="168" fill="#ff0000"/>')
  )
  const trimmed = decodePng(renderWidget(bleed, "small"))
  assert.equal(trimmed.width, 320)
  assert.equal(trimmed.height, 320)
  assert.deepEqual(pixelAt(trimmed, 0, 0), [255, 0, 0, 255])
  assert.deepEqual(pixelAt(trimmed, 319, 319), [255, 0, 0, 255])

  const emptyPng = renderWidget(smallWidget(makeSvg(160, 160)), "small")
  const outsidePng = renderWidget(
    smallWidget(
      makeSvg(
        160,
        160,
        '<rect x="-60" y="-60" width="20" height="20" fill="#ff0000"/><rect x="200" y="200" width="20" height="20" fill="#00ff00"/>'
      )
    ),
    "small"
  )
  assert.equal(outsidePng, emptyPng)
  const blank = decodePng(outsidePng)
  assert.deepEqual(pixelAt(blank, 0, 0), [0, 0, 0, 0])
  assert.deepEqual(pixelAt(blank, 319, 319), [0, 0, 0, 0])

  const scaled = decodePng(
    renderWidget(
      smallWidget(makeSvg(160, 160, '<rect x="0" y="0" width="1" height="1" fill="#ff0000"/>')),
      "small"
    )
  )
  assert.deepEqual(pixelAt(scaled, 0, 0), [255, 0, 0, 255])
  assert.deepEqual(pixelAt(scaled, 1, 1), [255, 0, 0, 255])
  assert.deepEqual(pixelAt(scaled, 2, 0), [0, 0, 0, 0])
})

test("validateWidget rejects invalid widget structure", () => {
  const svg = makeSvg(160, 160)
  const base = () => makeWidget({ small: svg })
  const cases = [
    [null, /plain object/],
    [[], /plain object/],
    [{}, /Invalid widget structure/],
    [{ ...base(), protocol: 2 }, /Invalid widget structure/],
    [{ ...base(), extra: true }, /Invalid widget structure/],
    [{ ...base(), id: "bad id" }, /Invalid widget structure/],
    [{ ...base(), id: "a".repeat(65) }, /Invalid widget structure/],
    [{ ...base(), id: "bad/id" }, /Invalid widget structure/],
    [{ ...base(), name: "" }, /Invalid widget structure/],
    [{ ...base(), views: {} }, /Invalid widget structure/],
    [{ ...base(), views: { tiny: svg } }, /Invalid widget structure/],
    [{ ...base(), views: { small: 42 } }, /Invalid widget structure/],
    [{ ...base(), views: { small: "" } }, /Invalid widget structure/],
    [{ ...base(), defaults: [] }, /Invalid widget structure/],
    [{ ...base(), defaults: { label: 1 } }, /Invalid widget structure/],
    [{ ...base(), defaults: { "1bad": "x" } }, /Invalid widget structure/],
    [{ protocol: 1, id: "id", name: "名", views: { small: svg } }, /Invalid widget structure/]
  ]
  for (const [widget, pattern] of cases) {
    assert.throws(() => validateWidget(widget), pattern)
  }
})

test("validateWidget rejects unsafe or malformed SVG", () => {
  const svg = (body) => makeSvg(160, 160, body)
  const cases = [
    ["malformed xml", smallWidget("<svg")],
    ["wrong root", smallWidget('<div xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"/>')],
    ["missing xmlns", smallWidget('<svg viewBox="0 0 160 160"/>')],
    ["wrong xmlns", smallWidget('<svg xmlns="http://example.com/svg" viewBox="0 0 160 160"/>')],
    [
      "wrong viewBox",
      smallWidget('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 161 160"/>')
    ],
    ["missing viewBox", smallWidget('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    [
      "viewBox of another family",
      smallWidget('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"/>')
    ],
    [
      "root width mismatch",
      smallWidget('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="344"/>')
    ],
    [
      "nested svg",
      smallWidget(svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>'))
    ],
    ["script", smallWidget(svg("<script>alert(1)</script>"))],
    [
      "event attribute",
      smallWidget(svg('<rect x="1" y="1" width="8" height="8" onclick="alert(1)"/>'))
    ],
    ["foreignObject", smallWidget(svg('<foreignObject width="10" height="10"/>'))],
    [
      "external image",
      smallWidget(
        svg('<image href="https://example.com/a.png" x="0" y="0" width="10" height="10"/>')
      )
    ],
    ["use element", smallWidget(svg('<use href="#a"/>'))],
    ["link element", smallWidget(svg('<a href="https://example.com">x</a>'))],
    [
      "external url",
      smallWidget(
        svg('<rect x="0" y="0" width="10" height="10" fill="url(https://example.com/a.svg#x)"/>')
      )
    ],
    [
      "data scheme",
      smallWidget(svg('<rect x="0" y="0" width="10" height="10" fill="data:image/png;base64,AA"/>'))
    ],
    [
      "javascript scheme",
      smallWidget(svg('<rect x="0" y="0" width="10" height="10" fill="javascript:alert(1)"/>'))
    ],
    ["style element", smallWidget(svg("<style>rect{fill:red}</style>"))],
    [
      "style attribute",
      smallWidget(svg('<rect x="0" y="0" width="1" height="1" style="fill:red"/>'))
    ],
    ["class attribute", smallWidget(svg('<rect x="0" y="0" width="1" height="1" class="x"/>'))],
    [
      "xlink attribute",
      smallWidget(svg('<rect x="0" y="0" width="1" height="1" xlink:href="#a"/>'))
    ],
    [
      "doctype entity",
      smallWidget(
        '<!DOCTYPE svg [<!ENTITY x "boom">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><text x="1" y="1">&x;</text></svg>'
      )
    ],
    ["cdata", smallWidget(svg('<text x="1" y="1"><![CDATA[hi]]></text>'))],
    ["comment", smallWidget(svg("<!-- hidden -->"))],
    [
      "processing instruction",
      smallWidget(
        '<?xml-stylesheet type="text/css" href="https://example.com/a.css"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"/>'
      )
    ],
    ["filter element", smallWidget(svg("<filter/>"))],
    ["text inside rect", smallWidget(svg('<rect x="0" y="0" width="10" height="10">hi</rect>'))],
    [
      "unresolved url id",
      smallWidget(svg('<rect x="0" y="0" width="10" height="10" fill="url(#missing)"/>'))
    ],
    [
      "duplicate id",
      smallWidget(svg('<defs><linearGradient id="a"/><linearGradient id="a"/></defs>'))
    ],
    [
      "svg too large",
      smallWidget(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">${" ".repeat(70000)}</svg>`
      )
    ],
    ["too many elements", smallWidget(svg('<rect x="0" y="0" width="1" height="1"/>'.repeat(401)))],
    ["too deep", smallWidget(svg(`${"<g>".repeat(24)}${"</g>".repeat(24)}`))],
    ["undeclared placeholder", smallWidget(svg(`<text x="1" y="1" ${FONT}>{{missing}}</text>`))],
    [
      "malformed placeholder",
      smallWidget(svg(`<text x="1" y="1" ${FONT}>{{label</text>`), {
        label: "x"
      })
    ],
    [
      "stray placeholder close",
      smallWidget(svg(`<text x="1" y="1" ${FONT}>label}}</text>`), {
        label: "x"
      })
    ],
    [
      "placeholder in attribute",
      smallWidget(svg('<rect x="{{label}}" y="0" width="1" height="1"/>'), { label: "x" })
    ],
    ["placeholder in title", smallWidget(svg("<title>{{label}}</title>"), { label: "x" })]
  ]
  for (const [name, widget] of cases) {
    assert.throws(() => validateWidget(widget), /Invalid (widget|SVG)/, name)
  }
})

test("extraLarge renders a 1424x720 canvas with its own composition", () => {
  const extraLargeSvg = makeSvg(
    712,
    360,
    `<rect x="-4" y="-4" width="720" height="368" fill="#123456"/><text x="24" y="60" ${FONT} font-size="40">{{label}}</text>`
  )
  const widget = makeWidget({ extraLarge: extraLargeSvg }, { label: "横向" })
  assert.equal(validateWidget(widget), widget)
  const info = pngInfo(renderWidget(widget, "extraLarge"))
  assert.equal(info.width, 1424)
  assert.equal(info.height, 720)
  const wrongViewBox = makeWidget(
    { extraLarge: extraLargeSvg.replace('viewBox="0 0 712 360"', 'viewBox="0 0 344 360"') },
    { label: "横向" }
  )
  assert.throws(() => renderWidget(wrongViewBox, "extraLarge"), /viewBox must be/)
  const unknownFamily = { ...widget, views: { tiny: extraLargeSvg } }
  assert.throws(() => validateWidget(unknownFamily), /Invalid widget structure|unsupported family/)
})

test("extraLargePortrait renders 720x1424 for portrait-only, mixed and legacy packages", () => {
  const portraitSvg = makeSvg(
    360,
    712,
    `<rect x="-4" y="-4" width="368" height="720" fill="#123456"/><text x="24" y="120" ${FONT} font-size="40">{{label}}</text>`
  )
  const widget = makeWidget({ extraLargePortrait: portraitSvg }, { label: "ASCII-A" })
  assert.equal(validateWidget(widget), widget)
  const portraitA = renderWidget(widget, "extraLargePortrait")
  const portraitInfo = pngInfo(portraitA)
  assert.equal(portraitInfo.width, 720)
  assert.equal(portraitInfo.height, 1424)
  assert.notEqual(renderWidget(widget, "extraLargePortrait", { label: "ASCII-B" }), portraitA)
  assert.equal(renderWidget(widget, "extraLargePortrait", { label: "ASCII-A" }), portraitA)
  assert.equal(renderWidget(widget, "extraLargePortrait", {}), portraitA)
  assert.throws(() => renderWidget(widget, "extraLarge"), /Invalid view/)
  assert.throws(() => renderWidget(widget, "small"), /Invalid view/)

  const mixed = makeWidget(
    {
      small: makeSvg(160, 160),
      medium: makeSvg(344, 160),
      large: makeSvg(344, 360),
      extraLargePortrait: portraitSvg,
      extraLarge: makeSvg(712, 360)
    },
    { label: "ASCII-MIX" }
  )
  assert.equal(validateWidget(mixed), mixed)
  const mixedInfo = pngInfo(renderWidget(mixed, "extraLargePortrait"))
  assert.equal(mixedInfo.width, 720)
  assert.equal(mixedInfo.height, 1424)
  const legacyThree = makeWidget(
    { small: makeSvg(160, 160), medium: makeSvg(344, 160), large: makeSvg(344, 360) },
    { label: "legacy" }
  )
  const legacyFour = makeWidget(
    {
      small: makeSvg(160, 160),
      medium: makeSvg(344, 160),
      large: makeSvg(344, 360),
      extraLarge: makeSvg(712, 360)
    },
    { label: "legacy-wide" }
  )
  assert.equal(validateWidget(legacyThree), legacyThree)
  assert.equal(validateWidget(legacyFour), legacyFour)
  assert.equal(pngInfo(renderWidget(legacyFour, "extraLarge")).width, 1424)
  assert.throws(() => validateWidget({ ...widget, views: { portrait: portraitSvg } }), /Invalid/)

  const wrongViewBox = makeWidget(
    {
      extraLargePortrait: portraitSvg.replace('viewBox="0 0 360 712"', 'viewBox="0 0 712 360"')
    },
    { label: "ASCII-BAD" }
  )
  assert.throws(() => renderWidget(wrongViewBox, "extraLargePortrait"), /viewBox must be/)
  const unknownPortrait = {
    ...widget,
    views: { extraLargePortrait: portraitSvg, extraLargePortrait2: portraitSvg }
  }
  assert.throws(() => validateWidget(unknownPortrait), /Invalid widget structure/)
  const unknownPortraitOnly = { ...widget, views: { extraLargePortrait2: portraitSvg } }
  assert.throws(() => validateWidget(unknownPortraitOnly), /Invalid widget structure/)
})

test("renderWidget rejects undeclared views and invalid params", () => {
  const widget = smallWidget(
    makeSvg(160, 160, `<text x="12" y="80" ${FONT} font-size="12">{{label}}</text>`),
    { label: "OK" }
  )
  assert.throws(() => renderWidget(widget, "large"), /Invalid view/)
  assert.throws(() => renderWidget(widget, "tiny"), /Invalid view/)
  assert.throws(() => renderWidget(widget, null), /Invalid view/)
  assert.throws(() => renderWidget(widget, "small", null), /Invalid params/)
  assert.throws(() => renderWidget(widget, "small", []), /Invalid params/)
  assert.throws(
    () => renderWidget(widget, "small", Object.create({ label: "x" })),
    /Invalid params/
  )
  assert.throws(() => renderWidget(widget, "small", { unknown: "x" }), /unknown parameter/)
  assert.throws(() => renderWidget(widget, "small", { label: 123 }), /must be a string/)
  assert.throws(() => renderWidget(widget, "small", { label: "x".repeat(513) }), /exceeds 512/)
  assert.throws(() => renderWidget(widget, "small", { label: "\u0000" }), /Invalid SVG/)
  assert.throws(
    () => renderWidget({ ...widget, views: { small: "not svg" } }, "small"),
    /Invalid SVG/
  )
  assert.equal(pngInfo(renderWidget(widget, "small", {})).width, 320)
})
