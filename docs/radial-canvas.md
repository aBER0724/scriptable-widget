# 径向无限组件画布：布局与交互契约

本文件定义两层契约：纯函数环带引擎 `web/radial-layout.js`，以及工作台径向作品库实际使用的紧凑 Bento 显示布局 `web/radial-view.js`。径向作品库以一件作品为中心，大小不同的预览图沿边对齐，向四方紧凑排列。拖动画布可连续浏览，缩放可查看细节。点选作品只会在编辑器里打开它，不会改动桌面槽位。

## 模块边界与导出

模块是无副作用的 ES module：不访问 DOM、`window`、网络、时间、随机数或屏幕尺寸，不修改传入的数组、作品对象或选项。

```js
layoutRadialItems(items, options?) // 返回按环带展开的可渲染实例数组
getViewportTransform(viewport?)    // 规范并校验视口状态
transformPoint(point, transform)   // 画布坐标 -> 屏幕坐标
inverseTransformPoint(point, transform) // 屏幕坐标 -> 画布坐标
hitTestRadialItems(point, laidOut) // 画布坐标命中测试，返回实例或 null
```

坐标与角度均使用有限数字。角度单位为度，`width`、`height`、`x`、`y` 与 `gap` 使用同一画布单位。

## 画布坐标系

- 画布原点 `(0, 0)` 是固定中心焦点；`+x` 向右，`+y` 向下，正角度从 `+x` 朝 `+y` 顺时针增加。
- 布局实例的 `x`、`y` 是卡片中心（不是左上角）。`width`、`height` 是未旋转时的尺寸，`rotation` 是绕 `(x, y)` 顺时针旋转的角度，规范化到 `[0, 360)`。
- 每个实例的字段为 `{id, sourceId, x, y, width, height, rotation, ring, index}`。`id` 是该布局位置的稳定实例标识；`sourceId` 指向输入作品；`ring` 从中心 `0` 起算；`index` 是环内从 `0` 起算的槽位序号。
- 卡片占据旋转后的矩形区域。视觉样式（颜色、阴影、边框、内容裁切等）由上层自由决定，但绘制变换必须与 `x`、`y`、`width`、`height`、`rotation` 一致，才能和命中区域对齐。

## 确定性环带与螺旋序列

输入 `items` 是带唯一非空字符串 `id` 的作品数组，按数组顺序参与布局；其他字段不参与布局。`options` 的默认值为：

| 选项         | 默认值 | 约束                                                    |
| ------------ | ------ | ------------------------------------------------------- |
| `cardWidth`  | `160`  | 正有限数                                                |
| `cardHeight` | `120`  | 正有限数                                                |
| `gap`        | `40`   | 正有限数                                                |
| `ringCount`  | 自动   | 正整数的总环数（含中心环）；仅省略时为自动，`null` 拒绝 |

非法输入、重复的作品 `id` 或非法选项会抛出 `TypeError`/`RangeError`，不会静默修正。`items` 会逐个槽位检查，稀疏数组中的空槽不能绕过作品 `id` 校验。若卡片尺寸、间距或环数推导出的环步距、布局槽位数或外环半径溢出为非有限/非安全数值（例如 `cardWidth` 和 `cardHeight` 同时为 `Number.MAX_VALUE`），立即抛出 `RangeError`，不会返回 `Infinity` 或 `NaN` 坐标。

- 中心环 `ring = 0` 只有一个槽位 `index = 0`，位于 `(0, 0)`、`rotation = 0`，来源是 `items[0]`。任何重复环带都不会再生成第二个中心实例。
- 外环 `ring = k >= 1` 有 `6k` 个等角槽位，`index = 0 ... 6k - 1`。令卡片外接圆半径 `R = hypot(cardWidth / 2, cardHeight / 2)`，环步距 `step = 2R + gap`，则环半径为 `k * step`。
- 外环角度为 `angle = (k - 1) * 15 + index * 360 / (6k)` 度；位置为 `(cos(angle) * k * step, sin(angle) * k * step)`，`rotation` 为规范化后的 `angle`。因此每环均匀分布，外环依次错开 15°，形成确定性螺旋序列。
- 槽位按“中心，然后 `ring` 升序、环内 `index` 升序”展开。全局序号从中心 `0` 开始，外环 `k` 的首个槽位全局序号为 `1 + 3k(k - 1)`。第 `s` 个槽位的来源为 `items[s % items.length]`，同一作品由此按固定顺序在外层重复。
- 外层实例 `id` 为 `r<ring>:i<index>:<sourceId>`（中心为 `r0:i0:<sourceId>`），重复实例共享 `sourceId` 但 `id` 不同。
- 返回实例总数为 `M = 1 + 3 * ringCount * (ringCount - 1)`。`ringCount` 省略时，取使 `M >= items.length` 的最小总环数。
- `items` 为空时始终返回 `[]`。单作品默认只返回中心实例；显式给出更大的 `ringCount` 时，同一作品在全部外环槽位稳定重复，中心实例保持不变。
- 作品增加时，新作品占用其输入顺序对应的后续槽位，外层可继续扩展；显式增大 `ringCount` 时，已有前缀实例保持不变，新增外环继续循环作品序列。默认总环数随作品数量增加时，也保留已有槽位坐标和中心焦点。固定输入与选项的每次调用结果完全一致。

### 不重叠保证

每张旋转卡片都完全位于以卡片中心为圆心、半径 `R` 的外接圆内。默认尺寸下 `R = 100`，`step = 240`。

- 同一外环 `k` 的相邻中心弦长为 `2k * step * sin(π / (6k))`，对所有 `k >= 1` 都不小于 `step`。
- 相邻环半径相差 `step`，中心到第一环的距离也是 `step`，因此任意两个不同槽位的中心距离都至少为 `step`。
- 两卡片外接圆半径之和为 `2R = step - gap`，所以任意两卡片边界至少留出 `gap` 的外接圆间隔；旋转不会增大外接圆，也不会造成重叠。默认设置下任意两中心至少相距 `240` 个画布单位。

## Bento 显示布局（web/radial-view.js）

工作台的径向作品库不再按外接圆排布（外接圆即使间距为 0 也会留下大块空洞），而是使用确定性的紧凑 Bento 拼排：按行等高的多行条带，每个单元的宽度随该行作品预览的真实宽高比变化，向四方无限平铺。

- 每行等高：标准行行高默认 `108`（按视口自适应，见下），行内每张卡片的宽度 = 行高 × 该作品实际预览 family 的宽高比；预览图 `object-fit: contain` 恰好填满卡片，不拉伸、不裁切、无空白条带。family 由与 `pickFamily(widget, "medium")` 一致的规则决定（small 1:1、medium 2.148、large 0.956、extraLarge 1.978、extraLargePortrait 0.5056——竖版 360×712）。竖版作品占竖版槽位，不放入横槽。
- 行与行上下堆叠，行距 `gap = 6`；同一行内相邻卡片间距也是 `6`。相邻可见实图的边缘间距在默认缩放下即为 6 CSS px（目标 4–8）。
- 中心突出：第 0 行（含中心）行高放大 `centerScale = 1.15`，中心卡片 `items[0]` 恰好落在原点。
- 槽位到作品的映射：第 `r` 行第 `c` 列的作品为 `items[MOD(c, n)]`（`n` 为作品数），即每行按固定顺序循环全部作品；行按整数编号向四方无限延伸，同一输入得到完全相同的排布，向四方拖动远离后回到原点，每个槽位的作品不变。中心行（第 0 行）的卡片序列与其它行一致，仅整行放大。
- 可见性计算 `layoutVisibleBentoItems(items, viewportRect, plan)` 按「可见行 × 可见列」枚举（列边界用精确前缀和求逆，含负坐标），输出数量有界；所有卡片直立（`rotation = 0`），id 稳定为 `b<row>:<column>:<sourceId>`。
- 工作台打开径向视图和视口尺寸变化时，按真实可用宽高重算行高（`bentoOptionsFor(viewportSize, aspects)`：在保留两侧相邻卡片提示 `NEIGHBOUR_HINT = 44` 与间距的前提下，约束中心行放大后的中心卡完整可见，并受 `40–108` 上下限约束），并重新居中；因此 320px 初始即完整显示中心图，两侧有相邻卡片探入，无需先缩放。
- 不同宽高比混排时，行内宽窄不一，块边界处可能出现非相邻卡片之间的大于间距的背景区域；相邻实图边缘间距仍为 6px。这是不拉伸不裁切前提下的固有形态。

`getBentoViewportRect(viewportSize, viewportState)` 把视口状态换算为画布矩形。`web/radial-layout.js` 的环带引擎仍是独立纯函数契约，其导出与测试保持不变；Bento 层只依赖它的 `getViewportTransform`、`inverseTransformPoint` 与 `normalizeRadialItems`。

## 视口：平移、缩放与逆变换

视口状态为 `{scale, offsetX, offsetY}`，默认 `{scale: 1, offsetX: 0, offsetY: 0}`。屏幕坐标是相对视口左上角的 CSS 像素：

```
screen.x = canvas.x * scale + offsetX
screen.y = canvas.y * scale + offsetY
```

`getViewportTransform` 校验 `scale` 为正有限数、偏移为有限数，并返回规范化对象；`transformPoint` 与 `inverseTransformPoint` 分别执行上式及其逆式 `canvas = (screen - offset) / scale`。在正有限 `scale` 下两向转换可逆（数值精度内）。屏幕尺寸和像素比不参与布局。

- **拖动平移**：单指或鼠标拖动只改变 `offsetX`、`offsetY`，增量取屏幕像素位移，不改变 `scale` 与布局坐标。拖动结束和取消都不应误触发卡片激活。
- **缩放**：滚轮、触控板或双指捏合改变 `scale`。以屏幕锚点 `p` 缩放时，先取 `c = inverseTransformPoint(p, oldTransform)`，选定新 `scale` 后令 `offset = p - c * newScale`，使 `p` 下的画布点保持不动。上层应限制 `scale` 为有限正数区间，但区间值不是布局限制。
- **点击**：把屏幕 pointer 坐标经 `inverseTransformPoint` 转为画布坐标，再调用 `hitTestRadialItems`；不能拿屏幕坐标直接命中。缩放和平移不重新计算布局，只换算坐标。

## 点击命中与边界

`hitTestRadialItems(point, laidOut)` 的 `point` 是画布坐标。它按输出逆序遍历（后绘制者优先），将点相对卡片中心反向旋转 `rotation`，再与宽高各半的本地矩形比较；命中返回对应实例，全部未命中或 `laidOut` 为空返回 `null`。

边界为闭区间：本地坐标 `|x| <= width / 2` 且 `|y| <= height / 2` 即命中；为吸收浮点三角运算误差，比较含 `1e-9` 容差。超出边界、仅落在未旋转外接矩形内但落在旋转矩形外、以及远处空白点均返回 `null`。默认布局自身不重叠，因此正常布局下至多一个实例命中；若调用方传入重叠的自定义数组，则返回按输出顺序最上层的那个实例。

## 键盘与触控最低要求

后续界面接入时，视觉和动画可自由设计，但交互必须满足以下底线：

- **键盘**：所有卡片（含中心和重复实例）无需指针即可到达，焦点顺序稳定且有可见焦点指示；方向键可在画布上移动焦点，焦点实例在平移或缩放后仍按 `id` 保持。`Enter` 或 `Space` 激活焦点实例，效果与点击同一实例一致，把其 `sourceId` 交给上层流程。
- **键盘视口**：`+`/`-` 以视口中心缩放，`0` 重置视口；提供可用的键盘平移方式（如 `Shift` + 方向键），避免只能靠拖动查看外围。
- **触控**：单指拖动平移，双指捏合围绕手势中心缩放；不依赖 hover。点击仅在按下到抬起位移未超过上层点击容差时触发，拖动或捏合不得误激活卡片。缩放后卡片投影小于约 44×44 CSS 像素时，应扩大触控热区或提供等效列表/键盘入口，不能要求精确点中小卡片。
- 鼠标、笔、触控和键盘激活走同一套坐标转换与 `hitTestRadialItems` 结果，不维护第二套命中判断。

## 性能边界

- `layoutRadialItems` 时间与空间均为 `O(M)`，`M = 1 + 3 * ringCount * (ringCount - 1)`；`M` 对 `ringCount` 是二次增长（例如总环数 10、50、100 分别返回 271、7351、29701 个实例）。默认自动环数对作品数接近线性。
- `hitTestRadialItems` 为 `O(M)` 最坏线性扫描；两个坐标转换与单次矩形判断为 `O(1)`。纯引擎不建空间索引。
- 位数较大的作品库或大 `ringCount` 由上层限制生成环数、只渲染视口内实例，并缓存布局直到作品或选项改变；不要在每帧拖动/缩放时重算布局，也不要为每个实例创建常驻 DOM。达到万级实例时应实测并按需裁剪。

## 接入 T4 的未来数据流

当前不改动 `web/app.js`、`web/model.js`、`web/styles.css`、`web/index.html`，也不依赖尚未合入的 T4/T6 代码。T4 合入后按以下单向数据流接入：

1. T4 从现有作品库状态读取作品列表，只把 `{id, ...}` 数组和展示尺寸选项交给 `layoutRadialItems`；引擎不拥有作品数据，也不写存储。
2. T4 用返回实例的 `id` 作为渲染键、`sourceId` 解析作品内容，按 `x`、`y`、`width`、`height`、`rotation` 绘制卡片；重复卡片只复用同一个 `sourceId` 的内容，不复制或持久化作品。
3. 上层维护视口状态并调用 `getViewportTransform`/`transformPoint`/`inverseTransformPoint`。点击、键盘或触控激活时先得到画布坐标和实例，再把 `item.sourceId` 交回 T4 已有的选择、预览或编辑流程；不新增接口、存储格式或上传语义。
4. 空库返回空数组，由 T4 显示自己的空状态；上传新作品或修改作品 `id` 后重新计算布局。样式、动画、卡片内部信息与无障碍标签由 T4 决定，本契约只约束几何、重复顺序和输入输出。
