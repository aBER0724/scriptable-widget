import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError, createApi, parseSlot, parseWidget } from "../web/api.js";
import { COPY, FAMILY_LABELS, createStudio, effectiveParams, formatWidgetSource, groupLibrary, parseWidgetText, pickFamily, widgetsEqual } from "../web/model.js";
const REQUIRED_COPY = [
  "Agent Widget", "作品库", "还没有作品。上传作品包，或让 Agent 生成草稿。", "上传作品包", "编辑器", "编辑源码", "存为新版本", "试画", "显示辅助线", "安全线", "出血线",
  "小号", "中号", "大号", "参数", "Agent 创作", "例如：画一张日落卡片，暖橙色背景，时间用大字靠左排。", "生成草稿", "正在生成草稿…", "Agent 暂不可用，可手动编辑或上传作品包。",
  "草稿已生成，试画满意后再存入作品库。", "桌面槽位", "在 Scriptable 小组件的参数栏填入相同的槽位名。", "槽位名，如 home-1", "新建槽位", "版本", "应用到槽位", "已保存",
  "槽位已保存，等待手机同步。也可点按小组件同步。", "槽位已有更新，请刷新后再应用。", "管理令牌", "连接", "断开连接", "令牌无效或权限不足，请核对令牌。", "作品包无效，请检查 JSON 格式和 SVG 内容。",
  "试画失败，请检查所选尺寸和参数。", "请求失败，请稍后重试。", "正在加载…", "保存", "取消", "刷新", "尺寸不符，请在工作台将槽位尺寸改为小组件的尺寸。", "重要文字建议放在安全线内，画布外的内容会被裁切。",
];
const readWeb = (name) => readFileSync(new URL(`../web/${name}`, import.meta.url), "utf8");
const TEXT = { html: readWeb("index.html"), css: readWeb("styles.css"), app: readWeb("app.js"), model: readWeb("model.js"), api: readWeb("api.js") };
const ALL_FAMILIES = ["small", "medium", "large"];
const IMAGE = "iVBORw0KGgo=";
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function makeWidget(id, options = {}) {
  const views = {};
  for (const family of options.views ?? ALL_FAMILIES) {
    const width = family === "small" ? 160 : 344, height = family === "large" ? 360 : 160;
    views[family] = `<svg viewBox="0 0 ${width} ${height}" data-widget="${id}" data-family="${family}"></svg>`;
  }
  return { protocol: 1, id, name: options.name ?? id, views, defaults: options.defaults ?? { title: "默认标题" } };
}
function makeSlot(id, widgetId, version, family = "medium", params = { title: "槽位标题" }, revision = 1) {
  return { id, widgetId, version, family, params, revision };
}
function makeApi(handlers = {}) {
  const calls = { listWidgets: [], listSlots: [], preview: [], putWidget: [], putSlot: [], generate: [] };
  const api = { calls };
  for (const name of Object.keys(calls)) {
    api[name] = (...args) => {
      calls[name].push(args);
      const handler = handlers[name];
      return handler ? handler(...args) : Promise.reject(new Error(`Unexpected ${name} call`));
    };
  }
  return api;
}
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function makeFetch(handler) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const request = {
      url, method: init.method ?? "GET", headers: init.headers ?? {}, cache: init.cache,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    return handler(request, requests.length);
  };
  return { fetchImpl, requests };
}
const connectedHandlers = (widgets, slots = [], previewImage = IMAGE) => ({
  listWidgets: async () => widgets, listSlots: async () => slots, preview: async () => ({ image: previewImage }),
});
async function rejectsApi(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApiError);
    if (status !== undefined) assert.equal(error.status, status);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}
test("writer copy is used verbatim and complete", () => {
  assert.deepEqual(Object.values(COPY).sort(), [...REQUIRED_COPY].sort());
  assert.equal(FAMILY_LABELS.small, "小号");
  assert.equal(FAMILY_LABELS.medium, "中号");
  assert.equal(FAMILY_LABELS.large, "大号");
  const htmlText = [...TEXT.html.matchAll(/>([^<>]+)</g)]
    .map((match) => match[1].trim())
    .filter(Boolean);
  assert.ok(htmlText.length > 20);
  for (const text of htmlText) {
    assert.ok(REQUIRED_COPY.includes(text), `unexpected visible HTML text: ${text}`);
  }
});
test("web shell uses root-relative assets, semantic controls and safe rendering primitives", () => {
  assert.match(TEXT.html, /<html lang="zh-CN">/);
  assert.match(TEXT.html, /<title>Agent Widget<\/title>/);
  assert.match(TEXT.html, /<meta name="viewport"/);
  assert.match(TEXT.html, /<link rel="stylesheet" href="\/styles\.css">/);
  assert.match(TEXT.html, /<script type="module" src="\/app\.js"><\/script>/);
  assert.doesNotMatch(TEXT.html, /href="\.\/|src="\.\//);
  assert.doesNotMatch(TEXT.html, /<style\b|\son[a-z]+=/i);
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
    "agent-prompt",
  ]) {
    assert.match(TEXT.html, new RegExp(`id="${id}"`));
  }
  const scripts = [TEXT.app, TEXT.model, TEXT.api].join("\n");
  assert.doesNotMatch(scripts, /localStorage|sessionStorage|document\.cookie|indexedDB/);
  assert.doesNotMatch(scripts, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(scripts, /eval\s*\(|new Function|DOMParser|createContextualFragment/);
  assert.doesNotMatch(scripts, /image\/svg\+xml/);
  assert.match(TEXT.app, /data:image\/png;base64,/);
  assert.match(TEXT.app, /createElement\("img"\)|byId\("preview-image"\)/);
  assert.match(TEXT.app, /textContent/);
});
test("stylesheet keeps responsive, focus, motion and theme safeguards", () => {
  assert.match(TEXT.css, /:root\s*\{/);
  assert.match(TEXT.css, /@media \(prefers-color-scheme: dark\)/);
  assert.match(TEXT.css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(TEXT.css, /:focus-visible/);
  assert.match(TEXT.css, /overflow-x: clip/);
  assert.match(TEXT.css, /@media \(max-width: 820px\)/);
  assert.doesNotMatch(TEXT.css, /transition:\s*all/);
  assert.doesNotMatch(TEXT.css, /overflow-x:\s*hidden/);
  assert.doesNotMatch(TEXT.css, /100vw/);
  assert.match(TEXT.css, /\.canvas-wrap\.family-small/);
  assert.match(TEXT.css, /\.canvas-wrap\.family-medium/);
  assert.match(TEXT.css, /\.canvas-wrap\.family-large/);
});
test("widget parsing validates the v1 package and never executes SVG", () => {
  const valid = makeWidget("card-1", { views: ["small", "large"] });
  const parsed = parseWidget({ ...valid, extra: "ignored" });
  assert.deepEqual(Object.keys(parsed), ["protocol", "id", "name", "views", "defaults"]);
  assert.deepEqual(Object.keys(parsed.views), ["small", "large"]);
  assert.equal(parsed.extra, undefined);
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
    { ...valid, defaults: { title: 4 } },
  ];
  for (const candidate of rejects) assert.equal(parseWidget(candidate), null);
  assert.equal(parseWidget({ ...valid, name: "   " }).name, "   ");
  const hostile = makeWidget("safe");
  hostile.views.small = '<svg viewBox="0 0 160 160"><script>globalThis.pwned = true</script></svg>';
  const parsedHostile = parseWidget(hostile);
  assert.match(parsedHostile.views.small, /<script>/);
  assert.equal(parseWidgetText("{not json"), null);
  assert.deepEqual(parseWidgetText(JSON.stringify(valid)), parsed);
  assert.equal(formatWidgetSource(parsed).trim().startsWith("{"), true);
});
test("slot and helper functions merge only declared parameters", () => {
  const widget = makeWidget("merge", { defaults: { title: "标题", tone: "暖" } });
  assert.deepEqual(effectiveParams(widget, { title: "新标题", unknown: "x", tone: 7 }), { title: "新标题", tone: "暖" });
  assert.equal(pickFamily(widget, "large"), "large");
  assert.equal(pickFamily(makeWidget("no-medium", { views: ["small", "large"] }), "medium"), "small");
  assert.equal(widgetsEqual(widget, { ...widget, views: { ...widget.views } }), true);
  assert.equal(widgetsEqual(widget, makeWidget("merge", { defaults: { title: "标题", tone: "冷" } })), false);
  const grouped = groupLibrary([
    { widget: makeWidget("a"), version: 1 },
    { widget: makeWidget("a"), version: 3 },
    { widget: makeWidget("b"), version: 1 },
  ]);
  assert.deepEqual(grouped.map((group) => [group.id, group.versions.map((entry) => entry.version)]), [["a", [3, 1]], ["b", [1]]]);
  const validSlot = makeSlot("home-1", "card", 2);
  assert.deepEqual(parseSlot(validSlot), validSlot);
  assert.equal(parseSlot({ ...validSlot, revision: 0 }), null);
  assert.equal(parseSlot({ ...validSlot, id: "../home" }), null);
  assert.equal(parseSlot({ ...validSlot, family: "tiny" }), null);
  assert.equal(parseSlot({ ...validSlot, params: { title: 1 } }), null);
});
test("API client sends v1 requests with bearer auth and exact JSON bodies", async () => {
  const widget = makeWidget("sunset");
  const storedSlot = makeSlot("home-1", "sunset", 3, "medium", { title: "A" }, 4);
  const { fetchImpl, requests } = makeFetch((request) => {
    if (request.url === "/api/v1/widgets" && request.method === "GET") {
      return jsonResponse(200, { widgets: [{ widget, version: 3 }] });
    }
    if (request.url === "/api/v1/slots" && request.method === "GET") {
      return jsonResponse(200, { slots: [storedSlot] });
    }
    if (request.url === "/api/v1/preview") return jsonResponse(200, { image: IMAGE });
    if (request.url === "/api/v1/widgets" && request.method === "POST") {
      return jsonResponse(200, { widget: request.body, version: 4 });
    }
    if (request.url === "/api/v1/slots/home-1" && request.method === "PUT") {
      return jsonResponse(200, storedSlot);
    }
    if (request.url === "/api/v1/generate") {
      return jsonResponse(200, { widget: makeWidget("generated") });
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`);
  });
  const api = createApi({ fetchImpl });
  assert.deepEqual(await api.listWidgets("admin-token"), [{ widget: parseWidget(widget), version: 3 }]);
  assert.deepEqual(await api.listSlots("admin-token"), [storedSlot]);
  assert.deepEqual(await api.preview("admin-token", widget, "large", { title: "A" }), { image: IMAGE });
  const saved = await api.putWidget("admin-token", { ...widget, extra: true });
  assert.equal(saved.version, 4);
  assert.deepEqual(saved.widget, parseWidget(widget));
  assert.deepEqual(await api.putSlot("admin-token", "home-1", {
    widgetId: "sunset",
    version: 3,
    family: "medium",
    params: { title: "A" },
    expectedRevision: 4,
  }), storedSlot);
  const generated = await api.generate("admin-token", "画日落");
  assert.equal(generated.widget.id, "generated");
  assert.equal(requests.length, 6);
  for (const request of requests) {
    assert.equal(request.headers.Authorization, "Bearer admin-token");
    assert.equal(request.headers.Accept, "application/json");
  }
  assert.equal(requests.every((request) => request.url.startsWith("/api/v1/")), true);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].cache, "no-store");
  assert.equal(requests[2].body.widget.id, "sunset");
  assert.equal(requests[2].body.family, "large");
  assert.deepEqual(requests[2].body.params, { title: "A" });
  assert.equal(requests[3].headers["Content-Type"], "application/json");
  assert.equal(requests[3].body.extra, undefined);
  assert.equal(requests[4].method, "PUT");
  assert.equal(requests[4].body.expectedRevision, 4);
  assert.deepEqual(requests[5].body, { prompt: "画日落" });
});
test("API client exposes HTTP, network and malformed response failures", async () => {
  const widget = makeWidget("x");
  const apiFor = (fetchImpl) => createApi({ fetchImpl });
  await rejectsApi(apiFor(async () => jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "bad token" } })).listWidgets("t"), 401, "UNAUTHORIZED");
  await rejectsApi(apiFor(async () => jsonResponse(409, { error: { code: "CONFLICT", message: "stale" } })).putSlot("t", "home-1", {}), 409, "CONFLICT");
  await rejectsApi(apiFor(async () => { throw new TypeError("offline"); }).preview("t", widget, "medium", {}), 0, "NETWORK_ERROR");
  await rejectsApi(apiFor(async () => new Response("not json", { status: 500 })).listSlots("t"), 500, "HTTP_500");
  await rejectsApi(apiFor(async () => new Response("not json", { status: 200 })).listWidgets("t"), undefined, "INVALID_RESPONSE");
  await rejectsApi(apiFor(async () => jsonResponse(200, { image: `data:image/png;base64,${IMAGE}` })).preview("t", widget, "medium", {}), undefined, "INVALID_RESPONSE");
  await rejectsApi(apiFor(async () => jsonResponse(200, { widgets: [{ widget: { protocol: 1 }, version: 1 }] })).listWidgets("t"), undefined, "INVALID_RESPONSE");
});
test("connect loads the workspace, selects the latest version and keeps the token out of state", async () => {
  const alpha1 = makeWidget("alpha", { name: "Alpha", defaults: { title: "旧" } });
  const alpha2 = makeWidget("alpha", { name: "Alpha", defaults: { title: "新" } });
  const beta1 = makeWidget("beta", { name: "Beta" });
  const slot = makeSlot("home-1", "alpha", 1, "small", { title: "槽位" }, 2);
  const api = makeApi(connectedHandlers(
    [{ widget: alpha1, version: 1 }, { widget: beta1, version: 1 }, { widget: alpha2, version: 2 }],
    [slot],
  ));
  const studio = createStudio({ api });
  assert.equal(studio.getState().connection, "disconnected");
  assert.equal(await studio.connect("super-secret"), true);
  const state = studio.getState();
  assert.equal(state.connection, "connected");
  assert.equal(state.draft.widget.id, "alpha");
  assert.equal(state.draft.saved.version, 2);
  assert.equal(state.draft.dirty, false);
  assert.equal(state.family, "medium");
  assert.deepEqual(state.params, { title: "新" });
  assert.equal(state.preview.status, "ready");
  assert.equal(state.preview.image, IMAGE);
  assert.equal(state.slots.length, 1);
  assert.equal(state.slots[0].id, "home-1");
  assert.equal(api.calls.listWidgets[0][0], "super-secret");
  assert.equal(api.calls.listSlots[0][0], "super-secret");
  assert.equal(api.calls.preview.length, 1);
  assert.equal(api.calls.preview[0][0], "super-secret");
  assert.equal(api.calls.preview[0][2], "medium");
  assert.deepEqual(api.calls.preview[0][3], { title: "新" });
  assert.equal(JSON.stringify(state).includes("super-secret"), false);
});
test("connect reports invalid credentials, network errors and malformed data without storing a session", async () => {
  const denied = makeApi({
    listWidgets: async () => {
      throw new ApiError(403, "FORBIDDEN", "no");
    },
    listSlots: async () => [],
  });
  const deniedStudio = createStudio({ api: denied });
  assert.equal(await deniedStudio.connect("bad"), false);
  assert.equal(deniedStudio.getState().connection, "disconnected");
  assert.equal(deniedStudio.getState().errors.auth, COPY.invalidToken);
  const offline = makeApi({
    listWidgets: async () => {
      throw new ApiError(0, "NETWORK_ERROR", "offline");
    },
    listSlots: async () => [],
  });
  const offlineStudio = createStudio({ api: offline });
  assert.equal(await offlineStudio.connect("token"), false);
  assert.equal(offlineStudio.getState().errors.auth, COPY.requestFailed);
  assert.equal(offlineStudio.getState().connection, "disconnected");
  const malformed = makeApi({
    listWidgets: async () => [{ widget: { protocol: 1 }, version: 1 }],
    listSlots: async () => [],
  });
  const malformedStudio = createStudio({ api: malformed });
  assert.equal(await malformedStudio.connect("token"), false);
  assert.equal(malformedStudio.getState().errors.auth, COPY.requestFailed);
  assert.equal(await malformedStudio.connect(""), false);
  assert.equal(malformed.calls.listWidgets.length, 1);
});
test("upload and source editing stay local drafts until saved as a new version", async () => {
  let nextVersion = 1;
  const api = makeApi({
    ...connectedHandlers([], []),
    putWidget: async (token, widget) => ({ widget, version: nextVersion++ }),
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  assert.equal(studio.getState().draft, null);
  assert.equal(studio.getState().preview.status, "idle");
  const first = makeWidget("sunset", { name: "日落", defaults: { title: "你好" } });
  assert.equal(await studio.uploadWidgetText(JSON.stringify(first)), true);
  let state = studio.getState();
  assert.equal(api.calls.putWidget.length, 0);
  assert.equal(state.widgets.length, 0);
  assert.equal(state.slots.length, 0);
  assert.equal(state.draft.widget.id, "sunset");
  assert.equal(state.draft.saved, null);
  assert.equal(state.draft.dirty, true);
  assert.equal(state.draft.origin, "upload");
  assert.equal(state.family, "medium");
  assert.equal(state.preview.status, "ready");
  assert.equal(api.calls.preview.length, 1);
  assert.equal(api.calls.preview[0][1].name, "日落");
  const previewCount = api.calls.preview.length;
  assert.equal(await studio.uploadWidgetText("{broken"), false);
  assert.equal(studio.getState().errors.upload, COPY.invalidWidget);
  assert.equal(studio.getState().draft.widget.id, "sunset");
  assert.equal(await studio.uploadWidgetText(JSON.stringify({ protocol: 1, id: "sunset", name: "日落" })), false);
  assert.equal(studio.getState().errors.upload, COPY.invalidWidget);
  assert.equal(api.calls.preview.length, previewCount);
  assert.equal(await studio.saveNewVersion(), true);
  state = studio.getState();
  assert.equal(api.calls.putWidget.length, 1);
  assert.equal(api.calls.putWidget[0][0], "t");
  assert.equal(api.calls.putWidget[0][1].id, "sunset");
  assert.equal(state.widgets.length, 1);
  assert.equal(state.widgets[0].version, 1);
  assert.equal(state.draft.saved.version, 1);
  assert.equal(state.draft.dirty, false);
  assert.equal(state.notices.save, COPY.saved);
  const savedCalls = api.calls.putWidget.length;
  assert.equal(await studio.saveNewVersion(), false);
  assert.equal(api.calls.putWidget.length, savedCalls);
  assert.equal(studio.startSourceEdit(), true);
  state = studio.getState();
  assert.equal(state.sourceEditing, true);
  assert.match(state.sourceText, /"protocol": 1/);
  studio.setSourceText("{not valid json");
  assert.equal(await studio.saveSource(), false);
  assert.equal(studio.getState().errors.source, COPY.invalidWidget);
  assert.equal(studio.getState().sourceEditing, true);
  assert.equal(studio.getState().draft.widget.name, "日落");
  studio.cancelSourceEdit();
  assert.equal(studio.getState().sourceEditing, false);
  assert.equal(studio.getState().draft.widget.name, "日落");
  const edited = makeWidget("sunset", { name: "日落新版", defaults: { title: "编辑后", tone: "暖" } });
  studio.startSourceEdit();
  studio.setSourceText(JSON.stringify(edited));
  assert.equal(await studio.saveSource(), true);
  state = studio.getState();
  assert.equal(state.sourceEditing, false);
  assert.equal(state.draft.widget.name, "日落新版");
  assert.equal(state.draft.dirty, true);
  assert.deepEqual(state.params, { title: "编辑后", tone: "暖" });
  assert.equal(state.notices.save, null);
  assert.equal(state.family, "medium");
  assert.equal(api.calls.preview.at(-1)[1].name, "日落新版");
  assert.equal(await studio.saveNewVersion(), true);
  state = studio.getState();
  assert.equal(state.widgets.length, 2);
  assert.deepEqual(state.widgets.map((entry) => entry.version), [2, 1]);
  assert.equal(state.draft.saved.version, 2);
  assert.equal(state.draft.dirty, false);
  assert.equal(state.notices.save, COPY.saved);
});
test("source edits that match the saved package stay clean and server save errors preserve the draft", async () => {
  const widget = makeWidget("clean", { defaults: { title: "A" } });
  const api = makeApi({
    ...connectedHandlers([{ widget, version: 2 }]),
    putWidget: async () => {
      throw new ApiError(422, "INVALID_WIDGET", "invalid svg");
    },
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  assert.equal(studio.getState().draft.dirty, false);
  studio.startSourceEdit();
  assert.equal(await studio.saveSource(), true);
  assert.equal(studio.getState().draft.dirty, false);
  assert.equal(studio.getState().draft.saved.version, 2);
  const changed = makeWidget("clean", { defaults: { title: "B" } });
  studio.startSourceEdit();
  studio.setSourceText(JSON.stringify(changed));
  await studio.saveSource();
  assert.equal(studio.getState().draft.dirty, true);
  assert.equal(await studio.saveNewVersion(), false);
  const state = studio.getState();
  assert.equal(state.saving, false);
  assert.equal(state.errors.save, COPY.invalidWidget);
  assert.equal(state.notices.save, null);
  assert.equal(state.draft.dirty, true);
  assert.equal(state.draft.widget.defaults.title, "B");
  assert.equal(state.widgets.length, 1);
  api.putWidget = async () => {
    throw new ApiError(0, "NETWORK_ERROR", "offline");
  };
  assert.equal(await studio.saveNewVersion(), false);
  assert.equal(studio.getState().errors.save, COPY.requestFailed);
  assert.equal(studio.getState().draft.dirty, true);
});
test("parameters only override declared keys and stale preview responses are ignored", async () => {
  const widget = makeWidget("sky", { defaults: { title: "初始", tone: "暖" } });
  const pending = [deferred(), deferred(), deferred(), deferred()];
  let previewIndex = 0;
  const api = makeApi({
    listWidgets: async () => [{ widget, version: 1 }],
    listSlots: async () => [],
    preview: async () => pending[previewIndex++].promise,
  });
  const studio = createStudio({ api });
  const connecting = studio.connect("t");
  await flush();
  assert.equal(api.calls.preview.length, 1);
  assert.equal(api.calls.preview[0][2], "medium");
  assert.deepEqual(api.calls.preview[0][3], { title: "初始", tone: "暖" });
  assert.equal(studio.setParam("title", "新标题"), true);
  assert.equal(studio.setParam("title", "新标题"), false);
  assert.equal(studio.setParam("extra", "忽略"), false);
  assert.equal(studio.setParam("tone", "冷"), true);
  assert.deepEqual(studio.getState().params, { title: "新标题", tone: "冷" });
  assert.equal(studio.getState().preview.status, "idle");
  const secondPreview = studio.preview();
  await flush();
  assert.equal(api.calls.preview.length, 2);
  assert.deepEqual(api.calls.preview[1][3], { title: "新标题", tone: "冷" });
  pending[0].resolve({ image: "c3RhbGU=" });
  await flush();
  assert.equal(studio.getState().preview.status, "loading");
  assert.equal(studio.getState().preview.image, null);
  pending[1].resolve({ image: "ZnJlc2g=" });
  await secondPreview;
  await connecting;
  let state = studio.getState();
  assert.equal(state.preview.status, "ready");
  assert.equal(state.preview.image, "ZnJlc2g=");
  assert.equal(state.preview.stale, false);
  studio.setParam("title", "再次修改");
  state = studio.getState();
  assert.equal(state.preview.status, "ready");
  assert.equal(state.preview.stale, true);
  const thirdPreview = studio.preview();
  await flush();
  assert.equal(api.calls.preview.length, 3);
  studio.setParam("title", "又修改");
  pending[2].resolve({ image: "c3RhbGUy" });
  await thirdPreview;
  assert.equal(studio.getState().preview.status, "idle");
  assert.equal(studio.getState().preview.image, null);
  const fourthPreview = studio.preview();
  await flush();
  pending[3].resolve({ image: "bGF0ZXN0" });
  await fourthPreview;
  state = studio.getState();
  assert.equal(state.preview.image, "bGF0ZXN0");
  assert.equal(state.preview.stale, false);
});
test("size switching respects available views and preview failures are specific", async () => {
  const widget = makeWidget("narrow", { views: ["small", "large"] });
  let failWith = null;
  const api = makeApi({
    listWidgets: async () => [{ widget, version: 1 }],
    listSlots: async () => [],
    preview: async () => {
      if (failWith) throw failWith;
      return { image: IMAGE };
    },
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  assert.equal(studio.getState().family, "small");
  const previewCount = api.calls.preview.length;
  assert.equal(await studio.setFamily("medium"), false);
  assert.equal(api.calls.preview.length, previewCount);
  assert.equal(await studio.setFamily("large"), true);
  assert.equal(studio.getState().family, "large");
  assert.equal(api.calls.preview.at(-1)[2], "large");
  failWith = new ApiError(422, "INVALID_VIEW", "bad");
  assert.equal(await studio.preview(), false);
  assert.equal(studio.getState().preview.status, "error");
  assert.equal(studio.getState().errors.preview, COPY.previewFailed);
  failWith = new ApiError(500, "SERVER", "boom");
  assert.equal(await studio.preview(), false);
  assert.equal(studio.getState().errors.preview, COPY.requestFailed);
  failWith = new ApiError(0, "NETWORK_ERROR", "offline");
  assert.equal(await studio.preview(), false);
  assert.equal(studio.getState().errors.preview, COPY.requestFailed);
});
test("agent generation produces an editable local draft and never publishes automatically", async () => {
  const generatedWidget = makeWidget("sunset-card", { name: "日落卡片", defaults: { time: "18:30" } });
  const generation = deferred();
  const api = makeApi({
    ...connectedHandlers([], []),
    generate: async () => generation.promise,
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  const running = studio.generate("画一张日落卡片");
  assert.equal(studio.getState().generating, true);
  assert.equal(api.calls.generate.length, 1);
  assert.deepEqual(api.calls.generate[0], ["t", "画一张日落卡片"]);
  assert.equal(studio.getState().draft, null);
  generation.resolve({ widget: generatedWidget });
  assert.equal(await running, true);
  const state = studio.getState();
  assert.equal(state.generating, false);
  assert.equal(state.notices.generate, COPY.draftGenerated);
  assert.equal(state.errors.generate, null);
  assert.equal(state.draft.widget.id, "sunset-card");
  assert.equal(state.draft.saved, null);
  assert.equal(state.draft.dirty, true);
  assert.equal(state.draft.origin, "generate");
  assert.equal(state.widgets.length, 0);
  assert.equal(state.slots.length, 0);
  assert.equal(api.calls.putWidget.length, 0);
  assert.equal(api.calls.putSlot.length, 0);
  assert.equal(api.calls.preview.length, 1);
  assert.equal(api.calls.preview[0][1].name, "日落卡片");
  assert.deepEqual(state.params, { time: "18:30" });
  assert.equal(await studio.generate("   "), false);
  assert.equal(api.calls.generate.length, 1);
});
test("agent generation failures and invalid output are reported without touching the current draft", async () => {
  const existing = makeWidget("existing", { name: "已有" });
  let generateHandler = async () => {
    throw new ApiError(503, "UNAVAILABLE", "no model");
  };
  const api = makeApi({
    ...connectedHandlers([{ widget: existing, version: 1 }]),
    generate: (...args) => generateHandler(...args),
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  assert.equal(await studio.generate("prompt"), false);
  let state = studio.getState();
  assert.equal(state.generating, false);
  assert.equal(state.errors.generate, COPY.agentUnavailable);
  assert.equal(state.notices.generate, null);
  assert.equal(state.draft.widget.id, "existing");
  assert.equal(state.widgets.length, 1);
  generateHandler = async () => {
    throw new ApiError(500, "SERVER", "boom");
  };
  assert.equal(await studio.generate("prompt"), false);
  assert.equal(studio.getState().errors.generate, COPY.requestFailed);
  assert.equal(studio.getState().draft.widget.id, "existing");
  generateHandler = async () => ({ widget: { protocol: 1, id: "broken" } });
  assert.equal(await studio.generate("prompt"), false);
  state = studio.getState();
  assert.equal(state.generating, false);
  assert.equal(state.errors.generate, COPY.invalidWidget);
  assert.equal(state.draft.widget.id, "existing");
  assert.equal(state.widgets.length, 1);
  generateHandler = async () => {
    throw new ApiError(401, "UNAUTHORIZED", "expired");
  };
  assert.equal(await studio.generate("prompt"), false);
  state = studio.getState();
  assert.equal(state.connection, "disconnected");
  assert.equal(state.errors.auth, COPY.invalidToken);
  assert.equal(state.widgets.length, 0);
  assert.equal(state.draft, null);
});
test("a generated draft arriving after the user moved on is discarded", async () => {
  const existing = makeWidget("existing", { name: "已有" });
  const generation = deferred();
  const api = makeApi({
    ...connectedHandlers([{ widget: existing, version: 1 }]),
    generate: async () => generation.promise,
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  const running = studio.generate("draw");
  const replacement = makeWidget("replacement", { name: "替换" });
  assert.equal(await studio.uploadWidgetText(JSON.stringify(replacement)), true);
  generation.resolve({ widget: makeWidget("late", { name: "迟到" }) });
  assert.equal(await running, false);
  const state = studio.getState();
  assert.equal(state.generating, false);
  assert.equal(state.draft.widget.id, "replacement");
  assert.equal(state.draft.dirty, true);
  assert.equal(state.notices.generate, null);
  assert.equal(state.widgets.length, 1);
  assert.equal(state.widgets[0].widget.id, "existing");
  assert.equal(api.calls.putWidget.length, 0);
  assert.equal(api.calls.preview.at(-1)[1].id, "replacement");
});
test("a late save response updates the library but does not mark a changed draft saved", async () => {
  const save = deferred();
  const api = makeApi({
    ...connectedHandlers([], []),
    putWidget: async () => save.promise,
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  const first = makeWidget("first-draft", { name: "第一稿" });
  await studio.uploadWidgetText(JSON.stringify(first));
  const saving = studio.saveNewVersion();
  assert.equal(studio.getState().saving, true);
  assert.equal(api.calls.putWidget[0][1].id, "first-draft");
  const second = makeWidget("second-draft", { name: "第二稿" });
  await studio.uploadWidgetText(JSON.stringify(second));
  save.resolve({ widget: first, version: 1 });
  assert.equal(await saving, true);
  const state = studio.getState();
  assert.equal(state.saving, false);
  assert.equal(state.widgets.some((entry) => entry.widget.id === "first-draft" && entry.version === 1), true);
  assert.equal(state.draft.widget.id, "second-draft");
  assert.equal(state.draft.saved, null);
  assert.equal(state.draft.dirty, true);
  assert.equal(state.notices.save, null);
});
test("late refresh responses cannot roll back a confirmed save or slot apply", async () => {
  const alpha1 = makeWidget("alpha");
  const alpha2 = makeWidget("alpha", { name: "Alpha 2", defaults: { title: "新" } });
  let widgets = [{ widget: alpha1, version: 1 }];
  let slots = [];
  let pendingRefresh = null;
  const api = makeApi({
    listWidgets: async () => pendingRefresh ? pendingRefresh.widgets.promise : widgets,
    listSlots: async () => pendingRefresh ? pendingRefresh.slots.promise : slots,
    preview: async () => ({ image: IMAGE }),
    putWidget: async (token, widget) => {
      const entry = { widget, version: 2 };
      widgets = [...widgets, entry];
      return entry;
    },
    putSlot: async (token, slotId, payload) => {
      const saved = { id: slotId, widgetId: payload.widgetId, version: payload.version, family: payload.family, params: payload.params, revision: payload.expectedRevision === 0 ? 1 : payload.expectedRevision + 1 };
      slots = [...slots.filter((slot) => slot.id !== slotId), saved];
      return saved;
    },
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  pendingRefresh = { widgets: deferred(), slots: deferred() };
  const staleRefresh = studio.refresh();
  await flush();
  await studio.uploadWidgetText(JSON.stringify(alpha2));
  assert.equal(await studio.saveNewVersion(), true);
  assert.equal(studio.getState().widgets.some((entry) => entry.version === 2), true);
  pendingRefresh.widgets.resolve([{ widget: alpha1, version: 1 }]);
  pendingRefresh.slots.resolve([]);
  assert.equal(await staleRefresh, false);
  let state = studio.getState();
  assert.equal(state.loading, false);
  assert.equal(state.widgets.some((entry) => entry.version === 2), true);
  assert.equal(state.draft.saved.version, 2);
  assert.equal(await studio.createSlot("home-1"), true);
  studio.setParam("title", "已应用");
  pendingRefresh = { widgets: deferred(), slots: deferred() };
  const staleApplyRefresh = studio.refresh();
  await flush();
  assert.equal(await studio.applySlot(), true);
  pendingRefresh.widgets.resolve([{ widget: alpha1, version: 1 }]);
  pendingRefresh.slots.resolve([{ id: "home-1", widgetId: "alpha", version: 1, family: "medium", params: { title: "旧" }, revision: 1 }]);
  assert.equal(await staleApplyRefresh, false);
  state = studio.getState();
  assert.equal(state.slots.find((slot) => slot.id === "home-1").revision, 2);
  assert.equal(state.slots.find((slot) => slot.id === "home-1").params.title, "已应用");
  assert.equal(state.widgets.some((entry) => entry.version === 2), true);
  studio.setParam("title", "再次应用");
  assert.equal(await studio.applySlot(), true);
  assert.equal(api.calls.putSlot.at(-1)[2].expectedRevision, 2);
});
test("stale file reads cannot enter a new session or replace a newer upload", async () => {
  const existing = makeWidget("existing", { name: "已有" });
  const api = makeApi({ ...connectedHandlers([{ widget: existing, version: 1 }]), preview: async () => ({ image: IMAGE }) });
  const studio = createStudio({ api });
  await studio.connect("t-one");
  const oldRead = deferred();
  const oldUpload = studio.uploadFile({ text: () => oldRead.promise });
  studio.disconnect();
  await studio.connect("t-two");
  const previewsBefore = api.calls.preview.length;
  oldRead.resolve(JSON.stringify(makeWidget("stale-session", { name: "旧会话" })));
  assert.equal(await oldUpload, false);
  assert.equal(studio.getState().draft.widget.id, "existing");
  assert.equal(studio.getState().widgets[0].widget.id, "existing");
  assert.equal(api.calls.preview.length, previewsBefore);
  const firstRead = deferred();
  const secondRead = deferred();
  const firstUpload = studio.uploadFile({ text: () => firstRead.promise });
  const secondUpload = studio.uploadFile({ text: () => secondRead.promise });
  secondRead.resolve(JSON.stringify(makeWidget("fresh-file", { name: "新文件" })));
  assert.equal(await secondUpload, true);
  firstRead.resolve(JSON.stringify(makeWidget("old-file", { name: "旧文件" })));
  assert.equal(await firstUpload, false);
  const state = studio.getState();
  assert.equal(state.draft.widget.id, "fresh-file");
  assert.equal(state.errors.upload, null);
  assert.equal(api.calls.preview.at(-1)[1].id, "fresh-file");
  assert.equal(api.calls.preview.some((call) => call[1].id === "old-file"), false);
  assert.equal(api.calls.putWidget.length, 0);
});
test("whitespace-only widget names connect and remain unchanged", async () => {
  const blank = { ...makeWidget("blank-name"), name: "   " };
  const api = makeApi(connectedHandlers([{ widget: blank, version: 1 }]));
  const studio = createStudio({ api });
  assert.equal(await studio.connect("t"), true);
  const state = studio.getState();
  assert.equal(state.connection, "connected");
  assert.equal(state.errors.auth, null);
  assert.equal(state.draft.widget.name, "   ");
  assert.equal(state.widgets[0].widget.name, "   ");
  assert.equal(state.preview.status, "ready");
});
test("slot selection loads bound version, parameters and family", async () => {
  const alpha1 = makeWidget("alpha", { name: "Alpha", defaults: { title: "默认1", tone: "暖" } });
  const alpha2 = makeWidget("alpha", { name: "Alpha", defaults: { title: "默认2", tone: "暖" } });
  const api = makeApi(connectedHandlers([{ widget: alpha1, version: 1 }, { widget: alpha2, version: 2 }], [
    makeSlot("home-1", "alpha", 1, "small", { title: "槽位一", ignored: "x" }, 3),
    makeSlot("work-1", "alpha", 2, "medium", {}, 1),
  ]));
  const studio = createStudio({ api });
  await studio.connect("t");
  assert.equal(studio.getState().draft.saved.version, 2);
  assert.equal(await studio.selectSlot("home-1"), true);
  let state = studio.getState();
  assert.deepEqual({ slot: state.selectedSlotId, version: state.draft.saved.version, family: state.family, params: state.params, dirty: state.draft.dirty }, { slot: "home-1", version: 1, family: "small", params: { title: "槽位一", tone: "暖" }, dirty: false });
  assert.deepEqual({ id: api.calls.preview.at(-1)[1].id, family: api.calls.preview.at(-1)[2], params: api.calls.preview.at(-1)[3] }, { id: "alpha", family: "small", params: { title: "槽位一", tone: "暖" } });
  assert.equal(await studio.selectEntry("alpha", 2), true);
  state = studio.getState();
  assert.deepEqual({ slot: state.selectedSlotId, version: state.draft.saved.version, id: state.draft.widget.id, family: state.family, params: state.params }, { slot: "home-1", version: 2, id: "alpha", family: "small", params: { title: "默认2", tone: "暖" } });
  assert.equal(await studio.selectSlot("work-1"), true);
  state = studio.getState();
  assert.deepEqual({ slot: state.selectedSlotId, family: state.family, params: state.params }, { slot: "work-1", family: "medium", params: { title: "默认2", tone: "暖" } });
  assert.equal(await studio.selectEntry("missing", 1), false);
  assert.equal(await studio.selectSlot("missing"), false);
});
test("slot create and apply send the saved version, merged params and expected revision", async () => {
  const alpha = makeWidget("alpha", { defaults: { title: "默认", tone: "暖" } });
  const slots = [makeSlot("home-1", "alpha", 1, "small", { title: "旧" }, 1), makeSlot("work-1", "alpha", 2, "medium", { title: "旧" }, 2)];
  const api = makeApi({
    ...connectedHandlers([{ widget: alpha, version: 2 }, { widget: alpha, version: 3 }], slots),
    putSlot: async (token, slotId, payload) => ({ id: slotId, widgetId: payload.widgetId, version: payload.version, family: payload.family, params: payload.params, revision: payload.expectedRevision === 0 ? 1 : payload.expectedRevision + 1 }),
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  assert.equal(await studio.createSlot("bad name"), false);
  assert.equal(api.calls.putSlot.length, 0);
  assert.equal(await studio.createSlot("new-1"), true);
  let state = studio.getState();
  const newSlotCall = api.calls.putSlot[0];
  assert.equal(newSlotCall[1], "new-1");
  assert.deepEqual(newSlotCall[2], {
    widgetId: "alpha",
    version: 3,
    family: "medium",
    params: { title: "默认", tone: "暖" },
    expectedRevision: 0,
  });
  assert.equal(state.selectedSlotId, "new-1");
  assert.equal(state.notices.slot, COPY.slotSaved);
  assert.equal(state.slots.find((slot) => slot.id === "new-1").revision, 1);
  assert.equal(await studio.selectSlot("work-1"), true);
  studio.setParam("title", "更新");
  assert.equal(await studio.setFamily("large"), true);
  assert.equal(state.notices.slot, null);
  assert.equal(await studio.applySlot(), true);
  state = studio.getState();
  const applyCall = api.calls.putSlot[1];
  assert.equal(applyCall[1], "work-1");
  assert.deepEqual(applyCall[2], { widgetId: "alpha", version: 2, family: "large", params: { title: "更新", tone: "暖" }, expectedRevision: 2 });
  assert.equal(state.slots.find((slot) => slot.id === "work-1").revision, 3);
  assert.equal(state.selectedSlotId, "work-1");
  assert.equal(state.notices.slot, COPY.slotSaved);
  assert.equal(state.applying, false);
  assert.equal(state.family, "large");
  const callsBeforeDirtyAttempt = api.calls.putSlot.length;
  studio.startSourceEdit();
  studio.setSourceText(JSON.stringify(makeWidget("alpha", { defaults: { title: "改动", tone: "暖" } })));
  await studio.saveSource();
  assert.equal(studio.getState().draft.dirty, true);
  assert.equal(await studio.applySlot(), false);
  assert.equal(api.calls.putSlot.length, callsBeforeDirtyAttempt);
});
test("slot conflict and size errors are explicit and refresh enables retry with the new revision", async () => {
  const alpha = makeWidget("alpha");
  let slots = [makeSlot("home-1", "alpha", 1, "medium", { title: "旧" }, 2)];
  let putHandler = async () => { throw new ApiError(409, "CONFLICT", "revision stale"); };
  const api = makeApi({ ...connectedHandlers([{ widget: alpha, version: 1 }], slots), putSlot: (...args) => putHandler(...args) });
  const studio = createStudio({ api });
  await studio.connect("t");
  await studio.selectSlot("home-1");
  assert.equal(await studio.applySlot(), false);
  let state = studio.getState();
  assert.equal(state.applying, false);
  assert.equal(state.errors.slot, COPY.slotConflict);
  assert.equal(state.notices.slot, null);
  assert.equal(state.slots[0].revision, 2);
  slots[0] = makeSlot("home-1", "alpha", 1, "medium", { title: "外部更新" }, 7);
  assert.equal(await studio.refresh(), true);
  state = studio.getState();
  assert.equal(state.errors.slot, null);
  assert.equal(state.selectedSlotId, "home-1");
  assert.equal(state.slots[0].revision, 7);
  let retryPayload = null;
  putHandler = async (token, slotId, payload) => {
    retryPayload = payload;
    return { id: slotId, widgetId: payload.widgetId, version: payload.version, family: payload.family, params: payload.params, revision: payload.expectedRevision + 1 };
  };
  assert.equal(await studio.applySlot(), true);
  assert.equal(retryPayload.expectedRevision, 7);
  assert.equal(studio.getState().notices.slot, COPY.slotSaved);
  putHandler = async () => { throw new ApiError(422, "UNSUPPORTED_FAMILY", "missing view"); };
  assert.equal(await studio.applySlot(), false);
  assert.equal(studio.getState().errors.slot, COPY.sizeMismatch);
  putHandler = async () => { throw new ApiError(422, "INVALID_PARAMS", "Invalid params: parameter title exceeds 512 characters"); };
  assert.equal(await studio.applySlot(), false);
  assert.equal(studio.getState().errors.slot, COPY.previewFailed);
  assert.notEqual(studio.getState().errors.slot, COPY.sizeMismatch);
});
test("INVALID_PARAMS with a parameter named family is not reported as a size mismatch", async () => {
  const widget = makeWidget("named-family", { defaults: { family: "默认" } });
  let putHandler = async () => { throw new ApiError(422, "INVALID_PARAMS", 'Invalid params: parameter "family" exceeds 512 characters'); };
  const api = makeApi({ ...connectedHandlers([{ widget, version: 1 }], []), putSlot: (...args) => putHandler(...args) });
  const studio = createStudio({ api });
  await studio.connect("t");
  assert.equal(await studio.createSlot("home-1"), false);
  assert.equal(studio.getState().errors.slot, COPY.previewFailed);
  assert.notEqual(studio.getState().errors.slot, COPY.sizeMismatch);
  putHandler = async () => { throw new ApiError(422, "UNSUPPORTED_FAMILY", "missing view"); };
  assert.equal(await studio.createSlot("home-1"), false);
  assert.equal(studio.getState().errors.slot, COPY.sizeMismatch);
});
test("slot apply race cannot overwrite newer form edits or a newly selected slot", async () => {
  const alpha = makeWidget("alpha", { defaults: { title: "默认" } });
  const beta = makeWidget("beta", { defaults: { title: "乙" } });
  const slots = [makeSlot("home-1", "alpha", 1, "medium", { title: "旧" }, 1), makeSlot("work-1", "beta", 1, "small", { title: "乙槽" }, 4)];
  const firstApply = deferred();
  let applyCount = 0;
  const api = makeApi({
    ...connectedHandlers([{ widget: alpha, version: 1 }, { widget: beta, version: 1 }], slots),
    putSlot: async (token, slotId, payload) => {
      applyCount++;
      return applyCount === 1 ? firstApply.promise : { id: slotId, widgetId: payload.widgetId, version: payload.version, family: payload.family, params: payload.params, revision: payload.expectedRevision + 1 };
    },
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  await studio.selectSlot("home-1");
  const applying = studio.applySlot();
  await flush();
  assert.equal(api.calls.putSlot.length, 1);
  const listCalls = api.calls.listWidgets.length;
  assert.equal(await studio.refresh(), false);
  assert.equal(api.calls.listWidgets.length, listCalls);
  studio.setParam("title", "保存期间的新值");
  firstApply.resolve({ id: "home-1", widgetId: "alpha", version: 1, family: "medium", params: { title: "旧" }, revision: 2 });
  assert.equal(await applying, true);
  let state = studio.getState();
  assert.equal(state.slots.find((slot) => slot.id === "home-1").revision, 2);
  assert.equal(state.params.title, "保存期间的新值");
  assert.equal(state.notices.slot, null);
  assert.equal(state.selectedSlotId, "home-1");
  let secondResolve;
  api.putSlot = (...args) => {
    api.calls.putSlot.push(args);
    return new Promise((resolve) => { secondResolve = resolve; });
  };
  const applyingSecond = studio.applySlot();
  await flush();
  assert.equal(studio.getState().applying, true);
  await studio.selectSlot("work-1");
  assert.equal(studio.getState().selectedSlotId, "work-1");
  assert.equal(studio.getState().draft.widget.id, "beta");
  secondResolve({ id: "home-1", widgetId: "alpha", version: 1, family: "medium", params: { title: "保存期间的新值" }, revision: 3 });
  assert.equal(await applyingSecond, true);
  state = studio.getState();
  assert.equal(state.slots.find((slot) => slot.id === "home-1").revision, 3);
  assert.equal(state.selectedSlotId, "work-1");
  assert.equal(state.draft.widget.id, "beta");
  assert.equal(state.family, "small");
  assert.equal(state.notices.slot, null);
});
test("refresh reloads data, expires auth on 401 and ignores stale responses across reconnect", async () => {
  const first = makeWidget("first", { name: "一" });
  const second = makeWidget("second", { name: "二" });
  let widgets = [{ widget: first, version: 1 }];
  let slots = [];
  let refreshDeferred = null;
  const api = makeApi({
    ...connectedHandlers(widgets, slots),
    listWidgets: async () => {
      if (refreshDeferred) return refreshDeferred.promise;
      return widgets;
    },
    listSlots: async () => slots,
    preview: async () => ({ image: IMAGE }),
  });
  const studio = createStudio({ api });
  await studio.connect("token-one");
  refreshDeferred = deferred();
  const staleRefresh = studio.refresh();
  await flush();
  assert.equal(studio.getState().loading, true);
  studio.disconnect();
  assert.equal(studio.getState().connection, "disconnected");
  assert.equal(studio.getState().widgets.length, 0);
  assert.equal(studio.getState().draft, null);
  widgets = [{ widget: second, version: 2 }];
  api.listWidgets = async () => widgets;
  api.listSlots = async () => slots;
  await studio.connect("token-two");
  assert.equal(studio.getState().draft.widget.id, "second");
  refreshDeferred.resolve([{ widget: first, version: 1 }]);
  assert.equal(await staleRefresh, false);
  assert.equal(studio.getState().draft.widget.id, "second");
  assert.equal(studio.getState().widgets.length, 1);
  api.listSlots = async () => {
    throw new ApiError(401, "UNAUTHORIZED", "expired");
  };
  assert.equal(await studio.refresh(), false);
  const state = studio.getState();
  assert.equal(state.connection, "disconnected");
  assert.equal(state.errors.auth, COPY.invalidToken);
  assert.equal(state.widgets.length, 0);
  assert.equal(state.draft, null);
});
test("pending preview and save responses are ignored after disconnect", async () => {
  const widget = makeWidget("alpha");
  const pendingPreview = deferred();
  const save = deferred();
  let previewCalls = 0;
  const api = makeApi({
    listWidgets: async () => [{ widget, version: 1 }],
    listSlots: async () => [],
    preview: async () => {
      previewCalls++;
      return previewCalls === 1 ? { image: IMAGE } : pendingPreview.promise;
    },
    putWidget: async () => save.promise,
  });
  const studio = createStudio({ api });
  await studio.connect("t");
  const uploading = studio.uploadWidgetText(JSON.stringify(makeWidget("beta")));
  assert.equal(studio.getState().draft.widget.id, "beta");
  const saving = studio.saveNewVersion();
  assert.equal(studio.getState().saving, true);
  studio.disconnect();
  pendingPreview.resolve({ image: "bGF0ZQ==" });
  save.resolve({ widget: makeWidget("beta"), version: 1 });
  await flush();
  await uploading;
  assert.equal(await saving, false);
  const state = studio.getState();
  assert.equal(state.connection, "disconnected");
  assert.equal(state.preview.status, "idle");
  assert.equal(state.preview.image, null);
  assert.equal(state.widgets.length, 0);
  assert.equal(state.saving, false);
});
test("auth expiry during preview clears the session and ignores other pending work", async () => {
  const widget = makeWidget("alpha");
  const generation = deferred();
  let previewCalls = 0;
  const api = makeApi({ ...connectedHandlers([{ widget, version: 1 }]), preview: async () => { previewCalls++; if (previewCalls === 1) return { image: IMAGE }; throw new ApiError(401, "UNAUTHORIZED", "expired"); }, generate: async () => generation.promise });
  const studio = createStudio({ api });
  await studio.connect("t");
  const generating = studio.generate("prompt");
  assert.equal(await studio.preview(), false);
  generation.resolve({ widget: makeWidget("late") });
  await flush();
  const state = studio.getState();
  assert.equal(state.connection, "disconnected");
  assert.equal(state.errors.auth, COPY.invalidToken);
  assert.equal(state.generating, false);
  assert.equal(state.draft, null);
  assert.equal(state.widgets.length, 0);
  assert.equal(await generating, false);
});
