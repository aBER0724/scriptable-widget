import { readFileSync } from "node:fs"
import Ajv from "ajv"
import { SaxesParser } from "saxes"
import { Resvg } from "@resvg/resvg-js"

export const CANVAS_SIZES = Object.freeze({
  small: Object.freeze({ width: 160, height: 160 }),
  medium: Object.freeze({ width: 344, height: 160 }),
  large: Object.freeze({ width: 344, height: 360 }),
  extraLargePortrait: Object.freeze({ width: 360, height: 712 }),
  extraLarge: Object.freeze({ width: 712, height: 360 })
})

const MAX_SVG_BYTES = 64 * 1024
const MAX_ELEMENTS = 400
const MAX_DEPTH = 24
const MAX_ATTRIBUTES_PER_ELEMENT = 32
const MAX_TOTAL_ATTRIBUTES = 1200
const MAX_PARAM_VALUE_LENGTH = 512

const SVG_NAMESPACE = "http://www.w3.org/2000/svg"
const PARAM_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const URL_FUNCTION_PATTERN = /url\s*\(/gi

const ALLOWED_ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask"
])

const ROOT_ATTRIBUTES = new Set(["xmlns", "viewBox", "width", "height"])

const ALLOWED_ATTRIBUTES = new Set([
  "id",
  "transform",
  "opacity",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "paint-order",
  "vector-effect",
  "color",
  "display",
  "visibility",
  "d",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "width",
  "height",
  "points",
  "pathLength",
  "dx",
  "dy",
  "rotate",
  "textLength",
  "lengthAdjust",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "font-stretch",
  "letter-spacing",
  "word-spacing",
  "text-anchor",
  "text-decoration",
  "dominant-baseline",
  "alignment-baseline",
  "baseline-shift",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "fx",
  "fy",
  "fr",
  "offset",
  "stop-color",
  "stop-opacity",
  "clip-path",
  "clip-rule",
  "clipPathUnits",
  "mask",
  "maskUnits",
  "maskContentUnits"
])

const XML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;"
}

const schema = JSON.parse(readFileSync(new URL("./widget.schema.json", import.meta.url), "utf8"))
const ajv = new Ajv({ allErrors: true, strict: true })
const validateSchema = ajv.compile(schema)

function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function escapeXmlText(value) {
  return value.replace(/[&<>"']/g, (character) => XML_ESCAPES[character])
}

function unicodeLength(value) {
  return Array.from(value).length
}

function placeholderValue(values, key) {
  if (!Object.hasOwn(values, key)) {
    fail(`missing value for placeholder: ${key}`)
  }
  return values[key]
}

function decodedRawBoundaries(raw, decoded, xml11) {
  const boundaries = new Array(decoded.length + 1).fill(-1)
  let rawIndex = 0
  let decodedIndex = 0
  boundaries[0] = 0
  while (rawIndex < raw.length) {
    const code = raw.charCodeAt(rawIndex)
    if (code === 0x26) {
      const end = raw.indexOf(";", rawIndex + 1)
      if (end === -1) fail("cannot map text entity without terminator")
      const entity = raw.slice(rawIndex + 1, end)
      let decodedChar
      if (entity === "amp") decodedChar = "&"
      else if (entity === "lt") decodedChar = "<"
      else if (entity === "gt") decodedChar = ">"
      else if (entity === "quot") decodedChar = '"'
      else if (entity === "apos") decodedChar = "'"
      else if (entity.startsWith("#x") || entity.startsWith("#X")) {
        if (!/^[0-9A-Fa-f]+$/.test(entity.slice(2))) fail(`cannot map text entity: &${entity};`)
        decodedChar = String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
      } else if (entity.startsWith("#")) {
        if (!/^[0-9]+$/.test(entity.slice(1))) fail(`cannot map text entity: &${entity};`)
        decodedChar = String.fromCodePoint(Number.parseInt(entity.slice(1), 10))
      } else {
        fail(`cannot map text entity: &${entity};`)
      }
      if (decodedIndex + decodedChar.length > decoded.length) {
        fail("text entity mapping mismatch")
      }
      if (decoded.slice(decodedIndex, decodedIndex + decodedChar.length) !== decodedChar) {
        fail(`text entity mapping mismatch at &${entity};`)
      }
      boundaries[decodedIndex] = rawIndex
      decodedIndex += decodedChar.length
      rawIndex = end + 1
      boundaries[decodedIndex] = rawIndex
      continue
    }
    if (code === 0x0d) {
      const nextCode = raw.charCodeAt(rawIndex + 1)
      const rawLength = nextCode === 0x0a || (xml11 && nextCode === 0x85) ? 2 : 1
      if (decodedIndex >= decoded.length || decoded[decodedIndex] !== "\n") {
        fail("line ending mapping mismatch")
      }
      boundaries[decodedIndex] = rawIndex
      decodedIndex += 1
      rawIndex += rawLength
      boundaries[decodedIndex] = rawIndex
      continue
    }
    if (xml11 && (code === 0x85 || code === 0x2028)) {
      if (decodedIndex >= decoded.length || decoded[decodedIndex] !== "\n") {
        fail("line ending mapping mismatch")
      }
      boundaries[decodedIndex] = rawIndex
      decodedIndex += 1
      rawIndex += 1
      boundaries[decodedIndex] = rawIndex
      continue
    }
    if (decodedIndex >= decoded.length || decoded.charCodeAt(decodedIndex) !== code) {
      fail("cannot map text node bytes to decoded text")
    }
    boundaries[decodedIndex] = rawIndex
    decodedIndex += 1
    rawIndex += 1
    boundaries[decodedIndex] = rawIndex
  }
  if (decodedIndex !== decoded.length) {
    fail("cannot map text node bytes to decoded text")
  }
  return boundaries
}

function substituteTextNode(raw, decoded, values, xml11) {
  const matches = Array.from(decoded.matchAll(/\{\{([A-Za-z][A-Za-z0-9_]{0,63})\}\}/g))
  if (matches.length === 0) return raw
  const boundaries = decodedRawBoundaries(raw, decoded, xml11)
  const parts = []
  let cursor = 0
  for (const match of matches) {
    const start = boundaries[match.index]
    const end = boundaries[match.index + match[0].length]
    if (start < cursor || end < start) {
      fail("cannot map placeholder to text node bytes")
    }
    parts.push(raw.slice(cursor, start), escapeXmlText(placeholderValue(values, match[1])))
    cursor = end
  }
  parts.push(raw.slice(cursor))
  return parts.join("")
}

function normalizeXmlLineEndings(svg, xml11) {
  return xml11
    ? svg.replace(/\r\n|\r\u0085|\r|\u0085|\u2028/g, "\n")
    : svg.replace(/\r\n|\r/g, "\n")
}

function fail(message) {
  throw new Error(`Invalid SVG: ${message}`)
}

function validatePlaceholders(text, defaults) {
  let cursor = 0
  while (cursor < text.length) {
    const open = text.indexOf("{{", cursor)
    const close = text.indexOf("}}", cursor)
    if (open === -1 && close === -1) return
    if (open === -1 || close === -1 || close < open) {
      fail("malformed placeholder in text")
    }
    const key = text.slice(open + 2, close)
    if (!PARAM_KEY_PATTERN.test(key)) {
      fail(`invalid placeholder key: {{${key}}}`)
    }
    if (!Object.hasOwn(defaults, key)) {
      fail(`placeholder references undeclared parameter: ${key}`)
    }
    cursor = close + 2
  }
}

function validateAttributeValue(elementName, attributeName, value, ids, refs) {
  if (value.includes("{{") || value.includes("}}")) {
    fail(`placeholders are not allowed in attribute ${attributeName} on <${elementName}>`)
  }
  if (value.includes(":")) {
    fail(`URI schemes are not allowed in attribute ${attributeName} on <${elementName}>`)
  }
  URL_FUNCTION_PATTERN.lastIndex = 0
  let match = URL_FUNCTION_PATTERN.exec(value)
  while (match !== null) {
    let index = URL_FUNCTION_PATTERN.lastIndex
    while (index < value.length && /\s/.test(value[index])) index++
    let reference
    if (value[index] === "'" || value[index] === '"') {
      const quote = value[index]
      const end = value.indexOf(quote, index + 1)
      if (end === -1) fail(`unterminated url() in attribute ${attributeName}`)
      reference = value.slice(index + 1, end)
      index = end + 1
      while (index < value.length && /\s/.test(value[index])) index++
      if (value[index] !== ")") fail(`malformed url() in attribute ${attributeName}`)
    } else {
      const end = value.indexOf(")", index)
      if (end === -1) fail(`unterminated url() in attribute ${attributeName}`)
      reference = value.slice(index, end).trim()
    }
    if (!reference.startsWith("#") || !ID_PATTERN.test(reference.slice(1))) {
      fail(`url() must reference a local id: ${reference}`)
    }
    refs.push(reference.slice(1))
    URL_FUNCTION_PATTERN.lastIndex = index + 1
    match = URL_FUNCTION_PATTERN.exec(value)
  }
  if (attributeName === "id") {
    if (!ID_PATTERN.test(value)) fail(`invalid id: ${value}`)
    if (ids.has(value)) fail(`duplicate id: ${value}`)
    ids.add(value)
  }
}

function validateSvg(svg, sizes, defaults, { checkPlaceholders, substitute = null }) {
  if (typeof svg !== "string" || svg.length === 0) {
    fail("SVG must be a non-empty string")
  }
  if (new TextEncoder().encode(svg).length > MAX_SVG_BYTES) {
    fail(`SVG exceeds ${MAX_SVG_BYTES} bytes`)
  }

  const expectedViewBox = `0 0 ${sizes.width} ${sizes.height}`
  const parser = new SaxesParser({ position: true })
  const stack = []
  const ids = new Set()
  const refs = []
  const replacements = []
  let lastMarkupEnd = 0
  let elementCount = 0
  let attributeCount = 0
  let rootClosed = false
  let xml11 = false

  parser.on("xmldecl", (declaration) => {
    xml11 = declaration.version !== "1.0"
  })
  parser.on("error", (error) => fail(error.message))
  parser.on("doctype", () => fail("DOCTYPE is not allowed"))
  parser.on("comment", () => fail("comments are not allowed"))
  parser.on("processinginstruction", () => fail("processing instructions are not allowed"))
  parser.on("cdata", () => fail("CDATA is not allowed"))

  parser.on("opentag", (tag) => {
    if (rootClosed) fail("only one root element is allowed")
    elementCount += 1
    if (elementCount > MAX_ELEMENTS) fail(`element count exceeds ${MAX_ELEMENTS}`)
    if (stack.length >= MAX_DEPTH) fail(`nesting depth exceeds ${MAX_DEPTH}`)
    const name = tag.name
    if (name.includes(":")) fail(`prefixed element is not allowed: ${name}`)
    if (!ALLOWED_ELEMENTS.has(name)) fail(`element is not allowed: ${name}`)
    if (name === "svg" && stack.length > 0) fail("nested svg is not allowed")
    if (name === "tspan" && !stack.includes("text")) fail("tspan must be inside text")
    if (
      name === "stop" &&
      stack[stack.length - 1] !== "linearGradient" &&
      stack[stack.length - 1] !== "radialGradient"
    ) {
      fail("stop must be inside a gradient")
    }

    const entries = Object.entries(tag.attributes)
    if (stack.length === 0 && name !== "svg") fail("root element must be svg")
    if (entries.length > MAX_ATTRIBUTES_PER_ELEMENT) {
      fail(`attribute count on <${name}> exceeds ${MAX_ATTRIBUTES_PER_ELEMENT}`)
    }
    attributeCount += entries.length
    if (attributeCount > MAX_TOTAL_ATTRIBUTES) {
      fail(`total attribute count exceeds ${MAX_TOTAL_ATTRIBUTES}`)
    }

    if (stack.length === 0) {
      if (tag.attributes.xmlns !== SVG_NAMESPACE) {
        fail(`root svg must declare xmlns="${SVG_NAMESPACE}"`)
      }
      if (tag.attributes.viewBox !== expectedViewBox) {
        fail(`viewBox must be "${expectedViewBox}"`)
      }
      for (const [attributeName, value] of entries) {
        if (!ROOT_ATTRIBUTES.has(attributeName)) {
          fail(`attribute is not allowed on root svg: ${attributeName}`)
        }
        if (attributeName === "width" && value !== String(sizes.width)) {
          fail(`root width must be "${sizes.width}"`)
        }
        if (attributeName === "height" && value !== String(sizes.height)) {
          fail(`root height must be "${sizes.height}"`)
        }
      }
    } else {
      for (const [attributeName, value] of entries) {
        if (attributeName.includes(":")) {
          fail(`prefixed attribute is not allowed: ${attributeName}`)
        }
        if (attributeName.startsWith("on")) {
          fail(`event attribute is not allowed: ${attributeName}`)
        }
        if (attributeName === "xmlns" || attributeName === "viewBox") {
          fail(`attribute is only allowed on root svg: ${attributeName}`)
        }
        if (!ALLOWED_ATTRIBUTES.has(attributeName)) {
          fail(`attribute is not allowed on <${name}>: ${attributeName}`)
        }
        validateAttributeValue(name, attributeName, value, ids, refs)
      }
    }

    lastMarkupEnd = parser.position
    stack.push(name)
  })

  parser.on("text", (text) => {
    if (text.length === 0) return
    const current = stack[stack.length - 1]
    const insideText = stack.includes("text")
    if (insideText) {
      if (current !== "text" && current !== "tspan") {
        if (text.trim() !== "") fail(`text is not allowed directly inside <${current}>`)
        return
      }
      if (checkPlaceholders) validatePlaceholders(text, defaults)
      if (substitute !== null && text.includes("{{")) {
        const end = parser.position - 1
        if (lastMarkupEnd > end || svg[end] !== "<") {
          fail("cannot locate text node for substitution")
        }
        replacements.push({
          start: lastMarkupEnd,
          end,
          text: substituteTextNode(svg.slice(lastMarkupEnd, end), text, substitute, xml11)
        })
      }
      return
    }
    if (current === "title" || current === "desc") {
      if (checkPlaceholders && (text.includes("{{") || text.includes("}}"))) {
        fail(`placeholders are only allowed in <text> or <tspan>`)
      }
      return
    }
    if (text.trim() !== "") {
      fail(`text content is not allowed inside <${current ?? "svg"}>`)
    }
  })

  parser.on("closetag", () => {
    stack.pop()
    lastMarkupEnd = parser.position
    if (stack.length === 0) rootClosed = true
  })

  try {
    parser.write(svg).close()
  } catch (error) {
    if (error.message.startsWith("Invalid SVG:")) throw error
    fail(error.message)
  }

  if (elementCount === 0 || !rootClosed) fail("SVG must contain one root svg element")
  for (const reference of refs) {
    if (!ids.has(reference)) fail(`url() references unknown id: ${reference}`)
  }
  if (substitute === null) return { xml11 }
  let rendered = ""
  let cursor = 0
  for (const replacement of replacements) {
    if (replacement.start < cursor) fail("overlapping substituted text nodes")
    rendered += svg.slice(cursor, replacement.start) + replacement.text
    cursor = replacement.end
  }
  return { rendered: rendered + svg.slice(cursor), xml11 }
}

export function validateWidget(widget) {
  if (!isPlainObject(widget)) {
    throw new Error("Invalid widget: expected a plain object")
  }
  if (!validateSchema(widget)) {
    const details = validateSchema.errors
      .map((error) => `${error.instancePath || "/"} ${error.message}`)
      .join("; ")
    throw new Error(`Invalid widget structure: ${details}`)
  }
  for (const [family, svg] of Object.entries(widget.views)) {
    const sizes = CANVAS_SIZES[family]
    const { rendered: renderedDefault } = validateSvg(svg, sizes, widget.defaults, {
      checkPlaceholders: true,
      substitute: widget.defaults
    })
    validateSvg(renderedDefault, sizes, widget.defaults, {
      checkPlaceholders: false
    })
  }
  return widget
}

export function renderWidget(widget, family, params = {}) {
  validateWidget(widget)
  if (typeof family !== "string" || !Object.hasOwn(widget.views, family)) {
    throw new Error(`Invalid view: widget "${widget.id}" has no view "${String(family)}"`)
  }
  if (!isPlainObject(params)) {
    throw new Error("Invalid params: expected a plain object")
  }

  const values = Object.create(null)
  for (const key of Object.keys(widget.defaults)) {
    values[key] = widget.defaults[key]
  }
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(widget.defaults, key)) {
      throw new Error(`Invalid params: unknown parameter "${key}"`)
    }
    const value = params[key]
    if (typeof value !== "string") {
      throw new Error(`Invalid params: parameter "${key}" must be a string`)
    }
    if (unicodeLength(value) > MAX_PARAM_VALUE_LENGTH) {
      throw new Error(
        `Invalid params: parameter "${key}" exceeds ${MAX_PARAM_VALUE_LENGTH} characters`
      )
    }
    values[key] = value
  }

  const sizes = CANVAS_SIZES[family]
  const template = widget.views[family]
  const { rendered: svg, xml11 } = validateSvg(template, sizes, widget.defaults, {
    checkPlaceholders: true,
    substitute: values
  })
  validateSvg(svg, sizes, widget.defaults, { checkPlaceholders: false })

  const resvg = new Resvg(normalizeXmlLineEndings(svg, xml11), {
    fitTo: { mode: "width", value: sizes.width * 2 },
    font: { loadSystemFonts: true }
  })
  const rendered = resvg.render()
  if (rendered.width !== sizes.width * 2 || rendered.height !== sizes.height * 2) {
    throw new Error(`Unexpected PNG dimensions: ${rendered.width}x${rendered.height}`)
  }
  return rendered.asPng().toString("base64")
}
