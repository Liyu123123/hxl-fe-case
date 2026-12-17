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
- `timeout`：单步超时，默认 10s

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
| GET | `/api/health` | 浏览器、provider、LLM 状态 |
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

## 已知边界（骨架刻意没做）

- 无并发调度、无重试、无定时任务
- 用例/执行索引在 localStorage，换浏览器或清缓存会丢（截图仍在 `runs/`）
- 登录态复用、测试数据准备未接入
- 定位缓存只记录 `learned`，还没有自动回写用例文件
- 没有 trace viewer、视频录制、CI webhook

## 下一步

1. **定位缓存回写**：把 `learned.testId` 自动写回用例，回归阶段零 AI 调用
2. **自愈**：失败步骤局部重定位，成功后标记"已自愈待确认"
3. **用例管理迁移**：localStorage → 后端存储，支持多环境、多账号
4. **CI 集成**：按 PR 触发、只跑受影响用例
