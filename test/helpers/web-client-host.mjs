import { createStudio } from "../../web/model.js"
import { IMAGE, makeApi, makeWidget } from "./web-host.mjs"

export { IMAGE, makeApi, makeWidget }

export const PORTRAIT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAYAAACk7+45AAAAEUlEQVR4nGMUkND4zwAEeBgAY3QFQYJfqzcAAAAASUVORK5CYII="
export const LANDSCAPE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAEUlEQVR4nGMUkND4z4AEMAQAOaoCoSsW0cUAAAAASUVORK5CYII="

export function makeFiveViewWidget(id = "five-views", overrides = {}) {
  return makeWidget(id, {
    views: ["small", "medium", "large", "extraLargePortrait", "extraLarge"],
    ...overrides
  })
}

export function createPortraitStudio({ handlers = {} } = {}) {
  const calls = { preview: [] }
  const api = makeApi({
    listWidgets: async () => [],
    listSlots: async () => [],
    preview: async (token, widget, family, params) => {
      calls.preview.push([token, widget, family, { ...params }])
      return { image: family === "extraLargePortrait" ? PORTRAIT_PNG : LANDSCAPE_PNG }
    },
    ...handlers
  })
  return { studio: createStudio({ api }), api, calls }
}
