import {
  getViewportTransform,
  inverseTransformPoint,
  normalizeRadialItems
} from "./radial-layout.js"

export const FAMILY_ASPECTS = Object.freeze({
  small: 160 / 160,
  medium: 344 / 160,
  large: 344 / 360,
  extraLarge: 1424 / 720,
  extraLargePortrait: 360 / 712
})

const DEFAULT_ASPECT = FAMILY_ASPECTS.medium
const MIN_ROW_HEIGHT = 40
const MAX_ROW_HEIGHT = 108
const CENTER_SCALE = 1.15
const NEIGHBOUR_HINT = 44

export function familyAspect(family) {
  return FAMILY_ASPECTS[family] ?? DEFAULT_ASPECT
}

export function bentoOptionsFor(viewportSize, aspects = [], options = {}) {
  const { width, height } = normalizeViewportSize(viewportSize)
  const gap = options.gap === undefined ? 6 : options.gap
  if (!isFiniteNumber(gap) || gap <= 0) {
    throw new RangeError("gap must be a positive finite number")
  }
  const list = Array.isArray(aspects) && aspects.length > 0 ? aspects : [DEFAULT_ASPECT]
  const centerAspect = isFiniteNumber(list[0]) && list[0] > 0 ? list[0] : DEFAULT_ASPECT
  const availableWidth = width - 2 * (NEIGHBOUR_HINT + gap)
  const widthBound = availableWidth / (CENTER_SCALE * centerAspect)
  const heightBound = (height - 3 * gap) / 4
  const rowHeight = Math.floor(
    Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, Math.min(widthBound, heightBound)))
  )
  return { gap, rowHeight, centerScale: CENTER_SCALE }
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value)
}

function normalizeViewportSize(viewportSize) {
  if (
    viewportSize === null ||
    typeof viewportSize !== "object" ||
    !isFiniteNumber(viewportSize.width) ||
    !isFiniteNumber(viewportSize.height) ||
    viewportSize.width <= 0 ||
    viewportSize.height <= 0
  ) {
    throw new RangeError("viewportSize must have positive finite width and height")
  }
  return { width: viewportSize.width, height: viewportSize.height }
}

function normalizeCanvasRect(rect) {
  if (
    rect === null ||
    typeof rect !== "object" ||
    !isFiniteNumber(rect.x) ||
    !isFiniteNumber(rect.y) ||
    !isFiniteNumber(rect.width) ||
    !isFiniteNumber(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    throw new RangeError("viewport rect must have finite x, y and positive width and height")
  }
  return rect
}

function normalizePlan(plan) {
  if (plan === null || typeof plan !== "object" || Array.isArray(plan)) {
    throw new RangeError("plan must be an object")
  }
  const gap = plan.gap === undefined ? 6 : plan.gap
  const rowHeight = plan.rowHeight === undefined ? 108 : plan.rowHeight
  const centerScale = plan.centerScale === undefined ? CENTER_SCALE : plan.centerScale
  if (!isFiniteNumber(gap) || gap <= 0) {
    throw new RangeError("plan gap must be a positive finite number")
  }
  if (!isFiniteNumber(rowHeight) || rowHeight <= 0) {
    throw new RangeError("plan rowHeight must be a positive finite number")
  }
  if (!isFiniteNumber(centerScale) || centerScale <= 0) {
    throw new RangeError("plan centerScale must be a positive finite number")
  }
  return { gap, rowHeight, centerScale }
}

function normalizeAspectItems(items) {
  const normalized = normalizeRadialItems(items)
  return normalized.map((id, index) => {
    const aspect = items[index].aspect
    return { id, aspect: isFiniteNumber(aspect) && aspect > 0 ? aspect : DEFAULT_ASPECT }
  })
}

export function getBentoViewportRect(viewportSize, viewportState = {}) {
  const { width, height } = normalizeViewportSize(viewportSize)
  const transform = getViewportTransform(viewportState)
  const topLeft = inverseTransformPoint({ x: 0, y: 0 }, transform)
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: width / transform.scale,
    height: height / transform.scale
  }
}

const MOD = (value, modulus) => ((value % modulus) + modulus) % modulus

export function layoutVisibleBentoItems(items, viewportRect, plan = {}) {
  const entries = normalizeAspectItems(items)
  const rect = normalizeCanvasRect(viewportRect)
  const geometry = normalizePlan(plan)
  if (entries.length === 0) return []
  const { gap, rowHeight } = geometry
  const count = entries.length
  const step = rowHeight + gap
  const rowHeightOf = (row) => (row === 0 ? rowHeight * geometry.centerScale : rowHeight)
  const rowTops = new Map([[0, -rowHeightOf(0) / 2]])
  const rowTop = (row) => {
    if (rowTops.has(row)) return rowTops.get(row)
    let known = 0
    for (let r = 0; rowTops.has(r); r += 1) known = r
    let top = rowTops.get(known)
    if (row > known) {
      for (let r = known + 1; r <= row; r += 1) {
        top = top + rowHeightOf(r - 1) + gap
        rowTops.set(r, top)
      }
    } else {
      for (let r = known - 1; r >= row; r -= 1) {
        top = top - gap - rowHeightOf(r)
        rowTops.set(r, top)
      }
    }
    return rowTops.get(row)
  }

  const visible = []
  const firstRow = Math.floor((rect.y - rowHeight) / step) - 1
  const lastRow = Math.ceil((rect.y + rect.height) / step) + 1

  const seenRows = new Set()
  for (let row = firstRow; row <= lastRow; row += 1) {
    if (seenRows.has(row)) continue
    seenRows.add(row)
    const rowH = rowHeightOf(row)
    const widths = entries.map((entry) => rowH * entry.aspect)
    const cycleWidth = widths.reduce((sum, width) => sum + width, 0) + count * gap
    const originX = row === 0 ? -widths[0] / 2 : -cycleWidth / 2
    const top = rowTop(row)
    if (top + rowH <= rect.y || top >= rect.y + rect.height) continue

    const widest = Math.max(...widths)
    const firstColumn = columnForPrefix(rect.x - widest - originX, widths, gap) - 1
    const lastColumn = columnForPrefix(rect.x + rect.width + widest - originX, widths, gap)

    for (let column = firstColumn; column <= lastColumn; column += 1) {
      const entryIndex = MOD(column, count)
      const entry = entries[entryIndex]
      const width = widths[entryIndex]
      const left = originX + prefixWidth(column, widths, gap)
      if (left + width <= rect.x || left >= rect.x + rect.width) continue
      visible.push({
        id: `b${row}:${column}:${entry.id}`,
        sourceId: entry.id,
        x: left + width / 2,
        y: top + rowH / 2,
        width,
        height: rowH,
        rotation: 0,
        ring: row === 0 && column === 0 ? 0 : 1,
        index: entryIndex
      })
    }
  }
  return visible
}

function columnForPrefix(prefix, widths, gap) {
  const count = widths.length
  const cycleWidth = widths.reduce((sum, width) => sum + width, 0) + count * gap
  const full = Math.floor(prefix / cycleWidth)
  let column = full * count
  let remainder = prefix - full * cycleWidth
  for (let index = 0; index < count; index += 1) {
    const step = widths[index] + gap
    if (remainder < step) return column
    remainder -= step
    column += 1
  }
  return column
}

function prefixWidth(column, widths, gap) {
  const count = widths.length
  const cycleWidth = widths.reduce((sum, width) => sum + width, 0) + count * gap
  const full = Math.floor(column / count)
  const remainderIndex = column - full * count
  let sum = full * cycleWidth
  for (let index = 0; index < remainderIndex; index += 1) sum += widths[index] + gap
  return sum
}
