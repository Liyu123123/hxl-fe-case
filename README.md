# AI 自动化测试平台 · 最小骨架

验证这条链路：

```
自然语言用例 → AI 编译成 DSL 步骤 → Playwright 执行 → 每步截图 → 报告 + 失败归因
```

刻意砍掉了任务队列和数据库：用例与执行索引存 **localStorage**，截图和 run.json 存本地 `runs/` 目录。

## 快速开始

```bash
cd ai-test-platform
npm install
npm start
```

打开 http://localhost:3999

1. 点「载入示例」
2. 点「执行用例」
3. 自动跳到报告页，能看到每步截图、定位来源、断言结果和失败归因

演示站点：http://localhost:3999/fixture/

## 为什么这样设计

| 决策 | 原因 |
|---|---|
| AI 只生成 DSL，不生成代码 | DSL 可校验、可审核、可缓存、可回放；换执行引擎不影响用例 |
| 四级定位链 L0→L2 | 能走 `data-testid` / 精确文本就不调 AI，快、稳、免费 |
| 每步都截图（含失败步骤） | 失败时的页面状态才是证据，事后无法还原 |
| 断言与操作分离 | 只执行不断言，等于不知道是否真的通过 |
| 归因独立成一个模块 | 先用规则跑通，之后换成 LLM 只改一个函数 |

## 目录

```
ai-test-platform/
├── server/
│   ├── index.mjs          # HTTP 服务：API + 静态资源
│   ├── dsl.mjs            # 步骤 DSL 定义与校验
│   ├── compiler.mjs       # 自然语言 → DSL（LLM + 规则双通道）
│   ├── locate.mjs         # 四级定位链 + 可回写的 learned locator
│   ├── executor.mjs       # Playwright 执行 + 每步截图 + 证据采集
│   ├── report.mjs         # 汇总 + 失败归因
│   ├── browser.mjs        # 浏览器探测（自带 Chromium / 系统 Chrome）
│   └── providers/
│       ├── mock.mjs       # 无 API Key 时的模糊匹配替身
│       └── midscene.mjs   # 真实视觉定位层
├── web/                   # 前端（无构建，原生 JS）
├── fixture/               # 演示被测站点
├── test/                  # node:test 测试
├── demo-cases.json        # 示例用例
└── runs/                  # 执行产物（git 忽略）
```

## 用例格式（DSL）

```json
{
  "name": "网规复勘导出复核表",
  "baseUrl": "http://localhost:3999",
  "steps": [
    { "action": "goto", "url": "/fixture/" },
    { "action": "click", "target": "左侧菜单中的「调优地图」",
      "locator": { "role": "link", "name": "调优地图" } },
    { "action": "assert", "target": "网规复勘按钮", "assert": { "type": "visible" } },
    { "action": "click", "target": "网规复勘", "locator": { "testId": "btn-recheck" } },
    { "action": "download", "target": "导出复核表" },
    { "action": "assert", "target": "复核表已导出", "assert": { "type": "visible" } }
  ]
}
```

- `action`：`goto` / `click` / `input` / `press` / `wait` / `assert` / `download` / `hover` / `select`
- `target`：自然语言描述，交给定位链解析
- `locator`（可选）：显式定位，优先级最高，支持 `testId` / `css` / `role` + `name` / `text`
- `assert.type`：`visible` / `hidden` / `text` / `url` / `value` / `count` / `ai`
  - `ai` 表示自然语言断言，直接交给视觉模型判断，如 `{ "type": "ai", "target": "弹窗标题显示网规复勘" }`
- `timeout`：单步超时，默认 10s；`assert.type = "ai"` 会轮询等待页面渲染完成，默认 30s，可在步骤里显式写 `timeout`（如 `60000`）延长

## 定位链

| 级别 | 手段 | 说明 |
|---|---|---|
| L0 | 显式 `locator` | 最稳，建议给关键元素加 `data-testid` |
| L1 | role / 精确文本 / placeholder / label | 自动剥离「」引号和"按钮""菜单"等后缀 |
| L2 | AI provider | mock = 模糊匹配；midscene = 视觉模型 |

定位成功后，如果元素有 `data-testid`，会记进 `resolution.learned`，下一轮可以直接降级成 L0——这就是"AI 编译一次，确定性回放"的落点。

## 接入真实 AI

### 1. 视觉定位（Midscene + Qwen）

```bash
cp .env.example .env      # 然后填 API Key
npm install --no-audit
npm run probe             # 确认模型连通
npm run verify:midscene   # 跑一遍真实用例
npm start
```

`@midscene/web` 钉在 **1.19.1**：1.19.2 的正式版 npmmirror 未同步（只有 beta），装它会 404；直连 npmjs 在国内容易 `EIDLETIMEOUT`。

另一个坑：`@midscene/web/playwright` 入口会连带加载 `ai-fixture`，需要 peer 依赖 `@playwright/test`。我们只用 Agent，所以代码里优先导入 `@midscene/web/playwright/agent`，省掉这个 peer。

`.env` 内容（已被 `.gitignore` 忽略）：

```ini
MIDSCENE_MODEL_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
MIDSCENE_MODEL_API_KEY=sk-...
MIDSCENE_MODEL_NAME=qwen3.7-plus
MIDSCENE_MODEL_FAMILY=qwen3
AI_PROVIDER=midscene
```

改完 `.env` 要重启服务才生效：只有 `npm start` / `npm run dev` 带 `--env-file-if-exists=.env`，直接 `node server/index.mjs` 不会读这个文件。侧边栏「定位层」显示 `mock` 时，先看是不是这个原因。

### 换模型

`MIDSCENE_MODEL_FAMILY` 不是随便写的，它决定 Midscene 用哪套协议去要坐标。1.19.1 内置的 family 包括 `qwen2.5-vl`、`qwen3`、`deepseek`、`doubao`、`gemini`、`openai`、`glm-v`、`vlm-ui-tars` 等。

**硬性要求：必须支持图片输入。** 视觉定位的原理是"截图 + 一句描述 → 返回坐标"，纯文本模型连图都收不到，一定会失败。

以 DeepSeek 为例（`deepseek-flash` 支持图片输入）：

```ini
MIDSCENE_MODEL_BASE_URL=https://api.deepseek.com   # 不带 /v1
MIDSCENE_MODEL_API_KEY=sk-...
MIDSCENE_MODEL_NAME=deepseek-flash
MIDSCENE_MODEL_FAMILY=deepseek
```

base URL 会被原样交给 OpenAI SDK，由 SDK 自己拼 `/chat/completions`。所以填法按各家文档：DashScope 要带 `/compatible-mode/v1`，DeepSeek 直接给域名即可。

> 已实测（2026-12-10）：`deepseek-flash` + `family=deepseek`，示例用例 5/5 通过，AI 兜底那步约 2.2s。Midscene 自己还会在 `midscene_run/report/` 下生成一份 HTML 报告（已 gitignore）。

如果是想省钱、只让文本模型做计划，可以把定位单独指到视觉模型：

```ini
MIDSCENE_LOCATE_MODEL_FAMILY=qwen3
MIDSCENE_LOCATE_MODEL_NAME=qwen3-vl-plus
MIDSCENE_LOCATE_MODEL_API_KEY=...
```

三条路径，按页面难度选：

| 步骤写法 | 走什么 | 适用 |
|---|---|---|
| 普通写法 | 原生定位优先，**未命中自动交给 Qwen** | 默认。90% 的步骤几十毫秒完成，只有描述对不上时才调模型 |
| `"mode": "ai"` | 直接 `aiTap` / `aiInput` / `aiAssert`，跳过原生 | 地图、Canvas、图表等 DOM 拿不到语义的页面 |
| `"mode": "native"` | 强制只走原生，不兜底 | 关键步骤，不希望 AI 参与 |

**为什么 L2 不是"AI 定位"而是"AI 兜底"**：实测 Qwen 的 `aiLocate` 只返回 `{rect, center, dpr}` 坐标，拿不到 Locator，没法交给 Playwright 做原生 click/fill。所以改成一次 `aiTap` 同时完成定位和点击，每个失败步骤只多花一次模型调用。

`npm run probe` 会打印 `aiLocate` 的真实返回形态。Midscene 版本迭代快，如果形态与 [providers/midscene.mjs](server/providers/midscene.mjs) 的适配不符，按打印结果调一处即可；`aiInput` 的参数顺序在不同版本也可能是 `(value, target)` 或 `(target, value)`。

> 视觉定位需要模型支持图片输入。如果 `qwen3.7-plus` 是纯文本型号，`aiLocate` 会报错，换成带 VL 的型号即可。

### 2. 用例编译（任意 OpenAI 兼容模型）

```bash
export LLM_BASE_URL=https://api.deepseek.com/v1
export LLM_API_KEY=sk-xxx
export LLM_MODEL=deepseek-chat
```

没配就走规则解析，离线也能用。LLM 的输出照样过 `validateCase`，不合法不执行。

## 怎么确认 Midscene 真的生效

分三层看，别只看界面那个绿点。绿点只证明"包能加载、配置读到了"，不证明模型能回话。

**第一层：配置与加载**

```bash
curl -s localhost:3999/api/health | python3 -m json.tool
```

要同时满足：`locate: "midscene"`、`midsceneInstalled: true`、`envFile: "loaded"`。`midsceneEntry` 应该是 `@midscene/web/playwright/agent`（走 `/playwright` 会要求 `@playwright/test` peer）。

**第二层：请求真的发出去了**

跑 `npm run verify:midscene`。只要第 2 步的"来源"显示 `ai-action:midscene`，就说明原生定位落空后确实调了模型——这一步跟模型是否成功无关，它是调用发生的证据。

**第三层：模型能正常回话**

看归因。报告里出现「AI 模型不可用」时，是被模型侧拒了，常见三类：

| 报错关键字 | 原因 | 处理 |
|---|---|---|
| `Arrearage` / `overdue-payment` | 账户欠费 | 充值，或换一个有余额的 key |
| `invalid_api_key` / `Unauthorized` / `Access denied` | key 无效或没权限 | 核对 `.env` 里的 `MIDSCENE_MODEL_API_KEY`（注意首尾空格） |
| `insufficient_quota` / `quota` | 配额用尽 | 换模型或提额 |

这三类都跟用例、被测页面无关。归因里说「AI 模型不可用」而不是「定位问题」，就是为了不被误读成用例写错了。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 浏览器、provider、LLM、登录态、坚果登录态 |
| GET | `/api/settings` | 查看 API Key / 模型配置（Key 脱敏返回） |
| PUT | `/api/settings` | 保存 API Key / 模型配置到 `.auth/settings.json` |
| GET | `/api/providers` | Midscene 支持的模型供应商预设（模型名、family、Base URL） |
| GET | `/api/auth/status` | 测试环境登录态 + 最近一次授权任务进度 |
| POST | `/api/auth/login` | `{url}` → 先清空旧登录态，再弹出浏览器重新授权 |
| GET | `/api/nut/status` | 坚果登录态 + 最近一次坚果授权任务进度 |
| POST | `/api/nut/login` | `{url}` → 先清空旧坚果 token，再弹出浏览器重新授权 |
| POST | `/api/nut/import` | `{link, baseUrl}` → 拉取坚果用例并转成平台用例 |
| POST | `/api/compile` | `{text, baseUrl}` → 步骤 |
| POST | `/api/validate` | 校验并规范化用例 |
| POST | `/api/run` | 提交执行，返回 `{runId}` |
| GET | `/api/runs/:id` | 轮询执行结果 |
| GET | `/api/runs` | 历史执行列表 |

## 测试

```bash
npm test
```

覆盖 DSL 校验、规则编译、四级定位、执行全链路、截图落盘、下载产物、失败归因、`stopOnFailure`。

## 浏览器

优先使用 Playwright 自带的 Chromium；找不到时自动退回系统 Chrome / Edge / Chromium，避免离线环境装不上浏览器。也可显式指定：

```bash
export CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

## 页面步骤条

打开平台后按 5 步引导操作，已完成/未完成会在步骤条上标出，也可以随时点步骤条回到任意一步：

1. **配置 AI Key**：从 Midscene 支持的 12 个供应商（豆包 Seed、千问 Qwen、DeepSeek、Gemini、GPT、Kimi、小米 MiMo、智谱 GLM-V、阶跃 StepFun、蚂蚁百灵、腾讯混元、Jev 实验性）中选一个，自动带出模型名 / family / Base URL，填入 API Key 保存即可；也可选「自定义」手填。默认同时把该 Key 用作可选的用例编译模型（可取消勾选，不填则走规则解析）。
2. **测试环境授权**：填写被测系统地址（默认 `https://gdp.ali-test.xlbsoft.com/`），点击「开始授权」弹出可见 Chromium 窗口登录，登录态保存到 `.auth/state.json`。
3. **坚果平台授权**：填写坚果地址（默认 `https://nut.xlbsoft.com/case/repo?id=1482118`），点击「开始授权」，完成登录后 token 保存到 `.auth/nut.json`。
4. **导入坚果用例**：粘贴坚果用例仓库链接和目标系统 baseUrl，点「导入并编译」。
5. **执行与报告**：用例设计 / 执行 / 报告三个页签，加上侧边栏的执行历史记录。

**重新授权会先清空旧授权数据**：第 2、3 步已授权后按钮会变成「重新授权」，确认后服务端先删除旧的 `.auth/state.json` 或 `.auth/nut.json`（并清掉运行时 `NUT_TOKEN`），再弹出登录窗口；如果新授权失败，旧数据也不会保留。直接跑 `npm run login` / `npm run nut-login` 也遵循同样规则。

> 修改服务端路由后需要重启 `npm start`；如果页面顶部提示服务端版本过旧，说明 3999 端口上还是旧进程。

## 测试需要登录的系统

被测系统会跳到登录页（如 `gdp.ali-test.xlbsoft.com` 会 302 到 `/xlb-login/index`）时，可在页面第 2 步点「开始授权」，或在命令行执行：

```bash
npm run login                                  # 默认打开 https://gdp.ali-test.xlbsoft.com/
npm run login -- https://other.example/        # 也可以指定别的地址
```

会弹出一个可见的 Chromium 窗口，扫码 / 验证码 / 账号登录都行；检测到离开登录页后自动把 cookie + localStorage 存到 `.auth/state.json`（已 gitignore，可用 `AUTH_STATE` 环境变量改路径），随后每次执行用例都会自动带上。每次授权前都会先清空旧的登录态。

- 登录态过期后，报告归因会显示「登录态缺失或已过期」→ 在页面第 2 步重新授权即可
- 侧边栏「登录态」一行会显示是否已保存以及保存了多少个 Cookie
- 页面停在登录页时不会触发 AI 兜底，避免白白消耗一次模型调用

## 用例文件导入

侧边栏「用例」旁的「导入」按钮可以选一个 JSON 文件批量导入（格式同 `demo-cases.json`：`{ "cases": [...] }`，或单个用例对象 / 数组）。

`cases/jd-apply.json` 是为 `https://gdp.ali-test.xlbsoft.com/` 的「建店申请」页面准备的 10 条简单用例，导入前先执行一次 `npm run login`。

## API Key 与模型配置

页面第 1 步（或侧边栏右上角「设置」按钮，会跳到第 1 步）可以不改 `.env` 直接配置视觉模型和编译模型：

- 先从供应商卡片选择模型（自动填充模型名、family、Base URL；Jev 为实验性，需要额外协议配置，暂未一键适配）
- 也可以选「自定义」手填模型名、family、Base URL
- 勾选「同时用于用例编译（可选）」时，会用同一组配置写入 `LLM_*`；不填编译模型就走规则解析

配置保存在 `.auth/settings.json`（已 gitignore，权限 600），优先于 `.env`；接口只返回脱敏后的 Key（如 `sk-****eb`），留空表示不修改。保存后立即生效，无需重启。

## 坚果用例平台导入

公司用例仓库在坚果平台（如 `https://nut.xlbsoft.com/case/repo?id=1482118`）。对接方式：

1. 在页面第 3 步完成坚果平台授权（弹出可见 Chromium 窗口，完成飞书/账号登录后自动读取页面 `localStorage.token`），或在命令行执行：

```bash
npm run nut-login
```

2. 在页面第 4 步粘贴仓库链接和目标系统 baseUrl，点「导入并编译」。

每次授权前会先删除旧的 `.auth/nut.json` 并清掉运行时 `NUT_TOKEN`，避免新旧 token 混用。

实现上直接调用坚果前端使用的接口（`https://quality-case.quality.ali-prod.xlbsoft.com/quality-case/node/select/child/all`，`Authorization` 头带坚果 token），把目录树（DIR → CASE → STEP）拍平后转成平台的自然语言用例：预置数据/操作步骤按原顺序输出，预期结果转成 `断言 ...` 行，再逐条走编译生成 DSL 步骤。用例 id 固定为 `nut_<仓库id>_<用例id>`，重复导入会覆盖同一条用例。token 存 `.auth/nut.json`（已 gitignore），也可用 `NUT_TOKEN` 环境变量覆盖。

坚果平台本身没有提供 MCP 服务；如果后续希望 Claude 等 agent 也能直接查坚果用例，可以在 `server/nut.mjs` 外包一层 MCP server（工具如 `nut_get_repo` / `nut_get_case`），当前平台和未来的 Chrome 插件直接复用这套 REST 调用即可，不需要经过 MCP。

## Chrome 插件

插件源码在 `extension/`（Manifest V3），已打包好两个可直接使用的文件：

- `ai-test-platform-extension.zip`：解压后用 Chrome 的「加载已解压的扩展程序」导入（推荐，方便改代码后刷新）
- `ai-test-platform-extension.crx`：打开 `chrome://extensions` 开启「开发者模式」后，把文件拖进页面即可安装

导入步骤：解压 zip → Chrome 地址栏打开 `chrome://extensions` → 打开右上角「开发者模式」→ 点「加载已解压的扩展程序」→ 选择解压出的 `ai-test-platform-extension` 文件夹（里面直接有 `manifest.json`）。

插件弹窗里包含：

- **API Key（可选）**：保存到 `chrome.storage.local`，只显示脱敏后的值；可展开配置 Base URL / 模型名，已配置时可以一键清除。填写后执行用例时通过 `/api/compile` 的 `llm` 参数传给本地编译器（不落盘）；不填则优先使用本地平台设置页 / `.env` 里配置的编译模型，都没有时按规则解析。注意：视觉定位（Midscene）模型仍在本地平台的设置页 / `.env` 里配置
- **坚果平台授权**：点「打开坚果并登录」会在新标签页打开坚果；`content-nut.js` 每秒同步 `nut.xlbsoft.com` 页面的 `localStorage.token` 到后台，并请求 `quality-case/auth/myself` 校验，弹窗每 2 秒刷新显示「已授权 / 未登录 / 授权已失效 / 检测失败」及账号名
- **测试环境授权**：默认 `https://gdp.ali-test.xlbsoft.com/`，可改地址；优先读取已打开标签页的 URL 与正文判断是否停在登录页，没有标签页时用带 Cookie 的请求探测是否被重定向到登录页；点「打开测试环境登录」后登录，状态自动刷新
- **本地执行器**：默认 `http://localhost:3999`，可改地址；弹窗每 2 秒探测 `/api/health`（离线时 1.5 秒缓存，启动后很快自动连上）。`localhost` 连不上时自动尝试 `127.0.0.1`（反之亦然）。连接后显示 Node、浏览器、平台版本以及「视觉定位 midscene(qwen-xxx) / mock」「编译模型 / 规则解析」能力摘要；提供「复制启动命令」「重新检测」「打开本地平台」按钮
- **坚果用例导入**：粘贴坚果仓库链接后读取用例树，转成平台用例存到 `chrome.storage.local`（`atp.nutCases`），并展示条数和前 30 条预览
- **执行与报告**：每条用例右侧有「执行」按钮。点击后插件通过本地执行器编译（插件 API Key / 本地平台编译模型 / 规则解析）→ 读取 Chrome 里测试环境的 Cookie 和已打开标签页的 localStorage 作为本次 `storageState`（`authState: "extension"`，不落盘）→ 调 `/api/run` 启动 Playwright。弹窗每秒轮询 `/api/runs/:id`，展示通过/失败/耗时、失败归因（原因 + 建议）、逐步状态与截图缩略图（点击看大图），并提供「在本地平台查看完整报告」（打开 `/?run=<runId>`）。关闭弹窗后任务继续在本地执行器运行，重新打开会接着显示最近一次执行

> 本地执行器就是本仓库的 Node 服务：在项目目录执行 `npm start` 并保持终端开启即可（新版插件不再需要先手动配置任何地址）。插件通过 `cookies` 权限 + `https://*.xlbsoft.com/*` 主机权限读取测试环境登录态，并通过 `http://localhost/*`、`http://127.0.0.1/*` 调用本地执行器（地址可在弹窗修改）。如果本地执行器没启动，鉴权状态仍可正常查看，弹窗会提示未连接并提供复制启动命令；「执行」会提示先启动本地执行器。

## 已知边界（骨架刻意没做）

- 无并发调度、无重试、无定时任务
- 用例/执行索引在 localStorage，换浏览器或清缓存会丢（截图仍在 `runs/`）
- 测试数据准备未接入；登录态需要手动 `npm run login`，过期后要重新登录
- 定位缓存只记录 `learned`，还没有自动回写用例文件
- 没有 trace viewer、视频录制、CI webhook

## 下一步

1. **定位缓存回写**：把 `learned.testId` 自动写回用例，回归阶段零 AI 调用
2. **自愈**：失败步骤局部重定位，成功后标记"已自愈待确认"
3. **用例管理迁移**：localStorage → 后端存储，支持多环境、多账号
4. **CI 集成**：按 PR 触发、只跑受影响用例
