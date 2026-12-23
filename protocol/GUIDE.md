# Agent Widget v1 创作规范

本规范面向直接编写作品的 Agent。作品包是一个 JSON 对象，所有视图都是静态 SVG 字符串，不含脚本、样式表或外部资源。机器校验见 `protocol/widget.schema.json` 与 `protocol/index.mjs`，字段不符或 SVG 不在安全子集内都会抛出错误。

## 1. 作品包结构

```json
{
  "protocol": 1,
  "id": "dusk",
  "name": "暮色",
  "views": {
    "small": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 160 160\">...</svg>"
  },
  "defaults": {
    "title": "暮色"
  }
}
```

- `protocol`：必须为整数 `1`。
- `id`：作品唯一标识，匹配 `/^[a-zA-Z0-9_-]{1,64}$/`。
- `name`：非空显示名称。
- `views`：非空对象，最多 5 个键，只能是 `small`、`medium`、`large`、`extraLargePortrait`、`extraLarge` 的任意非空子集，每个值是完整的静态 SVG 字符串。至少提供一个视图；面向手机的完整作品建议提供适配的尺寸。
- `defaults`：参数名到默认值的对象，参数名匹配 `/^[A-Za-z][A-Za-z0-9_]{0,63}$/`，默认值必须是字符串（最长 512 个 Unicode 字符，按码点计数）。没有参数时写 `{}`。
- 不允许任何额外顶层字段。

## 2. 画布、安全参考线与导出

| 视图                 | 设计尺寸（宽×高） | SVG `viewBox` | 输出 PNG（2 倍像素） |
| -------------------- | ----------------- | ------------- | -------------------- |
| `small`              | 160×160           | `0 0 160 160` | 320×320              |
| `medium`             | 344×160           | `0 0 344 160` | 688×320              |
| `large`              | 344×360           | `0 0 344 360` | 688×720              |
| `extraLargePortrait` | 360×712           | `0 0 360 712` | 720×1424             |
| `extraLarge`         | 712×360           | `0 0 712 360` | 1424×720             |

iPad 横向特大号小组件使用 Scriptable 官方 `extraLarge`，本项目采用 712×360 的设计画布，导出 1424×720 像素的 PNG。iPhone 竖屏特大号小组件使用官方 `extraLargePortrait`，本项目采用 360×712 的设计画布，导出 720×1424 像素的 PNG；该竖向预览需要 iOS/iPadOS 27 或更新版本。两者都是项目约定，不是设备的实际尺寸；旧三尺寸和原 `extraLarge` 作品无需补齐竖版视图，原有槽位可继续使用。每种尺寸都应原生构图，不通过旋转或拉伸另一个尺寸来凑出竖版/横版。

- 画布是固定的上述设计坐标，不是 iOS 小组件的动态尺寸。
- 画布内沿 12 为内容安全参考线（含边界），关键文字放在线内，避免被小组件圆角或边缘遮挡。
- 画布外扩 4 为可选出血区域。允许背景、装饰图形越出画布或安全线，也允许一直延伸到画布外；这不会导致拒绝。导出时统一按画布 `[0,W]×[0,H]` 在 2 倍像素下裁切，画布外内容不可见。
- 规范不规定配色、构图、字体或组件模板，可自由创作；同一作品的不同尺寸应各自完整设计，而不是简单缩放。
- 渲染由 `@resvg/resvg-js` 完成，不在浏览器中插入 SVG 或执行任何代码。PNG 背景默认透明，需要不透明背景时自己绘制覆盖画布的图形。

## 3. 参数与文本绑定

- 参数只能绑定文本：占位符写作 `{{key}}`，并且只能出现在 `<text>` 或 `<tspan>` 的文本内容里。
- 每个 `{{key}}` 的 `key` 必须在 `defaults` 中声明。属性值、`<title>`、`<desc>`、注释等位置不允许出现占位符；多余、未闭合或不合法的花括号组合会被拒绝。
- 渲染时先取 `defaults` 的值，再使用调用方传入的 `params` 覆盖；`params` 只允许覆盖已声明的键，未传的键使用默认值。非法参数（未知键、非字符串、超长、非普通对象）会被拒绝。
- 绑定值按 XML 文本转义后替换，只作为文字显示，不会解析成标签或属性。参数值最长 512 个 Unicode 字符（按码点计数），替换后的完整 SVG 仍受 64 KiB 字节上限约束。
- 参数值里出现 `{{`、`}}` 或 `&`、`<` 等字符都是合法文字，会原样显示（经过转义，不会二次绑定）。

## 4. 静态 SVG 安全子集

### 根元素

- 只能有一个根 `<svg>`，必须声明 `xmlns="http://www.w3.org/2000/svg"`。
- 必须带完全一致的 `viewBox`，例如 `viewBox="0 0 160 160"`，不得有多余空格、逗号或不同顺序。尺寸按第 2 节对应视图校验。
- 根 `<svg>` 只允许 `xmlns`、`viewBox`，以及可选的 `width`、`height`（若填写必须分别等于画布宽、高，例如 `width="160" height="160"`）。
- 不允许嵌套 `<svg>`。

### 允许的元素

`svg`、`g`、`defs`、`title`、`desc`、`path`、`rect`、`circle`、`ellipse`、`line`、`polyline`、`polygon`、`text`、`tspan`、`linearGradient`、`radialGradient`、`stop`、`clipPath`、`mask`。

- `<tspan>` 必须在 `<text>` 内，`<stop>` 必须直接位于渐变元素内。
- 支持线性渐变、径向渐变、裁剪路径、蒙版、变换和任意路径构图。

### 允许的属性

- 标识与变换：`id`、`transform`、`opacity`、`display`、`visibility`。
- 填充与描边：`fill`、`fill-opacity`、`fill-rule`、`stroke`、`stroke-width`、`stroke-linecap`、`stroke-linejoin`、`stroke-miterlimit`、`stroke-dasharray`、`stroke-dashoffset`、`stroke-opacity`、`paint-order`、`vector-effect`、`color`。
- 图形几何：`d`、`x`、`y`、`x1`、`y1`、`x2`、`y2`、`cx`、`cy`、`r`、`rx`、`ry`、`width`、`height`、`points`、`pathLength`。
- 文本：`dx`、`dy`、`rotate`、`textLength`、`lengthAdjust`、`font-family`、`font-size`、`font-weight`、`font-style`、`font-variant`、`font-stretch`、`letter-spacing`、`word-spacing`、`text-anchor`、`text-decoration`、`dominant-baseline`、`alignment-baseline`、`baseline-shift`。
- 渐变：`gradientUnits`、`gradientTransform`、`spreadMethod`、`fx`、`fy`、`fr`、`offset`、`stop-color`、`stop-opacity`。
- 裁剪与蒙版：`clip-path`、`clip-rule`、`clipPathUnits`、`mask`、`maskUnits`、`maskContentUnits`。

只使用系统字体，通过 `font-family` 指定（如 `sans-serif`）；不支持外部字体。描边/填充引用渐变或裁剪时写 `url(#id)`，且 `id` 必须在本视图内定义；不允许任何其他 `url(...)`。`id` 需匹配 `/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/` 且在视图内唯一。

### 明确禁止

- 脚本与执行：`<script>`、任何 `on*` 事件属性、`javascript:` 等可执行内容。
- 外链与嵌入：`<image>`、`<foreignObject>`、`<use>`、`<a>`、`href` / `xlink:href`、外部 URL、`url(http...)`、`data:`、`file:`，以及带命名空间前缀的元素或属性。
- 样式与动态内容：`<style>`、`style` 属性、`class`、`<animate*>`、`<set>`、滤镜、`<pattern>`、`<marker>` 等未列出的元素或属性。
- XML 实体与声明：`<!DOCTYPE>`、`<!ENTITY>`、自定义实体、CDATA、注释、处理指令（允许可选的 `<?xml ...?>` 声明）。`&amp;`、`&lt;`、`&gt;`、`&quot;`、`&apos;` 和数字字符引用可正常使用。
- 非文本元素内的非空白文字：文字只允许写在 `<text>`、`<tspan>`、`<title>`、`<desc>` 中。

### 资源上限

每个视图的 SVG 字符串必须满足：

- UTF-8 字节数不超过 65536（64 KiB）。
- 元素总数不超过 400。
- 嵌套深度不超过 24（根 `<svg>` 算第 1 层）。
- 单个元素属性数不超过 32，全视图属性总数不超过 1200。

## 5. 共享接口

`protocol/index.mjs` 导出：

- `validateWidget(widget)`：同步校验作品包结构、每个视图的 SVG 安全子集与占位符声明；失败时抛出带具体原因的 `Error`，通过时返回原对象。
- `renderWidget(widget, family, params = {})`：先做完整校验，再检查 `family` 是否在 `views` 中、`params` 是否合法；用 XML 转义后的参数值替换文本占位符，经 resvg 栅格化后返回纯 PNG base64 字符串（不带 `data:` 前缀）。`family` 缺失或未声明、参数非法、SVG 非法都会抛出 `Error`，不做兜底。

## 6. 最小可运行骨架

```json
{
  "protocol": 1,
  "id": "minimal",
  "name": "示例",
  "views": {
    "small": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 160 160\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#1b2440\"/><stop offset=\"1\" stop-color=\"#3d5a80\"/></linearGradient></defs><rect x=\"-4\" y=\"-4\" width=\"168\" height=\"168\" fill=\"url(#bg)\"/><text x=\"16\" y=\"88\" font-family=\"sans-serif\" font-size=\"24\" font-weight=\"700\" fill=\"#ffffff\">{{label}}</text></svg>"
  },
  "defaults": {
    "label": "你好"
  }
}
```

## 7. 提交前核对

1. 已提供视图的 `viewBox` 与第 2 节表格完全一致；尺寸可只提供子集，关键文字是否放在 12 安全参考线内仅作视觉参考。
2. 所有可见文字要么是静态文案，要么来自 `defaults` 中声明的 `{{key}}` 文本绑定；属性里没有占位符。
3. 没有 `<script>`、事件属性、`style`、外链、实体声明、注释或未列出的元素/属性；渐变和裁剪的 `url(#id)` 都有对应 `id`。
4. 用 `protocol/index.mjs` 的 `validateWidget` 校验，对每个要发布的尺寸调用 `renderWidget` 确认能得到 2 倍尺寸 PNG。

完整参考作品见 `examples/dusk.json` 与 `examples/night-run.json`。
