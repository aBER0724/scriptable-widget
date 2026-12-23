import {
  getViewportTransform,
  inverseTransformPoint,
  normalizeRadialItems
} from "./radial-layout.js"

export const BENTO_OPTIONS = Object.freeze({
  smallWidth: 232,
  smallHeight: 108,
  gap: 6
})

const MACRO_COLUMNS = 3
const MACRO_ROWS = 2
const SLOTS_PER_PERIOD = 3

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

function bentoGeometry(options = BENTO_OPTIONS) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new RangeError("options must be an object")
  }
  const gap = options.gap === undefined ? BENTO_OPTIONS.gap : options.gap
  const smallWidth =
    options.smallWidth === undefined ? BENTO_OPTIONS.smallWidth : options.smallWidth
  const smallHeight =
    options.smallHeight === undefined ? BENTO_OPTIONS.smallHeight : options.smallHeight
  if (!isFiniteNumber(smallWidth) || smallWidth <= 0) {
    throw new RangeError("smallWidth must be a positive finite number")
  }
  if (!isFiniteNumber(smallHeight) || smallHeight <= 0) {
    throw new RangeError("smallHeight must be a positive finite number")
  }
  if (!isFiniteNumber(gap) || gap <= 0) {
    throw new RangeError("gap must be a positive finite number")
  }
  const macroColumn = smallWidth + gap
  const macroRow = smallHeight + gap
  const bigWidth = 2 * macroColumn - gap
  const bigHeight = 2 * macroRow - gap
  if (!Number.isFinite(bigWidth) || !Number.isFinite(bigHeight)) {
    throw new RangeError("card dimensions produce non-finite bento geometry")
  }
  const periodWidth = MACRO_COLUMNS * macroColumn
  const periodHeight = MACRO_ROWS * macroRow
  return {
    smallWidth,
    smallHeight,
    gap,
    bigWidth,
    bigHeight,
    macroColumn,
    macroRow,
    periodWidth,
    periodHeight,
    bigOffsetX: -bigWidth / 2,
    bigOffsetY: -bigHeight / 2,
    smallOffsetX: -bigWidth / 2 + 2 * macroColumn,
    smallOffsetYTop: -bigHeight / 2,
    smallOffsetYBottom: -bigHeight / 2 + macroRow
  }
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

function shellIndex(py, px, k) {
  if (py === -k) return px + k
  if (py === k) return 4 * k + (px + k)
  if (px === k) return 2 * k + 1 + (py + k - 1)
  return 6 * k + 1 + (k - 1 - py)
}

function slotsBeforeShell(k) {
  return k === 0 ? 0 : 3 * (1 + 4 * (k - 1) * k)
}

function slotOrdinal(py, px, slot) {
  const k = Math.max(Math.abs(py), Math.abs(px))
  return slotsBeforeShell(k) + shellIndex(py, px, k) * SLOTS_PER_PERIOD + slot
}

function visiblePeriodRange(origin, extent, periodSize, slotOffset, cardExtent) {
  const first = Math.ceil((origin - cardExtent - slotOffset) / periodSize)
  const last = Math.floor((origin + extent - slotOffset) / periodSize)
  return [first, last]
}

export function layoutVisibleBentoItems(items, viewport, options = BENTO_OPTIONS) {
  const sourceIds = normalizeRadialItems(items)
  const rect = normalizeCanvasRect(viewport)
  const geometry = bentoGeometry(options)
  if (sourceIds.length === 0) return []

  const visible = []
  const periods = [
    {
      slot: 0,
      offsetX: geometry.bigOffsetX,
      offsetY: geometry.bigOffsetY,
      width: geometry.bigWidth,
      height: geometry.bigHeight
    },
    {
      slot: 1,
      offsetX: geometry.smallOffsetX,
      offsetY: geometry.smallOffsetYTop,
      width: geometry.smallWidth,
      height: geometry.smallHeight
    },
    {
      slot: 2,
      offsetX: geometry.smallOffsetX,
      offsetY: geometry.smallOffsetYBottom,
      width: geometry.smallWidth,
      height: geometry.smallHeight
    }
  ]

  for (const period of periods) {
    const [pxMin, pxMax] = visiblePeriodRange(
      rect.x,
      rect.width,
      geometry.periodWidth,
      period.offsetX,
      period.width
    )
    const [pyMin, pyMax] = visiblePeriodRange(
      rect.y,
      rect.height,
      geometry.periodHeight,
      period.offsetY,
      period.height
    )
    for (let py = pyMin; py <= pyMax; py += 1) {
      for (let px = pxMin; px <= pxMax; px += 1) {
        const k = Math.max(Math.abs(py), Math.abs(px))
        const ordinal = slotOrdinal(py, px, period.slot)
        const sourceId = sourceIds[ordinal % sourceIds.length]
        const x = px * geometry.periodWidth + period.offsetX + period.width / 2
        const y = py * geometry.periodHeight + period.offsetY + period.height / 2
        visible.push({
          id: `b${py}:${px}:${period.slot}:${sourceId}`,
          sourceId,
          x,
          y,
          width: period.width,
          height: period.height,
          rotation: 0,
          ring: k,
          index: ordinal % sourceIds.length
        })
      }
    }
  }
  return visible
}
