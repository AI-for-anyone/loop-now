# fakepi

[English](README.md)

测试替身：模拟平台用到的 Pi CLI/RPC 子集（按 Pi 1.1.0 的源码写成），不调用任何模型。

```bash
go build -o /tmp/fakepi ./internal/server/executor/local/fakepi
/tmp/fakepi --version                      # 输出 $FAKEPI_VERSION，默认 1.5.1（平台支持的最低版本）；fakerelease 摆好的版本输出它自己的
/tmp/fakepi --mode rpc --session-dir /tmp/s  # RPC 模式，stdin/stdout 为 JSONL
```

## 参数

接受 `--mode rpc`、`--no-approve`、`--offline`、`--no-skills`、`--skill <p>`（可重复）、`-e <p>`（可重复）、
`--append-system-prompt <p>`、`--provider <p>`、`--model <m>`、`--session-dir <d>`、
`--session <file>`、`--no-session`；其他参数忽略。

- `FAKEPI_DUMP=<path>`：启动时把 `{"args":[...],"env":{...},"cwd":"..."}` 写入该文件（args 不含程序名）。
- `FAKEPI_NEUTRAL=1`：中性回复（给截图用）。默认回复改为 `Got it: <消息>`：去掉平台加的运行 ID 一行（`Run ID for this turn: …`，旧会话里的 `本轮运行ID：…` 也认）与指令词，
  保留换行，什么都不剩时为 `Got it.`；`!text` 照旧优先。扩展对话标题、压缩摘要、可重试错误与崩溃时的 stderr 两种模式下都是英文。
  不设时行为不变。服务端只把白名单里的变量传给 Pi，所以经服务端启动时还要把它加进
  `LOOP_NOW_EXEC_ENV_PASSTHROUGH`（例如 `LANG,LC_ALL,TZ,FAKEPI_NEUTRAL`）。
- `FAKEPI_HOLD_FILE=<路径>`：该文件不存在时，一轮在输出回复前一直等（abort 会打断等待），让测试决定一轮何时结束，而不是跟固定时长赛跑。
  与上面的 `FAKEPI_NEUTRAL` 一样需要放行。
- `--session <file>`：文件不存在时向 stderr 输出错误并以 1 退出（注意：真实 Pi 1.1.0 对路径形式的
  `--session` 会在该路径新建会话，不会报错）。和 Pi 1.7.0 一样，会话在会话头 `cwd` 写的文件夹里干活，而不是 fakepi 启动时所在的文件夹；
  那个文件夹不在了，就输出 Pi 的报错并以 1 退出。`--fork <file>` 把会话复制成一个新会话，在 fakepi 启动时所在的文件夹里干活。
- 未指定 `--session` 时，会话文件为 `<session-dir>/<时间戳>_<id>.jsonl`，收到第一条 prompt 时才创建；
  首行为会话头，之后每条用户、助手、工具结果消息追加一行。

## 命令

`get_state`、`set_model`、`get_commands`、`prompt`、`abort`、`clear_queue`、`get_session_stats`；其他命令返回 `success:false`。
`set_model` 在提供方与启动时相同时把下一轮换成该模型，否则失败 `Model not found: <provider>/<model>`（与 Pi 相同）；`FAKEPI_REFUSE_SET_MODEL` 指向的文件存在时总是失败。
`get_commands` 按启动参数列出命令：每个 `-e <文件>`（`builtin:` 除外）一条扩展命令，名字为文件名去掉扩展名；每个 `--skill <目录>` 一条 `skill:<目录名>`。
与 Pi 一样，首字符为 `/` 且命令名是其中某条扩展命令的 prompt 由扩展直接处理：响应 `disposition: "handled"`，没有本轮事件。
`get_session_stats` 按 Pi 1.1.0 的 `SessionStats` 结构返回本进程报告过的全部用量之和（含工具结果、压缩与缓存预热），`cost` 恒为 0。
运行中再收到 `prompt` 返回 `success:false`（与 Pi 相同）。`abort` 在运行中先发出
`message_end`（stopReason `aborted`，含已输出文本）与 `agent_settled{aborted:true}`，再返回响应；
空闲时立即成功。stdin 结束即以 0 退出。

## prompt 指令

prompt 文本中以 `!` 开头、以空白分隔的词。默认回复 `echo: <消息>`（有指令时去掉指令词），分 3 段流式输出。

| 指令 | 行为 |
|---|---|
| `!text=<s>` | 回复文本，`_` 代表空格 |
| `!tool=<name>` | 回复前先执行一次工具调用（可重复） |
| `!step=<s>` | 在工具调用和回复之前，用一条单独的 assistant 消息说 s（`_` 代表空格），这条消息还执行一次 bash 调用（`echo <n>`），模仿 Pi 在命令之间说话（可重复，按顺序） |
| `!toolfail=<name>` | 同上，但 `isError: true` |
| `!sleep=<duration>` | 文本分段之间休眠（Go duration），可被 abort 打断 |
| `!ask=<method>` | 回复前发一个 `extension_ui_request`（confirm、select、input；select 的选项为 staging、production），等到 `extension_ui_response` 后回复 `answer confirmed=…`、`answer value=…` 或 `answer cancelled`；可被 abort 打断 |
| `!bash=<command>` | 跑一次 bash 工具调用（`_` 代表空格；可重复，都放在同一条助手消息里）。加载了 Loop Now 的权限关口（`-e …/pi-permission-gate.mjs`，并有 `LOOP_NOW_PERMISSION_MODE`/`LOOP_NOW_PERMISSION_NONCE`；缺了这两个就和关口一样以 78 退出）时，在 `tool_execution_start` 之后发关口的对话框（标题 `loop-now:permission:<nonce>` 的 `input`，placeholder 是请求 JSON，`why` 为 `mode`）并等回答：批准就运行（`ran: <command>`）；拒绝或取消则以理由作为出错的工具结果。回复里逐条写 `allowed <command>` 或 `blocked <command>: <reason>`；可被 abort 打断 |
| `!review=<verdict>` | 加载了关口时，每个 `!bash` 的对话框之前先发关口的模型复核报告（以标记为 key 的 `setStatus`，按当前模型记 50 输入 / 1 输出）；`yes` 不问直接运行，其它结果照样问，`why` 为 `review_<verdict>` |
| `!gatebad` | 关口对话框里的请求读不出来 |
| `!error=<msg>` | 最终助手消息 stopReason `error`，errorMessage 为 msg（`_` 代表空格）；未给 `!text` 时不输出文本 |
| `!retry` | 先输出一条 stopReason `error` 的助手消息，再输出成功的回复（模拟自动重试） |
| `!crash` | 回复的第一段文本发出后以 3 退出 |
| `!noabort` | 忽略 abort：永不响应，继续休眠 |
| `!rejectprompt` | prompt 响应 `success:false`，error 为 `rejected` |
| `!handled` | prompt 响应 `data: {"disposition":"handled"}`，不发出任何事件 |
| `!nosession` | 本轮不写会话文件（模拟首轮在落盘前失败） |
| `!model` | 回复 `model=<provider>/<model> thinking=<level>`：本轮用的模型和思考强度 |
| `!cwd` | 回复 `cwd=<文件夹>`：会话在哪个文件夹里干活 |
| `!version` | 回复 `version=<v>`：这个进程扮演的版本（同 `--version`） |
| `!usage=I,O[,CR[,CW[,R]]]` | 本轮每条已结束的助手消息带这份用量（输入、输出、缓存读、缓存写、推理）；默认全为 0 |
| `!context` | 本轮每条已结束的助手消息把会话的上下文作为输入用量（会话文件里每条用户消息算 10000，手动压缩（`compact` 会把它写进会话文件）把之前的全部算成 1000），输出为 5 |
| `!respmodel=<name>` | 助手消息带 `responseModel` |
| `!toolusage=I,O[,CR[,CW]]` | 工具结果消息带这份用量 |
| `!compact=I,O[,CR[,CW]]` | 最终回复前输出 `compaction_start`/`compaction_end`，`result.usage` 为这份用量 |
| `!warm=I,O[,CR[,CW]]` | 最终回复前输出一条缓存预热的用量条目（`entry_appended`，`kind` 为 `cache_warm`） |
| `!warmafter=I,O[,CR[,CW]]` | `agent_settled` 约 50ms 后输出一条缓存预热的用量条目（两轮之间） |

助手消息结束时都带 `durationMs`；`!crash` 退出前向 stderr 写一行 `fakepi: simulated crash`。
