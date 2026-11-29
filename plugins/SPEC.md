# Loop Now 插件系统（第二版）实施规范

状态：2026-10-27 与用户逐项讨论后定稿，第一版插件系统整体拆除、由本规范替代。本文只写合同与边界，实现细节各会话自定并在报告里说明。与本文冲突的旧代码、旧文档一律以本文为准。

2026-11-28：插件只保留平台侧。原来的 Agent 侧（给 Agent 的 Pi 扩展、Skills、MCP 服务器、CLI 与配置、账号变量，插件注册的模型提供方与订阅登录，按 Agent 授权，Pi 扩展对话框）连同官方 playwright 插件一并拆除。原因：用户决定只要平台侧的插件，为 Pi 单独做的部分删除（“插件要修改一下，我们只需要保留平台侧的插件，之前为pi单独做的要删除”）。对话页的 `/pi:<name>` 命令是 Pi 运行时自己的功能，保留（§14）。

## 0. 已确认的决定

1. 插件就是它的**平台侧**：跑在一个共享的常驻 Node 宿主进程里（VS Code 扩展宿主模式），不是每插件一进程。插件不给任何 Agent 东西。
2. Hook 分四种：拦截（可阻止）、修改（顺序合并）、认领（第一个处理者赢）、观察（并发、结果忽略、排队不丢）。每种有默认超时和超时策略。
3. 宿主给平台侧四样公共设施：持久状态、密钥保管、事件带够上下文（正文按权限另取）、配置表单由平台按 JSON Schema 生成。外发 HTTP 的重试与投递记录放在 SDK 库里，不进宿主；投递记录按约定的状态键写入，插件页读出展示。
4. 包格式：一个目录加清单，必须有平台侧；安装来源为市场索引仓库、git、本地目录；按项目启用；SDK 是 npm 包。
5. 不做沙箱。信任靠：来源分级、安装前展示组件与权限、启用时逐项确认、全局一键停用、日志归到插件。签名以后再加。
6. webhook 通知做成随平台发布的官方插件，既是示例也替代外部身份收件箱的轮询。
7. 项目只能由人（外部身份或控制台）创建，与插件无关，已上线。
8. 旧系统（`plugins/host|sdk|builtin|pi|playwright`、`internal/server/platformplugin`、`web/src/features/plugins`、迁移 022 的表、相关 API）全部拆除。

清单放在 `package.json` 里而不是单独文件（见 §2）。

## 1. 总体结构

```
┌──────────────┐  stdio JSON 行（控制、事件、确认、日志）  ┌──────────────────────┐
│  Go 服务      │ ───────────────────────────────────────▶ │  插件宿主（Node，常驻） │
│  loop-server  │ ◀─────────────────────────────────────── │  加载所有平台侧         │
│              │  HTTP /api/v1（插件令牌，按权限范围）     └──────────────────────┘
└──────────────┘
```

- Go 服务负责：安装与版本、项目启用、事件产生与持久化、宿主进程监护、插件令牌与权限校验。
- 宿主负责：加载平台侧、分发事件、执行 Hook、提供状态与密钥、收集日志。宿主自身不含任何业务逻辑。

## 2. 包格式与清单

一个插件是一个目录（本地、git 克隆或 npm 包），`package.json` 是唯一清单：

```json
{
  "name": "@example/loop-now-webhook",
  "version": "1.2.0",
  "description": "收件箱有新消息时 POST 到回调地址",
  "keywords": ["loop-now-plugin"],
  "loopNow": {
    "id": "webhook",
    "displayName": "Webhook 通知",
    "minPlatformVersion": "2026.11",
    "platform": "./platform/index.ts",
    "events": ["inbox.received"],
    "permissions": ["inbox.read", "state"],
    "configSchema": { "...": "JSON Schema；secret 字段加 \"x-secret\": true；项目级可覆盖的字段加 \"x-scope\": \"project\"" },
    "accounts": [{ "kind": "lark", "label": { "en-US": "Lark account", "zh-CN": "飞书账号" }, "fields": { "...": "JSON Schema" }, "multiple": true }],
    "actions": [{ "id": "resend", "label": { "en-US": "Resend", "zh-CN": "重发" }, "where": ["identity"], "fields": { "...": "JSON Schema" } }],
    "http": true,
    "schedule": [{ "id": "sweep", "cron": "*/10 * * * *" }],
    "channels": [{ "id": "lark", "label": { "en-US": "Lark", "zh-CN": "飞书" } }]
  }
}
```

规则：

- `loopNow.platform`（平台侧入口文件）必须有。没有 `loopNow` 段的目录不是插件。
- 清单里的 Agent 侧字段不再属于格式：`pi` 段（extensions、skills、prompts……）以及 `loopNow.mcpServers`、`loopNow.bin`、`loopNow.providerState`。只有 Agent 侧的包（纯 Pi 包，或有 `loopNow` 段却没有 `loopNow.platform`）拒绝安装，消息列出这些字段；两侧都有的包照常安装，Agent 侧字段不读、不校验、不用，清单的 `ignoredAgentSide` 列出它们（`pi` 段的每个键按字母序，然后是 loopNow 的三个），安装预览和插件详情据此说明。2026-11-28 前存下的清单读出时同样换算出 `ignoredAgentSide`。
- `loopNow.id` 是平台内唯一标识，小写字母、数字、连字符，安装后不可改；`name` 是 npm 名，两者无关。
- `loopNow.displayName` 与顶层 `description` 可以是字符串，也可以是按语言的对象，如 `{ "zh-CN": "Webhook 通知", "en-US": "Webhook notifications" }`。
  - 对象至少一项；键为语言标签，按 BCP 47 的写法，须匹配 `^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$`（如 zh-CN、en-US、en）；值去掉首尾空白后非空。不合格的对象，以及数字、数组、布尔、null，一律拒绝安装。
  - A string counts as English and is shown in every language. An empty or missing `displayName` falls back to the npm name, then to `id`.
  - 平台原样保存并原样返回，保留作者写的键顺序。
  - 控制台按当前语言取，没有时依次用 zh-CN、en-US、作者写的第一项；服务端没有语言的地方（插件表的显示名、插件发件人名的兜底）依次用 zh-CN、en-US、第一项。
  - 发布到 npm 的插件，npm 期望 `description` 是字符串；只从 git、本地目录或市场安装的插件不受影响。
- The labels in `loopNow.accounts`, `loopNow.actions` and `loopNow.channels`, and `title` and `description` at any level of `configSchema` and of the account and action `fields` schemas (including the `oneOf` entries that name enum options), are localized text with the same rules as `displayName`. Official plugins write `en-US` first, then `zh-CN`.
  - A value with the wrong shape is rejected at install, with its path in the message, such as `loopNow.configSchema.properties.url.title` or `loopNow.channels[0].label`. A `title` or `description` that is neither a string nor an object is rejected as an invalid JSON Schema.
  - JSON Schema wants strings in `title` and `description`, so the platform validates values against a copy of the schema with the English text in place of each localized one. The stored and returned schema stays as written.
  - Where the server puts such a label into a log or a message, it uses the English text: `en-US`, then `zh-CN`, then the first entry.
- **清单说了算**：平台侧在代码里订阅的事件、调用的平台接口范围，必须在 `events`、`permissions` 内，超出的订阅在加载时报错并让插件进入"错误"状态；超出范围的 API 调用返回 403 并记录到插件日志。
- `configSchema` 由平台渲染成表单；`x-secret` 字段只写不回显；`x-scope: project` 字段在项目启用时可覆盖，其余为全局值。
- `accounts` 声明账号种类，`fields` 是账号字段的 JSON Schema：顶层字段加 `"x-secret": true` 的与配置的 secret 字段一样只写不回显（控制台只显示是否已填），`x-scope` 只对 `configSchema` 有效；账号由人在项目里添加，平台侧用 `api.accounts.list(projectId, kind)` 读取（需 `accounts.read`）。
- `minPlatformVersion` 按平台的发布版本比较（形如 `2026.11`），不满足时拒绝安装。
- 安装目录为 `<work root>/platform/plugins/<id>/<version>/`，数据目录为 `<work root>/platform/plugins/<id>/data/`（跨版本保留，卸载时询问是否删除）。两者分别以环境变量 `LOOP_NOW_PLUGIN_ROOT`、`LOOP_NOW_PLUGIN_DATA` 提供给宿主。
- 依赖安装：npm 与 git 来源在安装时执行 `npm ci --ignore-scripts --omit=dev --omit=peer`（无锁文件则 `npm install`，参数相同）；本地目录来源不安装不修改，依赖由作者负责。不装 `peerDependencies`（`@loop-now/plugin-sdk` 由宿主提供，声明为 peer），所以插件的运行依赖要用的 peer 依赖须直接列进插件自己的 `dependencies`。

### 2.1 Agent 侧（2026-11-28 移除）

插件不再给 Agent 任何东西（见文首）；清单里的 Agent 侧字段按 §2 处理。

### 2.2 平台侧的 API

```ts
import type { PluginAPI } from '@loop-now/plugin-sdk';
export default function register(api: PluginAPI) {
  api.on('inbox.received', async (event, ctx) => { /* 观察 */ });
  api.on('node.before_submit', async (event, ctx) => ({ block: true, reason: '...' })); // 拦截
  api.on('sleep.before_schedule', async (event) => ({ patch: { durationSeconds: 600 } })); // 修改
  api.on('console.command', async (event) => ({ handled: true, reply: '...' })); // 认领
  api.actions.register('resend', async (input, ctx) => ({ notice: '已重发' }));
  api.http.handle(async (req) => new Response('ok')); // 平台把 /plugins/<id>/http/* 转到这里
  api.schedule.on('sweep', async () => {});
  api.channels.register('lark', { inbound: ..., outbound: async (message) => {} });
  api.state.get/set/delete/list(key[, { projectId }]);
  api.config.get([projectId]); api.secrets.get(name); api.accounts.list(projectId, kind);
  api.platform.fetch('/agents/...', { method, body }); // 带插件令牌的 /api/v1
  api.log.info/warn/error(...);
}
```

- `register` 可以是异步的；宿主等它返回后才认为插件就绪。工厂里不要起定时器或连接，放到 `api.lifecycle.on('start' | 'stop')`。
- 所有注册都返回取消函数，插件停用或卸载时宿主统一释放；作者不手动清理。
- `ctx` 带 `eventId`、`projectId`、`agentId`、`signal`（超时或停用时触发）。

### 2.3 README

- 插件根目录的 `README.md` 是默认说明，`README.<语言>.md`（如 `README.zh-CN.md`、`README.en-US.md`）是语言版本，语言标签的写法同 §2 的 `displayName`。
- 写给使用者：前提、安装、配置、怎么用。
- 控制台在插件详情和安装预览里展示（`GET /plugins/{id}/readme`、`GET /plugin-previews/{previewId}/readme`，带 `locale`）。Markdown 原样显示，相对链接和图片不解析，需要时写完整地址。
- 选文件：只看插件根目录的直接子文件，基名不区分大小写。
  - 给了语言（如 zh-CN）时依次找 `README.zh-CN.md`、`README.zh.md`、`README.md`；没给时先找 `README.md`。都没有时取按语言标签排序的第一个 `README.<语言>.md`。
  - 软链接解析后须仍在插件目录内，否则当作没有。
  - 超过 1 MiB 只显示前 1 MiB。
- 官方插件须有 zh-CN 和 en-US 两份：一份可以是 `README.md`，另一份用 `README.<语言>.md`（如 `README.md` 写英文、`README.zh-CN.md` 写中文）。

## 3. 宿主进程

- 平台启动时拉起一个宿主：`node <平台内置 host 入口>`，工作目录为 `<work root>/platform/plugins/`，`stdin/stdout` 走协议，`stderr` 逐行进平台日志并标注来源插件（宿主在每行前缀 `[<id>]`）。
- 协议的权威定义在 `api/plugin-host-protocol.md`（server 维护，plugin 会话按它实现宿主）。概要：每行一个 JSON，`{"id","type","plugin","payload"}`。Go→宿主：`load`、`unload`、`config_changed`、`event`（观察，需 ack）、`call`（拦截/修改/认领，同步等结果）、`action`、`http`、`schedule`、`shutdown`。宿主→Go：`ready`、`ack`、`result`、`log`、`state_get/state_set`（宿主不直连数据库，状态读写经 Go）、`platform_call`（可选；默认插件直接用 HTTP）。
- 事件持久化：Go 在事务提交后把事件写入 `plugin_events`，按订阅生成 `plugin_event_deliveries(plugin_id, event_id, status, attempts, last_error)`。观察类事件至少送达一次，宿主处理完回 `ack` 才标完成；宿主重启后从未完成处继续，顺序按事件时间，同一插件串行、不同插件并行。
- 同步类（拦截、修改、认领）不持久化；按注册顺序逐个调用；默认超时 15 秒；超时策略：拦截默认放行（清单可声明 `"failClosed": true` 改为阻止），修改默认跳过该插件，认领默认当作未处理。超时只是不再等待，宿主随后向插件发 `signal`。
- 崩溃策略：宿主退出即重启，5 分钟内第 3 次退出后停止重启，所有插件标为"宿主已停止"，插件页显示崩溃前最后在处理的事件和插件。人可在页面上"重新启动宿主"。
- 一键停用：全局设置里"停用全部插件"，Go 停止宿主；重新启用时恢复。
- 版本更新：安装新版本后旧版本进程内卸载、新版本加载（`unload` 再 `load`）。

## 4. 事件目录

事件记录的固定字段：`id`（ULID）、`type`、`at`、`projectId|null`、`agentId|null`、`taskId|null`、`runId|null`，加该类型自己的字段。正文一律不带，用权限范围内的 API 取。

| 种类 | 事件 | 结果 |
|---|---|---|
| 拦截 | `run.before_start`（origin、messageId）、`task.before_start`、`node.before_start`、`node.before_submit`（可拒绝这次提交：节点保持原状，Agent 看到插件给的原因后可以改了再交）、`inbox.before_send`（from、to） | `{ block: true, reason }` 或空 |
| 修改 | `message.before_enqueue`（控制台或渠道发给 Agent 的消息，可改 text、attachments）、`inbox.before_deliver`（Agent 发出的消息送达前）、`sleep.before_schedule`（durationSeconds、wakeCondition） | `{ patch }`，按字段合并 |
| 认领 | `console.command`（对话框里的 `/xxx`） | `{ handled: true, reply }` |
| 观察 | `run.queued`、`run.started`、`run.ended`（status、endReason、tokens）、`task.started|waiting|blocked|completed|cancelled`、`node.started|submitted|blocked`、`inbox.received|read|cancelled`（from、to、threadId、isQuestion、excerpt≤80）、`question.asked|answered`、`sleep.requested|woken`、`agent.created|updated|deleted`、`pi.started|exited`（reason）、`model.retry`、`context.compacted`、`folder.changed`（层级、路径、改者）、`plugin.enabled|disabled|config_changed`、`channel.outbound`（Agent 回复了某个插件发来的消息，送给该插件的渠道处理器，需 ack） | 无 |

事件名与 `lifecycle_events` 现有的类型名尽量一致；新增的由 server 在 `api/openapi.yaml` 的 `PluginEvent` 模式里逐个列出字段，作为对插件作者的合同。

## 5. 权限范围

清单 `permissions` 可选值（第一版）：

`agents.read`、`agents.write`（改配置、唤醒）、`tasks.read`、`tasks.write`（建任务、节点动作）、`runs.read`、`inbox.read`（含正文）、`inbox.send`、`folders.read`、`folders.write`（项目与全局上下文文件夹）、`identities.read`、`state`、`accounts.read`。

事件订阅不占权限位，由 `events` 单独声明；安装时两者都展示。插件令牌（`lnp_` 前缀）由 Go 按插件签发，只含声明的范围，宿主按插件注入；HTTP 层对每个操作标注所需范围（`x-plugin-scope`），超出返回 403。

## 6. 安装、启用、信任

- 来源：`loopctl plugin install <market-name>[@version] | <git url>[@ref] | <local dir>`；`plugin update <id>`、`plugin remove <id>`、`plugin list`、`plugin validate <dir>`、`plugin pack <dir>`。页面上同样三种来源。
- 市场：一个 git 仓库，根目录 `loop-now-market.json`：`{ "name", "plugins": [{ "id", "source": "git:...@ref" | "npm:...", "version", "displayName", "description", "verified": true }] }`；`version` 是该条目当前版本，检查更新按它和已装版本比较；`displayName`、`description` 可以按语言写，规则同 §2。官方市场地址来自服务设置 `LOOP_NOW_PLUGIN_MARKET_URL`（官方市场建立前为空），全局设置里可加别的市场。
- 信任分级：官方市场和 `verified` 的直接装；其他来源在页面上要确认，CLI 要 `--force`。安装前展示：平台侧有什么（操作按钮、渠道、HTTP 入口、定时）、订阅的事件、权限范围、配置项、账号种类，以及包里声明了但不会用的 Agent 侧字段（`ignoredAgentSide`）。
- 项目启用：在项目插件页启用并填写项目级配置；未启用的项目不产生事件给该插件。
- 版本固定：安装时记录精确版本（npm 版本、git 提交），更新是显式操作。
- 官方插件随平台发布：`webhook`、`hello`（平台侧的最小示例，兼作文档）。官方插件源码放在 `plugins/official/<id>/`，平台启动时注册为"内置来源"，安装与第三方一样走流程。

## 7. 页面

- 插件市场（全局）：已安装列表（状态、版本、启用项目数）、安装入口（市场浏览、git、本地目录）、全局停用开关、宿主状态。
- 插件详情：概览（清单展示）、配置表单、账号、日志（宿主日志按插件过滤，保留 7 天）、事件（最近投递与失败）、投递记录（读约定状态键 `deliveries/*`）、操作按钮（where 为 global 的）。
  投递记录的约定：SDK 的重试库把每次投递写到状态键 `deliveries/<ULID>`，值为 `{ "id", "at", "eventId", "eventType", "target", "status": "pending" | "delivered" | "failed" | "abandoned", "attempts", "nextAttemptAt" | null, "lastStatusCode" | null, "lastError" | null, "updatedAt" }`；插件页按键前缀 `deliveries/` 读出、按 `at` 倒序显示；库保留最近 500 条，更早的自动删除。
- 项目插件页：启用开关、项目级配置、账号管理。
- 控制台操作按钮：按清单 `where`（`agent`、`task`、`project`、`identity`、`global`）出现在对应页面，带表单弹窗，结果以提示显示。
- 设计：先出设计稿到现有画布风格（A4），用户看过再实现。

## 8. 数据

新迁移 031：

- `plugins(id text pk, display_name, source jsonb, version, manifest jsonb, install_dir, status, last_error, installed_at, updated_at)`
- `plugin_versions(plugin_id, version, manifest, install_dir, digest, installed_at)`
- `plugin_config(plugin_id, project_id null, values jsonb, secrets jsonb, revision)`（项目级覆盖一行一项目）
- `project_plugins(project_id, plugin_id, enabled)`
- `plugin_accounts(id, plugin_id, project_id, kind, name, values jsonb, revision, deleted)`
- `plugin_state(plugin_id, project_id null, key, value jsonb)`
- `plugin_events(id, type, at, project_id, agent_id, task_id, run_id, data jsonb)`
- `plugin_event_deliveries(plugin_id, event_id, status, attempts, last_error, acked_at)`
- `plugin_tokens(plugin_id, token_hash, scopes jsonb)`
- `plugin_host_log(at, plugin_id null, level, line)`（或文件日志，server 定）

SQLite 迁移 20（2026-11-28）：删除 `agent_plugin_grants`、`extension_dialogs` 以及 `plugin_versions` 的 `providers`、`providers_error`、`provider_state`；插件提供方的订阅登录由服务端在启动时清掉（项目账号按删除账号处理，平台 Agent 自己的登录按清除凭证处理，`<work root>/platform/provider-states/` 整个删除）。

拆除：迁移 022 的全部表与 `task_records.platform_plugins_captured`；迁移 005 的表如确认无其他用途一并删除（server 先核对 `agent_credentials.template_source` 与 CLI 凭证模板的关系，有用则保留 005）。本机数据库里旧表内容不迁移，直接删除（用户已同意全部推倒；Playwright 旧包未在任何项目启用）。任务快照里的 `PluginScope` 等字段删除，快照版本升级，旧任务读取时按无插件处理。

## 9. 分步与分工

三个阶段已于 2026-10 至 2026-11 完成；当时的分工表随 Agent 侧一起删除（2026-11-28）。

## 10. 不做的事

- 不做沙箱、不做签名（以后再说）。
- 不迁移旧插件数据。
- 不在宿主里放业务逻辑；平台能力只通过事件和 HTTP API 暴露。
- 不给 Agent 任何插件的东西：没有 Agent 侧，没有按 Agent 授权，插件也不注册模型提供方（2026-11-28）。

## 11. 第三阶段合同细化（2026-10-27 补）

- **插件作为发件方**：`inbox.send` 范围让插件以发件方 `{ kind: "plugin", pluginId, channelId?, displayName }` 给 Agent 发消息（`POST /inbox/messages` 的插件版），在对话里像外部身份一样显示；Agent 的回复按线索路由回该插件，以 `channel.outbound` 事件送达（含 threadId、messageId、文本摘要，正文用 `inbox.read` 取），插件再发到飞书之类。Agent 在插件线索里回复时可以带选项提问（2026-10-28 补，迁移 033）：`channel.outbound` 带 `isQuestion` 与 `question: { id, options: [{ id, label }], allowText, deadline | null } | null`，形状与 `identity.inbound` 相同；插件用 `inbox.send` 范围回复该问题（`optionId` 或 `text`，SDK `api.channels.answer`）即作答，效果与外部身份作答一致（已回答、任务由等待转回、提醒 Agent），审计 actor 为 plugin。插件自己不能发出问题（带 options 返回 422），回复不属于自己的线索返回 403。宿主 load 与 `config_changed` 载荷里的 `config.projects` 只含启用了该插件的项目（SDK `api.config.projects()`）。平台不接收渠道的原始消息，所以没有 `channel.inbound` 认领事件：渠道插件自己通过 HTTP 入口或长连接收消息，再调 `inbox.send`。
- **HTTP 入口**：清单 `http: true` 的插件在外部 TLS 口得到无令牌路径 `/hooks/<id>/*`（供飞书等回调），在控制台口得到 `/api/v1/plugins/<id>/http/*`（需控制台或插件令牌）。平台把方法、路径、头、正文（≤ 1 MiB）转给宿主 `http` 请求，30 秒超时，原样返回插件的状态码、头和正文；签名校验由插件自己做；每插件每秒 20 次限流。
- **控制台操作按钮**：`POST /plugins/{id}/actions/{actionId}`，体为 `{ where: { projectId?, agentId?, taskId?, identityId? }, input }`，转宿主 `action` 请求，30 秒超时，返回 `{ notice, url? }`；页面按清单 `where` 决定在哪些页面显示按钮，按钮带按 `fields` 生成的表单。
- **定时**：清单 `schedule[]` 由 Go 按 cron 触发宿主 `schedule` 请求，同一条目不并发，错过的不补；不再有 `schedule.tick` 事件。
- **市场**：市场是一个 HTTPS 可取到的 `loop-now-market.json`（git 仓库 raw 地址即可），`GET /plugin-markets` 汇总各市场的条目并标出已安装与可更新，`POST /plugin-previews` 的来源增加 `{ kind: "market", market, id, version? }`；检查更新按市场里的最新版本比较。
- **保留期**：`plugin_events` 与投递记录保留 30 天，由 server 定时清理（宿主日志 7 天不变）。

## 12. 插件代管外部身份（2026-10-28 补，用户决定）

目的：任务或常态里的 Agent 要人决定时，给某个外部身份发消息或提问；这个身份由一个插件的渠道代管，插件把消息推到飞书、Slack、邮件等，再把人的回复以该身份的名义送回平台。平台只做机制，具体渠道由插件作者实现；官方 `webhook` 插件扩展为参考实现。

- **清单**：`loopNow.channels[]` 的条目可加 `"manageIdentities": true`，表示该渠道能代管外部身份；需要权限 `identities.manage`。安装预览里展示"可代管外部身份"。
- **绑定**：外部身份多一个字段 `managedBy: { pluginId, channelId } | null`。`PUT /external-identities/{id}/manager`（只限控制台，与其他身份操作一致）设置或清空；只能选已安装且渠道声明了代管的插件；一个身份最多一个代管者。插件停用或宿主停止时绑定保留、页面提示"代管插件未运行"；卸载插件时清空绑定。外部身份是平台级的，不看项目启用。
- **入站事件** `identity.inbound`（观察类，只送给代管插件，需 ack，排队不丢）：`{ identityId, messageId, threadId, from: { kind, agentId|null, name }, projectId|null, taskId|null, nodeRunId|null, isQuestion, question: { id, options: [{ id, label }], allowText, deadline|null } | null, excerpt }`。正文和线索用 `identities.manage` 范围下的身份收件箱读取接口取（`GET /external-identities/{id}/inbox`、`.../inbox/{messageId}` 对代管插件开放，只限它代管的身份）。
- **替身份回复**：插件令牌调 `POST /inbox/messages/{messageId}/reply` 与回答提问的现有接口时可带 `asIdentityId`；只允许它代管的身份，否则 403；审计记 actor `plugin`、`onBehalfOf` 身份。回复后对发起方（Agent、任务节点）的效果与该身份亲自回复完全一致：提问被回答、任务由等待转回。
- **SDK**：`api.channels.register(id, { identityInbound: async (event, ctx) => {} })`；`api.identities.read(identityId, messageId)`、`api.identities.reply(identityId, messageId, { text })`、`api.identities.answer(identityId, questionId, { optionId } | { text })`；本地先校验 `identities.manage` 与渠道声明。
- **webhook 参考实现**：新增配置 `publicBaseUrl`（对方回调用的平台外部地址）与 `manageIdentities` 开关；代管身份收到消息或提问时 POST 事件本体，提问附 `question.options` 与 `answerUrl = <publicBaseUrl>/hooks/webhook/answer`；对方 POST `{ messageId, questionId?, optionId? | text }` 到该入口，插件用同一密钥验签后调 `api.identities.answer` 或 `reply`。README 写明如何照此接飞书等渠道。
- **页面**：外部身份页加"代管"选择（列出可代管的插件与渠道、当前状态）；插件详情"包含"里列出可代管的渠道；代管插件未运行时身份页提示。
- 存储：迁移 032（`identity_managers`、审计的 `on_behalf_of`）。代管插件对被代管身份的消息只收到 `identity.inbound`，不再同时收到 `inbox.received`。
- **分工**：server 做清单字段、绑定接口、`identity.inbound`、`asIdentityId`、`identities.manage` 范围与审计；plugin 做 SDK 与 webhook 扩展；web 做身份页与插件页展示。做完一起部署。

## 13. 插件注册的模型提供方与订阅登录（2026-11-28 移除）

插件不再注册模型提供方；服务端启动时清掉它们留下的订阅登录与状态目录（见 §8）。选过这类提供方的 Agent 配置不变，但提供方已不在模型目录里，运行时报 `credential_unavailable` 并提示换模型。

## 14. 对话页的 Pi 命令（2026-11-10 补，用户决定）

Pi 的 RPC 模式下，首字符为 `/` 的提示会被 Pi 当作命令：扩展注册的命令直接执行（不交给模型），技能命令 `/skill:<名称>` 与提示模板展开成普通提示。平台约定在前端把这类命令写成 `/pi:<name>`：

- **发送**：对话页消息以 `/pi:<name>` 开头（name 非空、不含空白）时，消息照原文保存与显示，执行时发给 Pi 的是 `/<name>` 加其余原文，不加运行 ID 与平台通知；带图片时图片照常交给 Pi（扩展命令不用图片，技能命令与提示模板展开后随提示交给模型）。这类消息不给插件的 `console.command` 认领。不带 `pi:` 的 `/xxx` 维持原样：先给插件认领，没人认领时作为普通消息（带运行 ID）交给 Agent，所以不会触发 Pi 命令。任务节点的消息不做改写。
- **结果**：执行记录带 `piCommand: { name, handled, notices, truncated }`。handled 为 true 表示 Pi 直接处理了命令、没有交给模型，这一轮以 completed 结束，没有助手回复。`notices` 是命令执行期间扩展用 `ctx.ui.notify` 给出的输出：2026-11-28 起平台只给 Pi 加载自己的扩展，它们不注册命令也不调用 `ctx.ui`，所以新的执行记录里总是空的，之前的记录照常显示。Pi 若仍发来对话类请求，平台立刻按取消回应，不转成提问。命令事后用 `sendUserMessage` 等触发的新一轮模型回复不算进这次执行（已知限制）。
- **列表**：`GET /agents/{agentId}/commands` 返回 Agent 上次启动 Pi 时（RPC `get_commands`）读到的提示模板与技能命令（技能来自 Agent 的 Skills 与平台自己的 loopctl）；平台不为列命令专门启动 Pi，从没启动过时为空。插件平台侧的 `console.command` 是认领型 Hook，没有可列举的命令名，不在列表里。
