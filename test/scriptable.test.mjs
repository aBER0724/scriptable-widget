import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const scriptPath = path.resolve(import.meta.dirname, "..", "scriptable", "AgentWidget.js");
const scriptSource = readFileSync(scriptPath, "utf8");

const COPY = {
  appTitle: "Agent Widget",
  connect: "连接工作台",
  serverAddress: "服务器地址",
  deviceToken: "设备令牌",
  save: "保存",
  cancel: "取消",
  refresh: "刷新",
  missingSlot: "请在小组件参数中填写工作台里的槽位名。",
  offline: "当前离线",
  showingCached: "显示上次同步的内容",
  syncFailed: "同步失败，请稍后重试。",
  invalidSnapshot: "快照无效，请重新同步。",
  notConfigured: "请先在 Scriptable 中运行脚本，连接工作台。",
  familyMismatch: "尺寸不符，请在工作台将槽位尺寸改为小组件的尺寸。",
  authFailed: "令牌无效或权限不足，请核对令牌。"
};

const FAMILY_PIXELS = {
  small: [320, 320],
  medium: [688, 320],
  large: [688, 720]
};

function makePngBase64(width, height, color = "#ff0000") {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`;
  return new Resvg(svg).render().asPng().toString("base64");
}

function makePngForFamily(family, color) {
  const [width, height] = FAMILY_PIXELS[family];
  return makePngBase64(width, height, color);
}

function makeSnapshot({ slotId, revision, family, image }) {
  return { protocol: 1, slotId, revision, family, image };
}

function collectTexts(widget) {
  const texts = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.kind === "text") texts.push(node.text);
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };
  visit(widget);
  return texts;
}

function collectImages(widget) {
  const images = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.kind === "image" && node.image) images.push(node);
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };
  visit(widget);
  return images;
}

function collectRefreshButtons(widget) {
  const titles = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.kind === "refreshButton") titles.push(node.title);
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };
  visit(widget);
  return titles;
}

function normalizePath(input) {
  const parts = String(input).split("/").filter(Boolean);
  return `/${parts.join("/")}`;
}

function createScriptableHost(options = {}) {
  const keychain = new Map();
  const files = new Map();
  const directories = new Set(["/mock/Documents"]);
  const requests = [];
  const alerts = [];
  const logs = [];
  const alertResponses = [];
  const host = {
    keychain,
    files,
    directories,
    requests,
    alerts,
    logs,
    alertResponses,
    widgets: [],
    widget: null,
    preview: null,
    completed: false,
    requestHandler: options.requestHandler || (async () => { throw new Error("offline"); }),
    disableInteractive: Boolean(options.disableInteractive),
    activeRun: null,
    queueAlert(response) {
      alertResponses.push(response);
    },
    cacheEntries() {
      const entries = [];
      for (const [filePath, content] of files.entries()) {
        if (!filePath.startsWith("/mock/Documents/AgentWidgetCache/")) continue;
        entries.push({ path: filePath, content, parsed: JSON.parse(content) });
      }
      return entries;
    },
    async run(runOptions = {}) {
      const runsInWidget = runOptions.runsInWidget !== false;
      const runState = { requests: [], logs: [], alerts: [] };
      host.activeRun = runState;
      host.widget = null;
      host.preview = null;
      host.completed = false;
      const runConfig = {
        runsInWidget,
        widgetFamily: runsInWidget ? (runOptions.widgetFamily || "medium") : null
      };
      const runArgs = {
        widgetParameter: runOptions.widgetParameter ?? null,
        queryParameters: runOptions.queryParameters || {},
        widgetAction: runOptions.widgetAction ?? null
      };
      const context = createContext(runConfig, runArgs);
      const wrapped = `(async () => {\n${scriptSource}\n})()`;
      const script = new vm.Script(wrapped, { filename: "AgentWidget.js" });
      await script.runInContext(context);
      return {
        widget: host.widget,
        preview: host.preview,
        completed: host.completed,
        requests: runState.requests,
        logs: runState.logs,
        alerts: runState.alerts
      };
    }
  };

  const keychainApi = {
    contains(key) { return keychain.has(key); },
    get(key) {
      if (!keychain.has(key)) throw new Error(`Keychain key not found: ${key}`);
      return keychain.get(key);
    },
    set(key, value) { keychain.set(key, String(value)); },
    remove(key) { keychain.delete(key); }
  };

  const fileManagerApi = {
    documentsDirectory() { return "/mock/Documents"; },
    joinPath(lhs, rhs) { return normalizePath(`${lhs}/${rhs}`); },
    fileExists(filePath) {
      const target = normalizePath(filePath);
      return files.has(target) || directories.has(target);
    },
    isDirectory(filePath) { return directories.has(normalizePath(filePath)); },
    createDirectory(filePath, intermediateDirectories) {
      const target = normalizePath(filePath);
      if (intermediateDirectories) {
        const parts = target.split("/").filter(Boolean);
        let current = "";
        for (const part of parts) {
          current += `/${part}`;
          directories.add(current);
        }
      } else {
        directories.add(target);
      }
    },
    readString(filePath) {
      const target = normalizePath(filePath);
      if (!files.has(target)) throw new Error(`File not found: ${target}`);
      return files.get(target);
    },
    writeString(filePath, content) {
      const target = normalizePath(filePath);
      const parent = target.slice(0, target.lastIndexOf("/")) || "/";
      if (!directories.has(parent)) throw new Error(`Directory not found: ${parent}`);
      files.set(target, String(content));
    },
    remove(filePath) {
      const target = normalizePath(filePath);
      files.delete(target);
      directories.delete(target);
    }
  };

  class MockAlert {
    constructor() {
      this.title = "";
      this.message = "";
      this.fields = [];
      this.actions = [];
      this.cancelActions = [];
    }
    addTextField(placeholder, text) {
      const field = { placeholder, text: text == null ? "" : String(text), secure: false };
      this.fields.push(field);
      return field;
    }
    addSecureTextField(placeholder, text) {
      const field = { placeholder, text: text == null ? "" : String(text), secure: true };
      this.fields.push(field);
      return field;
    }
    addAction(title) { this.actions.push(title); }
    addCancelAction(title) { this.cancelActions.push(title); }
    textFieldValue(index) { return this.fields[index] ? this.fields[index].text : ""; }
    async presentAlert() {
      const snapshot = {
        title: this.title,
        message: this.message,
        fields: this.fields.map((field) => ({ ...field })),
        actions: this.actions.slice(),
        cancelActions: this.cancelActions.slice()
      };
      alerts.push(snapshot);
      if (host.activeRun) host.activeRun.alerts.push(snapshot);
      let response = alertResponses.shift();
      if (typeof response === "function") response = response(snapshot);
      if (!response) throw new Error("No queued alert response");
      if (Array.isArray(response.values)) {
        response.values.forEach((value, index) => {
          if (this.fields[index]) this.fields[index].text = String(value);
        });
      }
      return typeof response.index === "number" ? response.index : 0;
    }
    present() { return this.presentAlert(); }
  }

  class MockSize {
    constructor(width, height) {
      this.width = width;
      this.height = height;
    }
  }

  class MockColor {
    constructor(hex, alpha) {
      this.hex = hex;
      this.alpha = alpha;
    }
    static dynamic(light, dark) { return { light, dark }; }
  }

  class MockFont {
    constructor(name, size) {
      this.name = name;
      this.size = size;
    }
    static systemFont(size) { return new MockFont("system", size); }
    static boldSystemFont(size) { return new MockFont("bold", size); }
  }

  class MockData {
    constructor(buffer) { this.buffer = buffer; }
    static fromBase64String(value) {
      if (typeof value !== "string" || value.length % 4 !== 0) return null;
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
      return new MockData(Buffer.from(value, "base64"));
    }
    getBytes() { return Array.from(this.buffer); }
    toBase64String() { return this.buffer.toString("base64"); }
  }

  class MockImage {
    constructor(width, height, buffer) {
      this.size = new MockSize(width, height);
      this.buffer = buffer;
    }
    static fromData(data) {
      if (!data || !data.buffer) return null;
      const buffer = data.buffer;
      if (buffer.length < 24) return null;
      const signature = [137, 80, 78, 71, 13, 10, 26, 10];
      for (let index = 0; index < signature.length; index += 1) {
        if (buffer[index] !== signature[index]) return null;
      }
      if (buffer.toString("ascii", 12, 16) !== "IHDR") return null;
      if (!buffer.includes(Buffer.from("IEND"))) return null;
      return new MockImage(buffer.readUInt32BE(16), buffer.readUInt32BE(20), buffer);
    }
  }

  class MockWidgetText {
    constructor(text) {
      this.kind = "text";
      this.text = String(text);
      this.font = null;
      this.textColor = null;
    }
    centerAlignText() { this.centered = true; }
    leftAlignText() { this.centered = false; }
    minimumScaleFactor(value) { this.minimumScaleFactor = value; }
    lineLimit(value) { this.lineLimit = value; }
  }

  class MockWidgetImage {
    constructor(image) {
      this.kind = "image";
      this.image = image;
      this.imageSize = null;
      this.resizable = true;
      this.cornerRadius = 0;
      this.filling = false;
      this.fitting = false;
    }
    applyFillingContentMode() { this.filling = true; this.fitting = false; }
    applyFittingContentMode() { this.fitting = true; this.filling = false; }
  }

  class MockWidgetStack {
    constructor(kind = "stack") {
      this.kind = kind;
      this.children = [];
      this.action = null;
      this.padding = null;
      this.backgroundImage = null;
      this.backgroundColor = null;
      this.url = null;
      this.layout = "horizontal";
      this.size = new MockSize(0, 0);
      this.spacing = 0;
      if (host.disableInteractive) {
        this.setAction = undefined;
        this.addRefreshButton = undefined;
      }
    }
    addStack() {
      const stack = new MockWidgetStack();
      this.children.push(stack);
      return stack;
    }
    addImage(image) {
      const element = new MockWidgetImage(image);
      this.children.push(element);
      return element;
    }
    addText(text) {
      const element = new MockWidgetText(text);
      this.children.push(element);
      return element;
    }
    addSpacer(length = null) {
      const element = { kind: "spacer", length };
      this.children.push(element);
      return element;
    }
    setAction(title, options) {
      this.action = { title, options };
    }
    addRefreshButton(title) {
      const control = { kind: "refreshButton", title };
      this.children.push(control);
      return control;
    }
    setPadding(top, leading, bottom, trailing) {
      this.padding = { top, leading, bottom, trailing };
    }
    useDefaultPadding() { this.padding = "default"; }
    layoutVertically() { this.layout = "vertical"; }
    layoutHorizontally() { this.layout = "horizontal"; }
    centerAlignContent() { this.alignment = "center"; }
    topAlignContent() { this.alignment = "top"; }
    bottomAlignContent() { this.alignment = "bottom"; }
  }

  class MockListWidget extends MockWidgetStack {
    constructor() {
      super("listWidget");
      this.refreshAfterDate = null;
    }
    async presentSmall() { host.preview = { family: "small", widget: this }; }
    async presentMedium() { host.preview = { family: "medium", widget: this }; }
    async presentLarge() { host.preview = { family: "large", widget: this }; }
  }

  class MockRequest {
    constructor(url) {
      this.url = url;
      this.method = "GET";
      this.headers = {};
      this.timeoutInterval = 60;
      this.response = null;
    }
    async loadString() {
      const record = {
        url: this.url,
        method: this.method,
        headers: { ...this.headers },
        timeoutInterval: this.timeoutInterval
      };
      requests.push(record);
      if (host.activeRun) host.activeRun.requests.push(record);
      const response = await host.requestHandler(record);
      this.response = {
        statusCode: response.statusCode,
        headers: response.headers || {},
        url: this.url
      };
      if (typeof response.body === "string") return response.body;
      return JSON.stringify(response.body ?? null);
    }
  }

  function formatLog(args) {
    return args.map((value) => {
      if (value instanceof Error) return value.message;
      if (typeof value === "string") return value;
      try { return JSON.stringify(value); } catch (error) { return String(value); }
    }).join(" ");
  }

  function createContext(runConfig, runArgs) {
    const log = (level) => (...args) => {
      const line = formatLog(args);
      logs.push({ level, line });
      if (host.activeRun) host.activeRun.logs.push({ level, line });
    };
    const sandbox = {
      URL,
      Alert: MockAlert,
      Color: MockColor,
      Font: MockFont,
      Size: MockSize,
      Data: MockData,
      Image: MockImage,
      Keychain: keychainApi,
      FileManager: fileManagerApi,
      Request: MockRequest,
      ListWidget: MockListWidget,
      Script: {
        setWidget(widget) {
          host.widget = widget;
          host.widgets.push(widget);
        },
        complete() { host.completed = true; }
      },
      URLScheme: {
        forRunningScript() { return "scriptable:///run/AgentWidget"; }
      },
      config: runConfig,
      args: runArgs,
      console: {
        log: log("log"),
        warn: log("warn"),
        error: log("error")
      }
    };
    return vm.createContext(sandbox);
  }

  if (options.initialKeychain) {
    for (const [key, value] of Object.entries(options.initialKeychain)) {
      keychain.set(key, value);
    }
  }
  return host;
}

function configuredHost(token = "token-a", server = "https://work.example") {
  const host = createScriptableHost();
  host.keychain.set("agent-widget.server", server);
  host.keychain.set("agent-widget.token", token);
  return host;
}

function snapshotResponse(snapshot) {
  return { statusCode: 200, body: JSON.stringify(snapshot) };
}

export { COPY, createScriptableHost, collectTexts, collectImages, collectRefreshButtons, makePngBase64, makePngForFamily, makeSnapshot };

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  test("first run configures HTTPS server and token in Keychain and previews medium", async () => {
    const host = createScriptableHost();
    const png = makePngForFamily("medium", "#123456");
    host.requestHandler = async () => snapshotResponse(makeSnapshot({
      slotId: "slot-a",
      revision: 1,
      family: "medium",
      image: png
    }));
    host.queueAlert({ index: 0, values: ["https://work.example/", "device-token-1"] });
    const result = await host.run({ runsInWidget: false, widgetParameter: "slot-a" });

    assert.equal(result.alerts.length, 1);
    assert.equal(result.alerts[0].title, COPY.appTitle);
    assert.equal(result.alerts[0].message, COPY.connect);
    assert.deepEqual(result.alerts[0].fields.map((field) => field.placeholder), [COPY.serverAddress, COPY.deviceToken]);
    assert.equal(result.alerts[0].fields[1].secure, true);
    assert.deepEqual(result.alerts[0].actions, [COPY.save]);
    assert.deepEqual(result.alerts[0].cancelActions, [COPY.cancel]);
    assert.equal(host.keychain.get("agent-widget.server"), "https://work.example");
    assert.equal(host.keychain.get("agent-widget.token"), "device-token-1");
    assert.equal(result.requests.length, 1);
    assert.equal(result.requests[0].url, "https://work.example/api/v1/slots/slot-a/snapshot?family=medium");
    assert.equal(result.preview.family, "medium");
    assert.equal(result.widget.backgroundImage, null);
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(png, "base64"));
    assert.equal(result.completed, true);
  });

  test("config rejects non-HTTPS input and cancel stores nothing", async () => {
    const host = createScriptableHost();
    host.queueAlert({ index: 0, values: ["http://insecure.example", "token-x"] });
    host.queueAlert({ index: -1 });
    const result = await host.run({ runsInWidget: false });

    assert.equal(result.alerts.length, 2);
    assert.equal(result.alerts[1].fields[0].text, "http://insecure.example");
    assert.equal(host.keychain.size, 0);
    assert.equal(result.requests.length, 0);
    assert.equal(result.preview, null);
    assert.equal(result.completed, true);
  });

  test("automatic redraw requests actual family and renders full-bleed artwork with refresh action", async () => {
    const host = configuredHost();
    const png = makePngForFamily("medium", "#224466");
    host.requestHandler = async () => snapshotResponse(makeSnapshot({
      slotId: "slot-a",
      revision: 1,
      family: "medium",
      image: png
    }));
    const result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });

    assert.equal(result.requests.length, 1);
    const request = result.requests[0];
    assert.equal(request.method, "GET");
    assert.equal(request.url, "https://work.example/api/v1/slots/slot-a/snapshot?family=medium");
    assert.equal(request.headers.Authorization, "Bearer token-a");
    assert.equal(request.headers.Accept, "application/json");

    const widget = result.widget;
    assert.deepEqual(widget.padding, { top: 0, leading: 0, bottom: 0, trailing: 0 });
    assert.equal(widget.children.length, 1);
    const stack = widget.children[0];
    assert.equal(stack.kind, "stack");
    assert.deepEqual(stack.padding, { top: 0, leading: 0, bottom: 0, trailing: 0 });
    assert.equal(stack.action.options.id, "refresh");
    const image = collectImages(widget)[0];
    assert.deepEqual(image.image.buffer, Buffer.from(png, "base64"));
    assert.deepEqual({ width: image.imageSize.width, height: image.imageSize.height }, { width: 344, height: 160 });
    assert.equal(image.filling, true);
    assert.deepEqual(collectTexts(widget), []);
    assert.equal(widget.url, null);
    assert.ok(widget.refreshAfterDate instanceof Date || typeof widget.refreshAfterDate.getTime === "function");
    assert.ok(widget.refreshAfterDate.getTime() > Date.now());
    assert.equal(result.preview, null);
    assert.equal(result.completed, true);

    const entries = host.cacheEntries();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].parsed.revision, 1);
    assert.equal(entries[0].parsed.slotId, "slot-a");
    assert.equal(entries[0].parsed.family, "medium");
    assert.equal(entries[0].parsed.service, "https://work.example");
    assert.equal(entries[0].content.includes("token-a"), false);
    assert.equal(entries[0].path.includes("token-a"), false);
  });

  test("automatic redraw and tap action both switch artwork", async () => {
    const host = configuredHost();
    const pngA = makePngForFamily("medium", "#aa0000");
    const pngB = makePngForFamily("medium", "#00aa00");
    const pngC = makePngForFamily("medium", "#0000aa");
    let current = { revision: 1, image: pngA };
    host.requestHandler = async () => snapshotResponse(makeSnapshot({
      slotId: "slot-a",
      revision: current.revision,
      family: "medium",
      image: current.image
    }));

    let result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngA, "base64"));

    current = { revision: 2, image: pngB };
    result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    assert.equal(result.requests.length, 1);
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngB, "base64"));

    current = { revision: 3, image: pngC };
    result = await host.run({
      runsInWidget: true,
      widgetFamily: "medium",
      widgetParameter: "slot-a",
      widgetAction: { id: "refresh" }
    });
    assert.equal(result.requests.length, 1);
    assert.equal(collectTexts(result.widget).length, 0);
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngC, "base64"));
    assert.equal(host.cacheEntries()[0].parsed.revision, 3);
    assert.deepEqual(Buffer.from(host.cacheEntries()[0].parsed.image, "base64"), Buffer.from(pngC, "base64"));
  });

  test("legacy host falls back to URL refresh and app run previews refreshed cache", async () => {
    const host = createScriptableHost({ disableInteractive: true });
    host.keychain.set("agent-widget.server", "https://work.example");
    host.keychain.set("agent-widget.token", "token-a");
    const pngA = makePngForFamily("medium", "#aa5500");
    const pngB = makePngForFamily("medium", "#0055aa");
    let current = { revision: 1, image: pngA };
    host.requestHandler = async () => snapshotResponse(makeSnapshot({
      slotId: "slot-a",
      revision: current.revision,
      family: "medium",
      image: current.image
    }));

    let result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    assert.equal(result.widget.children[0].action, null);
    assert.equal(result.widget.url, "scriptable:///run/AgentWidget?refresh=1&slot=slot-a&family=medium");
    assert.deepEqual(collectRefreshButtons(result.widget), []);

    current = { revision: 2, image: pngB };
    result = await host.run({
      runsInWidget: false,
      queryParameters: { refresh: "1", slot: "slot-a", family: "medium" }
    });
    assert.equal(result.requests.length, 1);
    assert.equal(result.preview.family, "medium");
    assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(pngB, "base64"));
    assert.equal(host.cacheEntries()[0].parsed.revision, 2);
  });

  test("offline shows cached artwork and explicit offline copy without overwriting cache", async () => {
    const host = configuredHost();
    const png = makePngForFamily("medium", "#336699");
    host.requestHandler = async () => snapshotResponse(makeSnapshot({
      slotId: "slot-a",
      revision: 4,
      family: "medium",
      image: png
    }));
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    const before = host.cacheEntries()[0].content;

    host.requestHandler = async () => { throw new Error("network offline"); };
    const result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    assert.equal(result.requests.length, 1);
    assert.deepEqual(result.widget.backgroundImage.buffer, Buffer.from(png, "base64"));
    const texts = collectTexts(result.widget);
    assert.ok(texts.includes(COPY.offline));
    assert.ok(texts.includes(COPY.showingCached));
    assert.equal(host.cacheEntries()[0].content, before);
  });

  test("offline without cache shows offline and sync failure copy", async () => {
    const host = configuredHost();
    host.requestHandler = async () => { throw new Error("offline"); };
    const result = await host.run({ runsInWidget: true, widgetFamily: "small", widgetParameter: "slot-a" });
    const texts = collectTexts(result.widget);
    assert.ok(texts.includes(COPY.offline));
    assert.ok(texts.includes(COPY.syncFailed));
    assert.equal(result.widget.backgroundImage, null);
    assert.deepEqual(collectRefreshButtons(result.widget), [COPY.refresh]);
  });

  test("corrupt or stale snapshots never overwrite cached content", async () => {
    const host = configuredHost();
    const pngGood = makePngForFamily("medium", "#00ff00");
    const pngOther = makePngForFamily("medium", "#ff00ff");
    host.requestHandler = async () => snapshotResponse(makeSnapshot({
      slotId: "slot-a",
      revision: 2,
      family: "medium",
      image: pngGood
    }));
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    const before = host.cacheEntries()[0].content;

    const invalidSnapshots = [
      makeSnapshot({ slotId: "slot-a", revision: 3, family: "medium", image: `data:image/png;base64,${pngOther}` }),
      makeSnapshot({ slotId: "slot-a", revision: 3, family: "medium", image: "not-base64!!" }),
      makeSnapshot({ slotId: "slot-a", revision: 3, family: "medium", image: makePngForFamily("small", "#ff0000") }),
      makeSnapshot({ slotId: "other-slot", revision: 3, family: "medium", image: pngOther }),
      makeSnapshot({ slotId: "slot-a", revision: 3, family: "small", image: pngOther }),
      { ...makeSnapshot({ slotId: "slot-a", revision: 3, family: "medium", image: pngOther }), protocol: 2 },
      makeSnapshot({ slotId: "slot-a", revision: 0, family: "medium", image: pngOther }),
      makeSnapshot({ slotId: "slot-a", revision: 1, family: "medium", image: pngOther })
    ];

    for (const invalid of invalidSnapshots) {
      host.requestHandler = async () => snapshotResponse(invalid);
      const result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
      const texts = collectTexts(result.widget);
      assert.ok(texts.includes(COPY.invalidSnapshot), JSON.stringify(invalid).slice(0, 120));
      assert.ok(texts.includes(COPY.showingCached));
      assert.deepEqual(result.widget.backgroundImage.buffer, Buffer.from(pngGood, "base64"));
      assert.equal(host.cacheEntries()[0].content, before);
    }
  });

  test("corrupted cache is ignored and reported as unavailable", async () => {
    const host = configuredHost();
    const png = makePngForFamily("medium", "#123123");
    host.requestHandler = async () => snapshotResponse(makeSnapshot({
      slotId: "slot-a",
      revision: 1,
      family: "medium",
      image: png
    }));
    await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    const cacheFile = host.cacheEntries()[0].path;
    host.files.set(cacheFile, "{broken json");

    host.requestHandler = async () => { throw new Error("offline"); };
    const result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    const texts = collectTexts(result.widget);
    assert.ok(texts.includes(COPY.offline));
    assert.ok(texts.includes(COPY.syncFailed));
    assert.equal(texts.includes(COPY.showingCached), false);
    assert.equal(result.widget.backgroundImage, null);
  });

  test("HTTP errors map to explicit copy", async () => {
    const cases = [
      { statusCode: 401, expected: COPY.authFailed },
      { statusCode: 403, expected: COPY.authFailed },
      { statusCode: 409, expected: COPY.familyMismatch },
      { statusCode: 500, expected: COPY.syncFailed }
    ];
    for (const item of cases) {
      const host = configuredHost();
      host.requestHandler = async () => ({ statusCode: item.statusCode, body: JSON.stringify({ error: { code: "X", message: "x" } }) });
      const result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
      const texts = collectTexts(result.widget);
      assert.ok(texts.includes(item.expected), `status ${item.statusCode}`);
      assert.deepEqual(collectRefreshButtons(result.widget), [COPY.refresh]);
    }
  });

  test("missing config, missing slot parameter, and unsupported family show explicit copy", async () => {
    const noConfig = createScriptableHost();
    let result = await noConfig.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: "slot-a" });
    assert.ok(collectTexts(result.widget).includes(COPY.notConfigured));
    assert.equal(result.widget.url, "scriptable:///run/AgentWidget");
    assert.equal(result.requests.length, 0);

    const host = configuredHost();
    result = await host.run({ runsInWidget: true, widgetFamily: "medium", widgetParameter: null });
    assert.ok(collectTexts(result.widget).includes(COPY.missingSlot));
    assert.equal(result.requests.length, 0);

    result = await host.run({ runsInWidget: true, widgetFamily: "extraLarge", widgetParameter: "slot-a" });
    assert.ok(collectTexts(result.widget).includes(COPY.familyMismatch));
    assert.equal(result.requests.length, 0);
  });

  test("app run after configuration with missing slot previews missing slot copy", async () => {
    const host = createScriptableHost();
    host.queueAlert({ index: 0, values: ["https://work.example", "token-a"] });
    const result = await host.run({ runsInWidget: false });
    assert.ok(collectTexts(result.widget).includes(COPY.missingSlot));
    assert.equal(result.preview.family, "medium");
    assert.equal(result.requests.length, 0);
  });

  test("cache is isolated by server, identity, slot, and family", async () => {
    const host = configuredHost("token-a", "https://a.example");
    const combos = [
      { server: "https://a.example", token: "token-a", slot: "slot-a", family: "medium", png: makePngForFamily("medium", "#111111") },
      { server: "https://a.example", token: "token-b", slot: "slot-a", family: "medium", png: makePngForFamily("medium", "#222222") },
      { server: "https://a.example", token: "token-a", slot: "slot-b", family: "medium", png: makePngForFamily("medium", "#333333") },
      { server: "https://a.example", token: "token-a", slot: "slot-a", family: "small", png: makePngForFamily("small", "#444444") },
      { server: "https://b.example", token: "token-a", slot: "slot-a", family: "medium", png: makePngForFamily("medium", "#555555") },
      { server: "https://a.example", token: "token-a", slot: "slot-a", family: "large", png: makePngForFamily("large", "#666666") }
    ];

    for (const combo of combos) {
      host.keychain.set("agent-widget.server", combo.server);
      host.keychain.set("agent-widget.token", combo.token);
      host.requestHandler = async () => snapshotResponse(makeSnapshot({
        slotId: combo.slot,
        revision: 1,
        family: combo.family,
        image: combo.png
      }));
      const result = await host.run({ runsInWidget: true, widgetFamily: combo.family, widgetParameter: combo.slot });
      assert.deepEqual(collectImages(result.widget)[0].image.buffer, Buffer.from(combo.png, "base64"));
    }

    const entries = host.cacheEntries();
    assert.equal(entries.length, combos.length);
    assert.equal(new Set(entries.map((entry) => entry.path)).size, combos.length);
    assert.equal(entries.some((entry) => entry.path.includes("token-")), false);
    assert.equal(entries.some((entry) => entry.content.includes("token-a") || entry.content.includes("token-b")), false);
    const identityA = entries.find((entry) => entry.parsed.service === "https://a.example" && entry.parsed.slotId === "slot-a" && entry.parsed.family === "medium" && entry.parsed.revision === 1);
    assert.ok(identityA);

    host.requestHandler = async () => { throw new Error("offline"); };
    for (const combo of combos) {
      host.keychain.set("agent-widget.server", combo.server);
      host.keychain.set("agent-widget.token", combo.token);
      const result = await host.run({ runsInWidget: true, widgetFamily: combo.family, widgetParameter: combo.slot });
      assert.deepEqual(result.widget.backgroundImage.buffer, Buffer.from(combo.png, "base64"));
      assert.ok(collectTexts(result.widget).includes(COPY.showingCached));
    }
  });
}
