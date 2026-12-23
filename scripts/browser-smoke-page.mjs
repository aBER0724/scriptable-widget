import assert from "node:assert/strict"
import path from "node:path"

export const click = (page, selector) =>
  page.evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    target.click()
  })()`)

export const fill = (page, selector, value) =>
  page.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    field.value = ${JSON.stringify(value)}
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })()`)

export const uploadFile = (page, selector, fileName, content) =>
  page.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    const file = new File([${JSON.stringify(content)}], ${JSON.stringify(fileName)}, {
      type: "application/json"
    })
    const transfer = new DataTransfer()
    transfer.items.add(file)
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
  })()`)

export const clickSegment = (page, family) =>
  page.evaluate(`(() => {
    const button = document.querySelector('.segment[data-family=${JSON.stringify(family)}]')
    if (!button || button.disabled) throw new Error("segment not clickable: ${family}")
    button.click()
  })()`)

export const selectChip = (page, label) =>
  page.evaluate(`(() => {
    const chip = [...document.querySelectorAll(".version-chip")].find(
      (candidate) => candidate.getAttribute("aria-label") === ${JSON.stringify(label)}
    )
    if (!chip) throw new Error("version chip not found: ${label}")
    chip.click()
  })()`)

export async function pageState(page) {
  return JSON.parse(
    await page.evaluate(`(() => {
    const image = document.getElementById("preview-image")
    const slot = document.querySelector(".slot-item")
    return JSON.stringify({
      workspaceHidden: document.getElementById("workspace").hidden,
      emptyHidden: document.getElementById("library-empty").hidden,
      emptyText: document.getElementById("library-empty").textContent.trim(),
      chips: [...document.querySelectorAll(".version-chip")].map((chip) => chip.getAttribute("aria-label")),
      draft: document.getElementById("draft-meta").innerText.replace(/[\\n]+/g, " | "),
      previewSrc: image.src,
      previewWidth: image.naturalWidth,
      previewHeight: image.naturalHeight,
      slotText: slot ? slot.innerText.replace(/[\\n]+/g, " | ") : null,
      slotNotice: document.getElementById("slot-notice").textContent.trim(),
      radialHidden: document.getElementById("radial-stage").hidden,
      radialCards: document.querySelectorAll(".radial-card").length,
      familyButtons: Object.fromEntries(
        [...document.querySelectorAll(".segment")].map((button) => [
          button.dataset.family,
          { pressed: button.getAttribute("aria-pressed") === "true", disabled: button.disabled }
        ])
      ),
      generatingHidden: document.getElementById("generate-loading").hidden,
      loadingHidden: document.getElementById("workspace-loading").hidden,
      overflow: document.documentElement.scrollWidth - window.innerWidth
    })
  })()`)
  )
}

export function stripDataUrl(src) {
  assert.match(src, /^data:image\/png;base64,/, "workbench preview must be a base64 PNG")
  return src.slice("data:image/png;base64,".length)
}

export const SLOT_NOTICE = "槽位已保存，等待手机同步。也可点按小组件同步。"

export const WIDE_ONLY_WIDGET = {
  protocol: 1,
  id: "smoke-wide-only",
  name: "冒烟横幅",
  views: {
    extraLarge:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 712 360"><rect width="712" height="360" fill="#1b2440"/><text x="28" y="70" font-family="sans-serif" font-size="44" font-weight="700" fill="#f4f7ff">{{title}}</text></svg>'
  },
  defaults: { title: "横向横幅" }
}

export const PORTRAIT_ONLY_WIDGET = {
  protocol: 1,
  id: "aa-smoke-portrait",
  name: "冒烟竖版",
  views: {
    extraLargePortrait:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 712"><rect width="360" height="712" fill="#1f4d46"/><rect x="36" y="86" width="288" height="2" fill="#f4f7ff"/><text x="40" y="182" font-family="sans-serif" font-size="48" font-weight="700" fill="#f4f7ff">{{title}}</text><rect x="40" y="612" width="280" height="60" rx="12" fill="#e7b36b"/></svg>'
  },
  defaults: { title: "竖版冒烟" }
}

export const LEGACY_THREE_WIDGET = {
  protocol: 1,
  id: "smoke-legacy-pack",
  name: "冒烟旧包",
  views: {
    small:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#234"/></svg>',
    medium:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 160"><rect width="344" height="160" fill="#345"/></svg>',
    large:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 360"><rect width="344" height="360" fill="#456"/></svg>'
  },
  defaults: { title: "旧三尺寸" }
}

const EDITOR_EXPECTATIONS = {
  small: {
    width: 320,
    height: 320,
    ratio: 1,
    safeX: 7.5,
    safeY: 7.5,
    bleedX: -2.5,
    bleedY: -2.5
  },
  large: {
    width: 688,
    height: 720,
    ratio: 344 / 360,
    safeX: 3.4884,
    safeY: 3.3333,
    bleedX: -1.1628,
    bleedY: -1.1111
  },
  extraLargePortrait: {
    width: 720,
    height: 1424,
    ratio: 360 / 712,
    safeX: 3.3333,
    safeY: 1.6854,
    bleedX: -1.1111,
    bleedY: -0.5618
  },
  extraLarge: {
    width: 1424,
    height: 720,
    ratio: 712 / 360,
    safeX: 1.6854,
    safeY: 3.3333,
    bleedX: -0.5618,
    bleedY: -1.1111
  },
  medium: {
    width: 688,
    height: 320,
    ratio: 344 / 160,
    safeX: 3.4884,
    safeY: 7.5,
    bleedX: -1.1628,
    bleedY: -2.5
  }
}

export function pngDimensions(image) {
  const bytes = Buffer.from(image, "base64")
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "image must be a PNG")
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

export const setGuides = (page, enabled) =>
  page.evaluate(`(() => {
    const input = document.getElementById("show-guides")
    if (input.checked !== ${JSON.stringify(enabled)}) input.click()
    return input.checked
  })()`)

export const scrollTo = (page, selector) =>
  page.evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    if (!target) throw new Error("scroll target missing: ${selector}")
    target.scrollIntoView({ block: "start" })
    window.scrollBy(0, -8)
  })()`)

export async function readEditorMetrics(page) {
  return JSON.parse(
    await page.evaluate(`(() => {
      const rect = (element) => {
        if (!element) return null
        const box = element.getBoundingClientRect()
        return {
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
          width: box.width,
          height: box.height
        }
      }
      const image = document.getElementById("preview-image")
      const canvas = document.getElementById("canvas-wrap")
      const stage = document.getElementById("stage-viewport")
      const segmented = document.querySelector(".segmented")
      const legend = document.getElementById("guide-legend")
      const hint = document.querySelector(".guide-hint")
      const style = getComputedStyle(canvas)
      return JSON.stringify({
        window: { width: window.innerWidth, height: window.innerHeight },
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        bodyOverflow: document.body.scrollWidth - window.innerWidth,
        stage: rect(stage),
        canvas: {
          hidden: canvas.hidden,
          className: canvas.className,
          rect: rect(canvas),
          safeX: style.getPropertyValue("--safe-x").trim(),
          safeY: style.getPropertyValue("--safe-y").trim(),
          bleedX: style.getPropertyValue("--bleed-x").trim(),
          bleedY: style.getPropertyValue("--bleed-y").trim()
        },
        preview: {
          hidden: image.hidden,
          naturalWidth: image.naturalWidth,
          naturalHeight: image.naturalHeight,
          rect: rect(image),
          objectFit: getComputedStyle(image).objectFit
        },
        guides: {
          toggleChecked: document.getElementById("show-guides").checked,
          layerHidden: document.getElementById("guide-layer").hidden,
          bleedHidden: document.getElementById("bleed-ring").hidden,
          safe: rect(document.querySelector(".safe-box")),
          bleed: rect(document.getElementById("bleed-ring")),
          legend: rect(legend),
          legendOff: legend.classList.contains("is-off"),
          hint: rect(hint),
          hintText: hint.textContent.trim()
        },
        segmented: {
          rect: rect(segmented),
          scrollWidth: segmented.scrollWidth,
          clientWidth: segmented.clientWidth
        },
        segments: [...document.querySelectorAll(".segment")].map((button) => ({
          family: button.dataset.family,
          text: button.textContent.trim(),
          afterContent: getComputedStyle(button, "::after").content,
          ariaLabel: button.getAttribute("aria-label"),
          pressed: button.getAttribute("aria-pressed") === "true",
          disabled: button.disabled,
          rect: rect(button)
        })),
        controls: {
          preview: rect(document.getElementById("preview-button")),
          toggle: rect(document.querySelector(".toggle")),
          libraryView: rect(document.getElementById("library-view-toggle")),
          upload: rect(document.getElementById("upload-button")),
          save: rect(document.getElementById("save-version-button")),
          apply: rect(document.getElementById("apply-slot-button")),
          slotInput: rect(document.getElementById("slot-input"))
        }
      })
    })()`)
  )
}

function assertHorizontalFit(rect, width, label) {
  assert.ok(rect.width > 0 && rect.height > 0, `${label} must have a visible box`)
  assert.ok(rect.left >= -0.5, `${label} must not extend past the left edge (${rect.left})`)
  assert.ok(rect.right <= width + 0.5, `${label} must not overflow the viewport (${rect.right})`)
}

function assertNear(actual, expected, tolerance, message) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${expected}, got ${actual}`
  )
}

export function assertEditorLayout(metrics, family, width) {
  const expected = EDITOR_EXPECTATIONS[family]
  assert.ok(expected, `unknown editor family ${family}`)
  const label = `${family} at ${width}px`
  assert.equal(metrics.window.width, width, `${label}: viewport width`)
  assert.ok(metrics.overflow <= 0, `${label}: document must not overflow horizontally`)
  assert.ok(metrics.bodyOverflow <= 0, `${label}: body must not overflow horizontally`)
  assert.ok(
    metrics.canvas.className.split(/\s+/).includes(`family-${family}`),
    `${label}: canvas must use the active family class (${metrics.canvas.className})`
  )
  assert.equal(metrics.canvas.hidden, false, `${label}: canvas must be visible`)
  assert.equal(metrics.preview.hidden, false, `${label}: preview image must be visible`)
  assert.equal(metrics.preview.naturalWidth, expected.width, `${label}: PNG width`)
  assert.equal(metrics.preview.naturalHeight, expected.height, `${label}: PNG height`)
  assert.equal(metrics.preview.objectFit, "fill", `${label}: preview fills the design canvas`)
  const canvas = metrics.canvas.rect
  assertHorizontalFit(canvas, width, `${label} canvas`)
  assertNear(canvas.width / canvas.height, expected.ratio, 0.01, `${label}: canvas ratio`)
  assertNear(
    metrics.preview.rect.width / metrics.preview.rect.height,
    expected.ratio,
    0.01,
    `${label}: preview ratio`
  )
  assert.equal(metrics.guides.toggleChecked, true, `${label}: guides checkbox must be on`)
  assert.equal(metrics.guides.layerHidden, false, `${label}: guide layer must be visible`)
  assert.equal(metrics.guides.bleedHidden, false, `${label}: bleed ring must be visible`)
  assert.equal(metrics.guides.legendOff, false, `${label}: guide legend must be active`)
  assert.equal(
    metrics.guides.hintText,
    "重要文字建议放在安全线内，画布外的内容会被裁切。",
    `${label}: guide hint copy`
  )
  const safe = metrics.guides.safe
  const bleed = metrics.guides.bleed
  const tolerance = 1
  assertNear(
    safe.left,
    canvas.left + (canvas.width * expected.safeX) / 100,
    tolerance,
    `${label}: safe left`
  )
  assertNear(
    safe.right,
    canvas.right - (canvas.width * expected.safeX) / 100,
    tolerance,
    `${label}: safe right`
  )
  assertNear(
    safe.top,
    canvas.top + (canvas.height * expected.safeY) / 100,
    tolerance,
    `${label}: safe top`
  )
  assertNear(
    safe.bottom,
    canvas.bottom - (canvas.height * expected.safeY) / 100,
    tolerance,
    `${label}: safe bottom`
  )
  assertNear(
    bleed.left,
    canvas.left + (canvas.width * expected.bleedX) / 100,
    tolerance,
    `${label}: bleed left`
  )
  assertNear(
    bleed.right,
    canvas.right - (canvas.width * expected.bleedX) / 100,
    tolerance,
    `${label}: bleed right`
  )
  assertNear(
    bleed.top,
    canvas.top + (canvas.height * expected.bleedY) / 100,
    tolerance,
    `${label}: bleed top`
  )
  assertNear(
    bleed.bottom,
    canvas.bottom - (canvas.height * expected.bleedY) / 100,
    tolerance,
    `${label}: bleed bottom`
  )
  assert.ok(
    bleed.left < canvas.left && bleed.right > canvas.right,
    `${label}: bleed must surround width`
  )
  assert.ok(
    bleed.top < canvas.top && bleed.bottom > canvas.bottom,
    `${label}: bleed must surround height`
  )
  assert.ok(
    bleed.left >= metrics.stage.left - 0.5 &&
      bleed.right <= metrics.stage.right + 0.5 &&
      bleed.top >= metrics.stage.top - 0.5 &&
      bleed.bottom <= metrics.stage.bottom + 0.5,
    `${label}: bleed ring must stay visible inside the stage`
  )
  assertHorizontalFit(metrics.guides.legend, width, `${label} guide legend`)
  assertHorizontalFit(metrics.guides.hint, width, `${label} guide hint`)
  assert.equal(metrics.segments.length, 5, `${label}: all five size segments exist`)
  assert.deepEqual(
    metrics.segments.filter((segment) => segment.pressed).map((segment) => segment.family),
    [family],
    `${label}: exactly the active size button is pressed`
  )
  assert.ok(
    metrics.segmented.scrollWidth <= metrics.segmented.clientWidth + 1,
    `${label}: segmented size control must not overflow horizontally (scrollWidth=${metrics.segmented.scrollWidth}, clientWidth=${metrics.segmented.clientWidth})`
  )
  for (const segment of metrics.segments) {
    assertHorizontalFit(segment.rect, width, `${label} segment ${segment.family}`)
    assert.ok(
      segment.rect.left >= metrics.segmented.rect.left - 0.5 &&
        segment.rect.right <= metrics.segmented.rect.right + 0.5,
      `${label}: segment ${segment.family} must stay inside the segmented control`
    )
  }
  for (const [name, rect] of Object.entries(metrics.controls)) {
    assertHorizontalFit(rect, width, `${label} control ${name}`)
  }
  return metrics
}
export async function readBentoMetrics(page) {
  return JSON.parse(
    await page.evaluate(`(() => {
      const rect = (element) => {
        const box = element.getBoundingClientRect()
        return {
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
          width: box.width,
          height: box.height
        }
      }
      const viewport = document.getElementById("radial-viewport")
      const cards = [...document.querySelectorAll(".radial-card")].map((card) => {
        const image = card.querySelector(".radial-card-image")
        const fallback = card.querySelector(".radial-card-fallback")
        return {
          layoutId: card.dataset.layoutId,
          sourceId: card.dataset.sourceId,
          center: card.classList.contains("radial-card-center"),
          card: rect(card),
          image: {
            hidden: image.hidden,
            complete: image.complete,
            naturalWidth: image.naturalWidth,
            naturalHeight: image.naturalHeight,
            rect: rect(image),
            objectFit: getComputedStyle(image).objectFit,
            fallbackHidden: fallback.hidden
          }
        }
      })
      const centerImage = document.querySelector(".radial-card-center .radial-card-image")
      return JSON.stringify({
        viewport: rect(viewport),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        cards,
        centerSrc: centerImage ? centerImage.src : null
      })
    })()`)
  )
}
export function assertBentoMetrics(metrics, expected, label) {
  const cards = metrics.cards
  assert.ok(cards.length > 1, `${label}: Bento must show multiple cards`)
  for (const card of cards) {
    assert.equal(card.image.hidden, false, `${label}: ${card.sourceId} image must be visible`)
    assert.equal(card.image.complete, true, `${label}: ${card.sourceId} image must be loaded`)
    assert.ok(
      card.image.naturalWidth > 0 && card.image.naturalHeight > 0,
      `${label}: ${card.sourceId} must carry a real PNG`
    )
    assert.equal(card.image.fallbackHidden, true, `${label}: ${card.sourceId} fallback hidden`)
    assert.equal(card.image.objectFit, "contain", `${label}: ${card.sourceId} keeps ratio`)
  }
  const centerCards = cards.filter((card) => card.center)
  assert.equal(centerCards.length, 1, `${label}: exactly one center card`)
  const center = centerCards[0]
  assert.equal(center.sourceId, expected.centerSourceId, `${label}: center is portrait-only`)
  assert.equal(center.image.naturalWidth, 720, `${label}: portrait PNG width`)
  assert.equal(center.image.naturalHeight, 1424, `${label}: portrait PNG height`)
  assert.equal(
    metrics.centerSrc,
    `data:image/png;base64,${expected.centerPng}`,
    `${label}: center card must display the real portrait-only server PNG`
  )
  assertNear(center.card.width / center.card.height, 360 / 712, 0.002, `${label}: card ratio`)
  assertNear(
    center.image.naturalWidth / center.image.naturalHeight,
    360 / 712,
    0.000001,
    `${label}: PNG ratio`
  )
  const viewport = metrics.viewport
  for (const rect of [center.card, center.image.rect]) {
    assert.ok(rect.left >= viewport.left - 0.5, `${label}: center must not clip left`)
    assert.ok(rect.top >= viewport.top - 0.5, `${label}: center must not clip top`)
    assert.ok(rect.right <= viewport.right + 0.5, `${label}: center must not clip right`)
    assert.ok(rect.bottom <= viewport.bottom + 0.5, `${label}: center must not clip bottom`)
  }
  assertNear(
    (center.card.left + center.card.right) / 2,
    (viewport.left + viewport.right) / 2,
    1,
    `${label}: center x`
  )
  assertNear(
    (center.card.top + center.card.bottom) / 2,
    (viewport.top + viewport.bottom) / 2,
    1,
    `${label}: center y`
  )
  const horizontal = []
  const vertical = []
  for (let left = 0; left < cards.length; left += 1) {
    for (let right = left + 1; right < cards.length; right += 1) {
      const a = cards[left].image.rect
      const b = cards[right].image.rect
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      assert.ok(
        overlapX <= 0.5 || overlapY <= 0.5,
        `${label}: images ${cards[left].sourceId} and ${cards[right].sourceId} overlap`
      )
      if (overlapY > 0.5) {
        const gap = Math.max(a.left, b.left) - Math.min(a.right, b.right)
        if (gap >= -0.5 && gap < 40) horizontal.push(gap)
      }
      if (overlapX > 0.5) {
        const gap = Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom)
        if (gap >= -0.5 && gap < 40) vertical.push(gap)
      }
    }
  }
  assert.ok(horizontal.length > 0, `${label}: must measure adjacent horizontal real images`)
  assert.ok(vertical.length > 0, `${label}: must measure adjacent vertical real images`)
  const allGaps = [...horizontal, ...vertical]
  for (const gap of allGaps) {
    assert.ok(gap >= 4, `${label}: adjacent image gap ${gap} must be at least 4 CSS px`)
    assert.ok(gap <= 8.05, `${label}: adjacent image gap ${gap} must be at most 8 CSS px`)
  }
  const round = (values) => values.map((value) => Number(value.toFixed(3)))
  return {
    viewport: viewport,
    overflow: metrics.overflow,
    cardCount: cards.length,
    centerSourceId: center.sourceId,
    centerCardRect: center.card,
    centerImageRect: center.image.rect,
    centerRatio: Number((center.card.width / center.card.height).toFixed(6)),
    horizontalGaps: round(horizontal),
    verticalGaps: round(vertical),
    minGap: Number(Math.min(...allGaps).toFixed(3)),
    maxGap: Number(Math.max(...allGaps).toFixed(3)),
    centerPngBytes: Buffer.from(expected.centerPng, "base64").length
  }
}
async function requestDirectPreview(serverUrl, adminToken, widget, family, params) {
  const response = await fetch(`${serverUrl}/api/v1/preview`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ widget, family, params })
  })
  assert.equal(response.status, 200, "direct preview HTTP request must succeed")
  return (await response.json()).image
}

const waitForGuides = (page, waitFor, label) =>
  waitFor(
    page,
    label,
    "document.getElementById('show-guides').checked === true && document.getElementById('guide-layer').hidden === false && document.getElementById('bleed-ring').hidden === false"
  )

export async function runExtraLargeScenario(
  page,
  { waitFor, fetchState, fetchSnapshot, serverUrl, adminToken, screensDir, dusk }
) {
  await page.setViewport(1280, 900)
  await waitFor(page, "desktop restored for extraLarge", "window.innerWidth === 1280")
  const beforeUpload = await fetchState()
  await uploadFile(page, "#upload-input", "smoke-wide-only.json", JSON.stringify(WIDE_ONLY_WIDGET))
  await waitFor(
    page,
    "wide-only draft preview",
    "document.getElementById('draft-meta').innerText.includes('冒烟横幅') && document.getElementById('preview-image').naturalWidth === 1424"
  )
  assert.deepStrictEqual(
    await fetchState(),
    beforeUpload,
    "the wide-only draft must not be persisted before saving"
  )
  let state = await pageState(page)
  assert.equal(state.previewWidth, 1424)
  assert.equal(state.previewHeight, 720)
  assert.equal(state.familyButtons.extraLarge.pressed, true)
  assert.equal(state.familyButtons.extraLargePortrait.disabled, true)
  for (const family of ["small", "medium", "large"]) {
    assert.equal(state.familyButtons[family].disabled, true, `wide-only disables ${family}`)
  }
  const widePreviewPng = stripDataUrl(state.previewSrc)
  assert.deepEqual(pngDimensions(widePreviewPng), { width: 1424, height: 720 })
  await click(page, "#save-version-button")
  await waitFor(page, "wide-only saved", "document.querySelectorAll('.version-chip').length === 4")
  let serverState = await fetchState()
  assert.equal(serverState.library.widgets.length, 4)
  assert.ok(
    serverState.library.widgets.some(
      (entry) => entry.widget.id === WIDE_ONLY_WIDGET.id && entry.version === 1
    ),
    "wide-only widget must be stored as version 1"
  )
  await fill(page, "#slot-input", "wide-screen")
  await click(page, "#create-slot-button")
  await waitFor(
    page,
    "wide slot created",
    "[...document.querySelectorAll('.slot-item')].some((item) => item.innerText.includes('wide-screen') && item.innerText.includes('特大号'))"
  )
  await click(page, "#apply-slot-button")
  await waitFor(
    page,
    "wide slot applied",
    `document.getElementById('slot-notice').textContent.includes(${JSON.stringify(SLOT_NOTICE)})`
  )
  const wideSnapshotPng = await fetchSnapshot("wide-screen", "extraLarge")
  assert.equal(
    wideSnapshotPng,
    widePreviewPng,
    "extraLarge device snapshot must match the workbench preview bytes"
  )
  assert.deepEqual(pngDimensions(wideSnapshotPng), { width: 1424, height: 720 })
  serverState = await fetchState()
  const wideSlot = serverState.slots.slots.find((slot) => slot.id === "wide-screen")
  assert.equal(wideSlot.family, "extraLarge")
  assert.equal(wideSlot.revision, 2)
  assert.deepEqual(wideSlot.params, WIDE_ONLY_WIDGET.defaults)
  await selectChip(page, "暮色 版本 1")
  await waitFor(
    page,
    "dusk reselected with five sizes",
    "[...document.querySelectorAll('.segment')].filter((button) => !button.disabled).length === 5"
  )
  await clickSegment(page, "extraLarge")
  await waitFor(
    page,
    "extraLarge preview shown",
    "document.getElementById('preview-image').naturalWidth === 1424"
  )
  state = await pageState(page)
  assert.equal(state.familyButtons.extraLarge.pressed, true)
  assert.equal(state.overflow, 0, "the extraLarge editor preview must fit the desktop layout")
  assert.equal(await setGuides(page, true), true)
  await waitForGuides(page, waitFor, "desktop extraLarge guides visible")
  const desktopEditor = assertEditorLayout(await readEditorMetrics(page), "extraLarge", 1280)
  await scrollTo(page, ".preview-region")
  await page.screenshot(path.join(screensDir, "desktop-extra-large-guides.png"))
  const beforeEdit = stripDataUrl((await pageState(page)).previewSrc)
  await fill(page, ".param-input", "SMOKE XL 42")
  await click(page, "#preview-button")
  await waitFor(
    page,
    "extraLarge preview rerendered",
    "document.getElementById('preview-image').naturalWidth === 1424 && !document.getElementById('preview-image').hidden && document.getElementById('preview-image').src.length > 100"
  )
  const duskExtraLargePng = stripDataUrl((await pageState(page)).previewSrc)
  assert.notEqual(duskExtraLargePng, beforeEdit, "edited extraLarge params must redraw")
  assert.equal(
    await requestDirectPreview(serverUrl, adminToken, dusk, "extraLarge", {
      title: "SMOKE XL 42"
    }),
    duskExtraLargePng,
    "the extraLarge studio preview must match a direct HTTP preview byte for byte"
  )
  await click(page, "#apply-slot-button")
  await waitFor(
    page,
    "dusk extraLarge applied to wide-screen",
    `document.getElementById('slot-notice').textContent.includes(${JSON.stringify(SLOT_NOTICE)})`
  )
  const appliedSnapshot = await fetchSnapshot("wide-screen", "extraLarge")
  assert.equal(
    appliedSnapshot,
    duskExtraLargePng,
    "landscape slot snapshot must match edited preview"
  )
  assert.deepEqual(pngDimensions(appliedSnapshot), { width: 1424, height: 720 })
  serverState = await fetchState()
  const appliedSlot = serverState.slots.slots.find((slot) => slot.id === "wide-screen")
  assert.equal(appliedSlot.widgetId, dusk.id)
  assert.equal(appliedSlot.family, "extraLarge")
  assert.equal(appliedSlot.revision, 3)
  assert.deepEqual(appliedSlot.params, { ...dusk.defaults, title: "SMOKE XL 42" })
  return {
    desktopEditor,
    wideOnly: {
      id: WIDE_ONLY_WIDGET.id,
      snapshotBytes: Buffer.from(wideSnapshotPng, "base64").length,
      deviceSnapshotMatchesPreview: wideSnapshotPng === widePreviewPng
    },
    editedSnapshot: {
      slotId: "wide-screen",
      bytes: Buffer.from(appliedSnapshot, "base64").length,
      deviceSnapshotMatchesPreview: appliedSnapshot === duskExtraLargePng
    }
  }
}
export async function runLegacyMobileScenario(page, { waitFor, fetchState, screensDir }) {
  await page.setViewport(1280, 900)
  await waitFor(page, "desktop restored", "window.innerWidth === 1280")
  await selectChip(page, "冒烟横幅 版本 1")
  await waitFor(
    page,
    "wide-only reselected",
    "document.getElementById('preview-image').naturalWidth === 1424"
  )
  await selectChip(page, "暮色 版本 1")
  await waitFor(
    page,
    "dusk reselected keeps extraLarge view",
    "document.getElementById('preview-image').naturalWidth === 1424"
  )
  await clickSegment(page, "medium")
  await waitFor(
    page,
    "dusk medium preview shown",
    "document.getElementById('preview-image').naturalWidth === 688"
  )
  const duskState = await readEditorMetrics(page)
  assert.deepEqual(
    duskState.segments.filter((segment) => segment.disabled),
    [],
    "the five-view pack must keep every size enabled"
  )
  await page.setViewport(320, 844)
  await waitFor(page, "mobile editor layout", "window.innerWidth === 320")
  const mobileSwitches = {}
  for (const family of ["small", "medium", "large", "extraLargePortrait", "extraLarge"]) {
    const expected = EDITOR_EXPECTATIONS[family]
    await clickSegment(page, family)
    await waitFor(
      page,
      `mobile ${family} preview shown`,
      `document.getElementById('canvas-wrap').classList.contains('family-${family}') && document.getElementById('stage-loading').hidden && !document.getElementById('preview-image').hidden && document.getElementById('preview-image').naturalWidth === ${expected.width} && document.getElementById('preview-image').naturalHeight === ${expected.height}`
    )
    mobileSwitches[family] = assertEditorLayout(await readEditorMetrics(page), family, 320)
    if (family === "extraLarge") {
      await scrollTo(page, ".preview-region")
      await page.screenshot(path.join(screensDir, "mobile-extra-large-guides.png"))
    }
  }
  const mobileMedium = mobileSwitches.medium
  const mobileExtraLarge = mobileSwitches.extraLarge
  const beforeLegacy = await fetchState()
  await uploadFile(
    page,
    "#upload-input",
    "smoke-legacy-pack.json",
    JSON.stringify(LEGACY_THREE_WIDGET)
  )
  await waitFor(
    page,
    "legacy pack draft preview",
    "document.getElementById('draft-meta').innerText.includes('冒烟旧包') && document.getElementById('preview-image').naturalWidth === 688"
  )
  assert.deepStrictEqual(
    await fetchState(),
    beforeLegacy,
    "the legacy draft must not be persisted before saving"
  )
  const legacyState = await readEditorMetrics(page)
  const segments = Object.fromEntries(
    legacyState.segments.map((segment) => [segment.family, segment])
  )
  for (const family of ["small", "medium", "large"]) {
    assert.equal(segments[family].disabled, false, `legacy keeps ${family} enabled`)
  }
  assert.equal(segments.medium.pressed, true, "legacy defaults to medium")
  assert.equal(segments.extraLargePortrait.disabled, true, "legacy disables portrait XL")
  assert.equal(segments.extraLarge.disabled, true, "legacy disables landscape XL")
  const legacyLayout = assertEditorLayout(legacyState, "medium", 320)
  await scrollTo(page, ".preview-region")
  await page.screenshot(path.join(screensDir, "mobile-editor-sizes.png"))
  return { mobileSwitches, mobileMedium, mobileExtraLarge, legacyLayout }
}
export async function runPortraitScenario(
  page,
  { waitFor, fetchState, fetchSnapshot, serverUrl, adminToken, screensDir, dusk }
) {
  await page.setViewport(1280, 900)
  await waitFor(page, "desktop restored for portrait", "window.innerWidth === 1280")
  const beforeUpload = await fetchState()
  await uploadFile(
    page,
    "#upload-input",
    "smoke-portrait-only.json",
    JSON.stringify(PORTRAIT_ONLY_WIDGET)
  )
  await waitFor(
    page,
    "portrait-only draft preview",
    "document.getElementById('draft-meta').innerText.includes('冒烟竖版') && document.getElementById('preview-image').naturalWidth === 720 && document.getElementById('preview-image').naturalHeight === 1424"
  )
  assert.deepStrictEqual(
    await fetchState(),
    beforeUpload,
    "the portrait-only draft must not be persisted before saving"
  )
  let state = await pageState(page)
  assert.equal(state.previewWidth, 720)
  assert.equal(state.previewHeight, 1424)
  assert.equal(state.familyButtons.extraLargePortrait.pressed, true)
  assert.equal(state.familyButtons.extraLarge.disabled, true)
  for (const family of ["small", "medium", "large"]) {
    assert.equal(state.familyButtons[family].disabled, true, `portrait-only disables ${family}`)
  }
  const order = await page.evaluate(
    "[...document.querySelectorAll('.segment')].map((button) => button.dataset.family)"
  )
  assert.ok(
    order.indexOf("extraLargePortrait") < order.indexOf("extraLarge"),
    "portrait segment must come before landscape"
  )
  const portraitOnlyPreviewPng = stripDataUrl(state.previewSrc)
  assert.deepEqual(pngDimensions(portraitOnlyPreviewPng), { width: 720, height: 1424 })
  assert.equal(await setGuides(page, true), true)
  await waitForGuides(page, waitFor, "desktop portrait guides visible")
  const desktopPortrait = assertEditorLayout(
    await readEditorMetrics(page),
    "extraLargePortrait",
    1280
  )
  await scrollTo(page, ".preview-region")
  await page.screenshot(path.join(screensDir, "desktop-portrait-guides.png"))
  await click(page, "#save-version-button")
  await waitFor(
    page,
    "portrait-only saved",
    "document.querySelectorAll('.version-chip').length === 5"
  )
  let serverState = await fetchState()
  assert.equal(serverState.library.widgets.length, 5)
  const savedPortrait = serverState.library.widgets.find(
    (entry) => entry.widget.id === PORTRAIT_ONLY_WIDGET.id && entry.version === 1
  )
  assert.deepEqual(savedPortrait?.widget, PORTRAIT_ONLY_WIDGET)
  await fill(page, "#slot-input", "tall-phone")
  await click(page, "#create-slot-button")
  await waitFor(
    page,
    "portrait slot created",
    "[...document.querySelectorAll('.slot-item')].some((item) => item.querySelector('.slot-id')?.textContent === 'tall-phone')"
  )
  const tallMeta = await page.evaluate(
    "[...document.querySelectorAll('.slot-item')].find((item) => item.querySelector('.slot-id')?.textContent === 'tall-phone').innerText"
  )
  assert.ok(tallMeta.includes("冒烟竖版") && tallMeta.includes("特大号"))
  assert.ok(!tallMeta.includes("横向"), "portrait slot must not be marked landscape")
  await click(page, "#apply-slot-button")
  await waitFor(
    page,
    "portrait slot applied",
    `document.getElementById('slot-notice').textContent.includes(${JSON.stringify(SLOT_NOTICE)})`
  )
  const firstSnapshot = await fetchSnapshot("tall-phone", "extraLargePortrait")
  assert.equal(
    firstSnapshot,
    portraitOnlyPreviewPng,
    "portrait-only snapshot must match preview bytes"
  )
  assert.deepEqual(pngDimensions(firstSnapshot), { width: 720, height: 1424 })
  serverState = await fetchState()
  const portraitSlot = serverState.slots.slots.find((slot) => slot.id === "tall-phone")
  assert.deepEqual(portraitSlot, {
    id: "tall-phone",
    widgetId: PORTRAIT_ONLY_WIDGET.id,
    version: 1,
    family: "extraLargePortrait",
    params: PORTRAIT_ONLY_WIDGET.defaults,
    revision: 2
  })
  await selectChip(page, "暮色 版本 1")
  await waitFor(
    page,
    "dusk portrait reselected",
    "document.getElementById('draft-meta').innerText.includes('暮色') && document.getElementById('preview-image').naturalWidth === 720 && document.getElementById('preview-image').naturalHeight === 1424"
  )
  await clickSegment(page, "extraLargePortrait")
  await waitFor(
    page,
    "dusk portrait preview shown",
    "document.getElementById('preview-image').naturalWidth === 720 && document.getElementById('preview-image').naturalHeight === 1424"
  )
  state = await pageState(page)
  for (const family of ["small", "medium", "large", "extraLargePortrait", "extraLarge"]) {
    assert.equal(state.familyButtons[family].disabled, false, `dusk keeps ${family} enabled`)
  }
  assert.equal(state.familyButtons.extraLargePortrait.pressed, true)
  await fill(page, ".param-input", "SMOKE PORTRAIT 27")
  await click(page, "#preview-button")
  await waitFor(
    page,
    "dusk portrait preview rerendered",
    "document.getElementById('preview-image').naturalWidth === 720 && document.getElementById('preview-image').naturalHeight === 1424 && !document.getElementById('preview-image').hidden && document.getElementById('preview-image').src.length > 100"
  )
  const duskPortraitPng = stripDataUrl((await pageState(page)).previewSrc)
  assert.notEqual(duskPortraitPng, portraitOnlyPreviewPng, "edited portrait params must redraw")
  assert.equal(
    await requestDirectPreview(serverUrl, adminToken, dusk, "extraLargePortrait", {
      title: "SMOKE PORTRAIT 27"
    }),
    duskPortraitPng,
    "the portrait studio preview must match a direct HTTP preview byte for byte"
  )
  await click(page, "#apply-slot-button")
  await waitFor(
    page,
    "dusk portrait applied to tall-phone",
    `document.getElementById('slot-notice').textContent.includes(${JSON.stringify(SLOT_NOTICE)})`
  )
  const appliedPortraitSnapshot = await fetchSnapshot("tall-phone", "extraLargePortrait")
  assert.equal(
    appliedPortraitSnapshot,
    duskPortraitPng,
    "portrait slot snapshot must match edited preview bytes"
  )
  assert.deepEqual(pngDimensions(appliedPortraitSnapshot), { width: 720, height: 1424 })
  serverState = await fetchState()
  const updatedPortraitSlot = serverState.slots.slots.find((slot) => slot.id === "tall-phone")
  assert.equal(updatedPortraitSlot.widgetId, dusk.id)
  assert.equal(updatedPortraitSlot.family, "extraLargePortrait")
  assert.equal(updatedPortraitSlot.revision, 3)
  assert.deepEqual(updatedPortraitSlot.params, {
    ...dusk.defaults,
    title: "SMOKE PORTRAIT 27"
  })
  await page.setViewport(320, 844)
  await waitFor(page, "mobile portrait layout", "window.innerWidth === 320")
  const mobilePortrait = assertEditorLayout(
    await readEditorMetrics(page),
    "extraLargePortrait",
    320
  )
  await scrollTo(page, ".preview-region")
  await page.screenshot(path.join(screensDir, "mobile-portrait-guides.png"))
  const bentoPng = await requestDirectPreview(
    serverUrl,
    adminToken,
    PORTRAIT_ONLY_WIDGET,
    "extraLargePortrait",
    PORTRAIT_ONLY_WIDGET.defaults
  )
  assert.equal(bentoPng, portraitOnlyPreviewPng, "portrait-only preview must stay deterministic")
  await scrollTo(page, ".library-panel")
  await page.evaluate("window.scrollTo(0, 0)")
  await click(page, "#library-view-toggle")
  await waitFor(
    page,
    "mobile radial view open",
    "!document.getElementById('radial-stage').hidden && document.querySelectorAll('.radial-card').length > 1"
  )
  const imagesReady =
    "(() => { const images = [...document.querySelectorAll('.radial-card-image')]; return images.length > 1 && images.every((image) => !image.hidden && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0) })()"
  await waitFor(page, "mobile radial images loaded", imagesReady, 30000)
  const mobileBento = assertBentoMetrics(
    await readBentoMetrics(page),
    { centerSourceId: `${PORTRAIT_ONLY_WIDGET.id}@1`, centerPng: bentoPng },
    "320px Bento"
  )
  await scrollTo(page, ".library-panel")
  await page.screenshot(path.join(screensDir, "mobile-radial-bento.png"))
  await page.setViewport(1280, 900)
  await waitFor(
    page,
    "desktop radial layout settled",
    "window.innerWidth === 1280 && document.querySelectorAll('.radial-card').length > 1 && document.querySelector('.radial-card-center')?.getBoundingClientRect().height > 118"
  )
  await waitFor(page, "desktop radial images loaded", imagesReady, 30000)
  const desktopBento = assertBentoMetrics(
    await readBentoMetrics(page),
    { centerSourceId: `${PORTRAIT_ONLY_WIDGET.id}@1`, centerPng: bentoPng },
    "desktop Bento"
  )
  await scrollTo(page, ".library-panel")
  await page.screenshot(path.join(screensDir, "desktop-radial-bento.png"))
  await click(page, "#library-view-toggle")
  await waitFor(page, "radial view closed", "document.getElementById('radial-stage').hidden")
  return {
    desktopPortrait,
    mobilePortrait,
    mobileBento,
    desktopBento,
    portraitOnly: {
      id: PORTRAIT_ONLY_WIDGET.id,
      snapshotBytes: Buffer.from(firstSnapshot, "base64").length,
      deviceSnapshotMatchesPreview: firstSnapshot === portraitOnlyPreviewPng
    },
    editedPortraitSnapshot: {
      slotId: "tall-phone",
      bytes: Buffer.from(appliedPortraitSnapshot, "base64").length,
      deviceSnapshotMatchesPreview: appliedPortraitSnapshot === duskPortraitPng
    }
  }
}
