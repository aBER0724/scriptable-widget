import assert from "node:assert/strict"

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
