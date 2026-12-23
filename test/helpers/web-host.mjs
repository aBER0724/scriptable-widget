import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { ApiError } from "../../web/api.js"

export const REQUIRED_COPY = [
  "Agent Widget",
  "作品库",
  "还没有作品。上传作品包，或让 Agent 生成草稿。",
  "上传作品包",
  "编辑器",
  "编辑源码",
  "存为新版本",
  "试画",
  "显示辅助线",
  "安全线",
  "出血线",
  "小号",
  "中号",
  "大号",
  "特大号",
  "参数",
  "Agent 创作",
  "例如：画一张日落卡片，暖橙色背景，时间用大字靠左排。",
  "生成草稿",
  "正在生成草稿…",
  "Agent 暂不可用，可手动编辑或上传作品包。",
  "草稿已生成，试画满意后再存入作品库。",
  "桌面槽位",
  "在 Scriptable 小组件的参数栏填入相同的槽位名。",
  "槽位名，如 home-1",
  "新建槽位",
  "版本",
  "应用到槽位",
  "已保存",
  "槽位已保存，等待手机同步。也可点按小组件同步。",
  "槽位已有更新，请刷新后再应用。",
  "管理令牌",
  "连接",
  "断开连接",
  "令牌无效或权限不足，请核对令牌。",
  "作品包无效，请检查 JSON 格式和 SVG 内容。",
  "试画失败，请检查所选尺寸和参数。",
  "请求失败，请稍后重试。",
  "正在加载…",
  "保存",
  "取消",
  "刷新",
  "尺寸不符，请在工作台将槽位尺寸改为小组件的尺寸。",
  "重要文字建议放在安全线内，画布外的内容会被裁切。"
]
const readWeb = (name) => readFileSync(new URL(`../../web/${name}`, import.meta.url), "utf8")
export const TEXT = {
  html: readWeb("index.html"),
  css: readWeb("styles.css") + readWeb("styles-tail.css"),
  app: readWeb("app.js"),
  model: readWeb("model.js"),
  api: readWeb("api.js")
}
const ALL_FAMILIES = ["small", "medium", "large", "extraLargePortrait", "extraLarge"]
export const IMAGE = "iVBORw0KGgo="
export const flush = () => new Promise((resolve) => setImmediate(resolve))
export function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
export function makeWidget(id, options = {}) {
  const views = {}
  for (const family of options.views ?? ALL_FAMILIES) {
    const width =
      family === "small"
        ? 160
        : family === "extraLarge"
          ? 712
          : family === "extraLargePortrait"
            ? 360
            : family === "large"
              ? 344
              : 344
    const height =
      family === "large" || family === "extraLarge"
        ? 360
        : family === "extraLargePortrait"
          ? 712
          : 160
    views[family] =
      `<svg viewBox="0 0 ${width} ${height}" data-widget="${id}" data-family="${family}"></svg>`
  }
  return {
    protocol: 1,
    id,
    name: options.name ?? id,
    views,
    defaults: options.defaults ?? { title: "默认标题" }
  }
}
export function makeSlot(
  id,
  widgetId,
  version,
  family = "medium",
  params = { title: "槽位标题" },
  revision = 1
) {
  return { id, widgetId, version, family, params, revision }
}
export function makeApi(handlers = {}) {
  const calls = {
    listWidgets: [],
    listSlots: [],
    preview: [],
    putWidget: [],
    putSlot: [],
    generate: []
  }
  const api = { calls }
  for (const name of Object.keys(calls)) {
    api[name] = (...args) => {
      calls[name].push(args)
      const handler = handlers[name]
      return handler ? handler(...args) : Promise.reject(new Error(`Unexpected ${name} call`))
    }
  }
  return api
}
export function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  })
}
export function makeFetch(handler) {
  const requests = []
  const fetchImpl = async (url, init = {}) => {
    const request = {
      url,
      method: init.method ?? "GET",
      headers: init.headers ?? {},
      cache: init.cache,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined
    }
    requests.push(request)
    return handler(request, requests.length)
  }
  return { fetchImpl, requests }
}
export const connectedHandlers = (widgets, slots = [], previewImage = IMAGE) => ({
  listWidgets: async () => widgets,
  listSlots: async () => slots,
  preview: async () => ({ image: previewImage })
})
export async function rejectsApi(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApiError)
    if (status !== undefined) assert.equal(error.status, status)
    if (code !== undefined) assert.equal(error.code, code)
    return true
  })
}
