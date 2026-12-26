# context-compressor · 自主压缩工具

Operit2 ToolPkg 插件。把较早的对话楼层压缩成一份带楼层索引的结构化摘要，发送前由钩子把被压缩的楼层替换成摘要；数据库里的原文不动，随时可撤销、可按楼层取回。

- 包 ID：`com.viya.context_compressor`
- 版本：`0.4.0`，`api_version: 2.0.1`
- 入口：`main.js`（main 上下文，注册钩子）+ `packages/context_compressor.js`（sandbox 上下文，4 个工具）
- 共享模块：`shared/state.js`、`shared/guide.js`（压缩规范）、`shared/retrieval.js`（保存/清理）

## 压缩规范（shared/guide.js）

`compress_context` 分两步：只传 `through_floor` 时不写入，返回 `guide`（压缩规范）+ 这 N 层的楼层清单（`floors: [{floor, user_preview, message_count}]`）；AI 按规范写好 `overview` 和 `floor_notes`，再带上它们调一次才写入。

`guide` 内容：

1. **overview**：默认按 Operit 官方对话摘要提示词（`FunctionalPrompts.kt` 的 `SUMMARY_PROMPT`）——固定骨架「==========对话摘要==========」+【核心任务状态】【互动情节与设定】【对话历程与概要】【关键信息与上下文】+ 格式/内容要求。
2. **floor_notes**：每层 `{floor, about, key, body}`，`body` 是该层的压缩正文（必填），写清「用户说了什么 / 结论与决定 / 产出与参数 / 下一步」，能独立阅读。
3. **extra_requirements**（可选参数）：用户这次的额外保留要求，追加在官方规范之后，不改官方格式骨架。不传就完全按官方规范压缩。

## 设计

**楼层**：一条 USER 消息 + 它之后直到下一条 USER 之前的全部轮次（ASSISTANT / TOOL_CALL / TOOL_RESULT 等）。楼层号从 1 开始，按 USER 出现顺序递增。第一条 USER 之前的非 SYSTEM 轮次（如宿主自带的 SUMMARY、SWITCH）视为「楼层 0」，不参与压缩，原样保留。

**摘要由模型自己写**：插件不调用模型。AI 按用户给的压缩要求整理出 `overview`（总览）和每层的 `floor_notes`，调用 `compress_context` 写入一条修订。钩子只负责替换。

**非破坏性**：钩子只改本次发给模型的历史，不写回数据库。撤销 = 弹出末尾修订；想翻原文就调 `extract_floors`。

**只作用于当前会话**：所有工具都通过宿主 `getChatId()` 取当前会话，不接受调用方传入其他会话 id。

## 工具

| 工具 | 参数 | 说明 |
|---|---|---|
| `compress_context` | `through_floor:int` 必填；`overview:string`、`floor_notes:array`、`extra_requirements:string` 可选 | 两步式。① 只传 `through_floor` → 不写入，返回压缩规范 `guide` 和第 1..through_floor 层清单；② 带上 `overview` + `floor_notes` 再调 → 写入新修订，并把这次被压缩的楼层正文自动保存到 `retrieval/`（返回 `saved_text_path`），同时懒清理超过 14 天的旧文件（返回 `cleaned_files`）。`floor_notes` 每项 `{floor, about, key, body}`，必须覆盖 1..through_floor 且 `body` 非空，缺层或缺正文会报错。楼层号按上下文口径（最近一条官方摘要之后从 1 数）；`through_floor` 必须小于当前上下文楼层数（最后一层是当前轮，不允许一起压掉）。新 rev = 旧最大 rev + 1。返回渲染后的摘要文本、rev、压缩到的层数、`anchor_fp`（锚点指纹，不回传原文）、`saved_text_path`、`saved_error`、`cleaned_files`、`cleanup_error`。写入前先校验：读取不完整、锚点为空、楼层上限不对都直接报错不写入；并逐层记录楼层指纹 `floorSig`（钩子据此核对要替换的楼层）。 |
| `undo_compression` | `steps:int` 可选（默认 1） | 从末尾弹出 steps 条修订，并删掉这些修订对应的楼层正文文件（返回 `removed_files`）。steps 大于现有数量则全部弹出并在 message 里说明。返回剩余修订数、当前生效 rev 和压缩范围。 |
| `extract_floors` | `from_floor:int` 必填、`to_floor:int` 必填；`scope`、`include`、`tool_preview`、`keyword`、`save`、`max_chars` 可选 | 按楼层号召回原文。**默认 `include=text` 只返回正文**（用户消息 + 助手文本），不含工具调用/结果。`include=tools|all` 时用 `tool_preview`（默认 300 字，0=只要工具名，-1=全量）限制每条结果。`keyword` 只返回含关键词的行（带行号）。`save=true` 把召回文本写到 `retrieval/` 下的 txt 并返回 `saved_path`（供 grep/read）；内联部分仍受 `max_chars=12000` 限制，超出截断并提示。凭据会被替换为 `[REDACTED]`。`scope=context` 按上下文口径（官方摘要之后从 1 起），`scope=all` 按数据库全部楼层编号。返回 `total_chars`/`total_lines`/`keyword_hits`/`truncated`/`saved_path`。 |
| `compression_status` | 无 | 返回 revisions 列表（rev、through_floor、created_at、overview 前 80 字（先脱敏）、anchor_fp、has_floor_sig）、生效 rev、上下文楼层数 `total_floors`、官方摘要之前的楼层数 `before_floors`、数据库总楼层数 `db_total_floors`、`anchor_floor_in_db`，以及 `complete`/`read_error` 完整性标记。 |

### extract_floors 的取数与数楼层方式

1. 用 `Tools.Chat.getMessagesRange(chatId, { order:"asc", start, end })` 按 100 条一块循环拉全量，最多 50 块（5000 条）。第一块失败时回退到 `Tools.Chat.getMessages(chatId, { order:"asc" })`，并标记 `complete:false`。中途任何一页失败、或达到 50 块上限，都返回 `complete:false` 并在 `note` 说明，不会把部分结果当全量。
2. 数楼层：`sender` 小写后等于 `user` / `human` / `me`，或包含 `user` 且不含 `assistant`，视为用户消息；其余归到当前楼层。
3. 渲染：工具调用/结果从 `message.parts` 里 `kind` 为 `tool_call` / `tool_result` 的 part 渲染；`thinking` 跳过；`message.content` 若未被 parts 覆盖则补上（按内容是否已包含判断，不按长度比较）。
4. 渲染结果整体过一遍凭据遮蔽，再返回给模型。

## 钩子行为（main.js）

注册：`ToolPkg.registerPromptFinalizeHook({ id: "context_compressor_finalize", function: onPromptFinalize })`，`onPromptFinalize` 是模块导出函数。

每次 finalize 事件：

1. 取 `event.eventPayload`。
2. stage 过滤：`payload.stage || event.eventName`，不含 `send_to_model` 就直接 `return null`（宿主会依次派发 `before_finalize_prompt` 和 `before_send_to_model`，只处理后者）。
3. chatId：`payload.chatId` → `payload.metadata.executionContext.chatId`；为空 `return null`。
4. history：`preparedHistory || chatHistory`；为空 `return null`。
5. 读该 chatId 的有效修订（revisions 末尾）；没有就 `return null`。
6. 校验并重组（`applyCompression`）：
   - 只把带 `metadata.contextCompressor` 标记的轮次当作旧摘要，不按正文标题猜测；
   - 校验 `floor_notes` 严格覆盖 1..throughFloor；
   - 若修订的 throughFloor 已覆盖到 history 的最后一层（会吃掉当前待发送的用户轮），或楼层对应关系无法确认，直接 `return null`，保留原历史——**当前用户轮始终保留**；
   - 否则移除 floor ≤ throughFloor 的楼层、移除旧压缩摘要轮，在 SYSTEM（与前导轮）之后插入新的 SUMMARY 轮，其余按原顺序保留；
   - 已覆盖过（offset ≥ throughFloor）时直接 `return null`，不重复压缩。
7. 返回 `{ preparedHistory: 新数组 }`。

任何异常都被 catch，写 `debug.log` 后 `return null`，不阻断发送。

摘要轮：

```
{ kind: "SUMMARY", content: "<rendered>", metadata: { contextCompressor: { rev, throughFloor } } }
```

渲染文本：

```
【上下文压缩摘要｜rev {rev}｜已压缩第 1–{N} 层】
{overview}

楼层索引：
- 第 1 层：{about}｜{key}
...
楼层正文：
### 第 1 层 · {about}
{body}
...
（第 1–{N} 层原文已移出上下文；需要原文可调用 extract_floors 按楼层提取）
```

## 状态文件与日志

- 位置：插件配置目录下的 `compression_state.json`（`getPluginConfigDir()` → `ToolPkg.getConfigDir()` 依次探测）。
- 同目录 `context.json`：钩子记录的「本次发送上下文第 1 层用户消息开头」，每会话一条，只在变化时写；用来确认楼层编号起点没变。
- 同目录 `debug.log`：钩子每次应用压缩或出错时追加一行，包含会话 ID、修订号、压缩到的楼层、轮次数变化或错误文本；放弃替换时也写一行 `skip ... reason=...`（锚点不符、笔记范围不对等）。**这是本地日志，只写不读**，不联网、不上传。
- 结构：

```json
{
  "version": 1,
  "chats": {
    "<chatId>": {
      "revisions": [
        {
          "rev": 1,
          "createdAt": 0,
          "throughFloor": 12,
          "overview": "...",
          "floorNotes": [{ "floor": 1, "about": "...", "key": "..." }],
          "rendered": "..."
        }
      ]
    }
  }
}
```

有效状态 = `revisions` 最后一个元素；撤销 = 弹出末尾。

写入是原子的，且同一进程内串行化：

- `withStateLock` 把「读-改-写」串成一个接一个执行，两次写入或撤销并行时不会互相覆盖；
- 临时文件名带时间戳和序号（`.tmp.<ts>-<n>`），不会撞名；
- 写临时文件 → 回读校验长度 → `Tools.Files.move` 覆盖。
- 存在性检查是严格的：只有宿主明确返回 `exists=false` 才当文件不存在；检查失败或抛错时直接报错结束本次写入，**不会用空状态覆盖已有修订**。文件存在但读/解析失败同样抛错，不静默当空。

## 压缩时自动保存与清理（shared/retrieval.js）

- `compress_context` 写入修订时，顺带把**本次被压缩的第 1..through_floor 层正文**（只 text）写到 `retrieval/compressed-<chat8>-rev<N>-1-<M>-<ts>.txt`，路径记进修订的 `savedTextPath`，响应返回 `saved_text_path`，`compression_status` 的每个 revision 也带 `saved_text_path`。
- `undo_compression` 弹出修订时顺手删掉它对应的文件（返回 `removed_files`）。
- **懒清理**：每次 `compress_context` 写入时顺带调用 `retrieval.cleanupOld()`，删掉 `retrieval/` 下文件名时间戳超过 **14 天** 的 `compressed-*` / `floors-*` 文件。没有定时器、不占后台。按文件名里的 ISO 时间戳判断（`lastModified` 是格式化字符串不可靠）。
- 删了不影响原文：数据库不动，`extract_floors(..., save=true)` 随时能再生成。
- 文件名：压缩 `compressed-<chat8>-rev<N>-1-<M>-<ts>.txt`；召回 `floors-<chat8>-<lo>-<hi>[-kw]-<ts>.txt`；时间戳格式 `2026-12-25T16-55-45-645Z`。

## 构建

```bash
python3 build.py
```

用 `zipfile` 把以下文件打成 `dist/context-compressor-v0.4.0.toolpkg`（manifest.json 在 zip 根目录）：

- `manifest.json`
- `main.js`
- `packages/context_compressor.js`
- `shared/state.js`
- `shared/guide.js`
- `shared/retrieval.js`
- `resources/logo.svg`
- `README.md`

语法检查：

```bash
node --check main.js
node --check packages/context_compressor.js
node --check shared/state.js
node --check shared/guide.js
node --check shared/retrieval.js
```

## 已验证（Operit2 真机）

- v0.4.0：第二轮审核修复：① 脱敏补齐短 Basic 授权值与短赋值（≥1 字符），不误伤 "Basic information"；锚点改存指纹 `anchorFp`（context.json 与修订都不再存原文）；overview/floorNotes 先脱敏再保存、返回、注入历史。② 锚点匹配要求唯一（`anchor-ambiguous` 拒绝）；楼层签名升级为「用户正文指纹 + 条数 + 下一层用户正文指纹」，指纹缺失/数量不足不再当作通过（`floor-sig-missing`）；有偏移时也逐层校验。③ 分页防重复改为按内容特征比对，整页重复标 `complete=false`；不再用单条时间戳判断。④ 同步 MARKET.md 文案（预留选项、过滤范围、自动保存、清理时机）。
- v0.3.1：测试发现的三处补修：① `stale_reason` / debug.log 不再带锚点原文（只写 `ctx_fp=` / `rev_fp=` 指纹）；② `overview_preview` 改为先脱敏再截断；③ 有锚点记录但数据库里找不到（或根本没有锚点）时，`measureContext` 返回 `anchorKnown=false`，`compress_context`（两步都算）/ `extract_floors`（scope=context）直接拒绝并提示，`compression_status` 返回 `anchor_known` / `anchor_why`、`context_source="unknown"`。
- v0.3.0：安全与健壮性修复（市场审核反馈）：工具返回值不再回传 `anchor_text`（改返回指纹）；脱敏补 PEM 私钥块 / Basic 授权值 / ghp_ / github_pat_ / AKIA，且先脱敏再截断；`compress_context` 先校验楼层上限再遍历笔记，读取不完整或锚点为空时拒绝写入，并记录每层指纹 `floorSig` 供钩子逐层核对顺序；分页返回缺 messages 数组时标 `complete=false`；`extract_floors` 在读取不完整或没有上下文锚点时拒绝按上下文口径召回；正文去重改为只比较正文片段；`save=true` 去掉目录外回退、失败直接报错；清理失败会写进返回值；undo 的删文件失败会列出来；工具说明注明当前宿主只提供正文。
- v0.2.7：官方摘要接管上下文后，钩子把对不上的旧修订标为失效（`stale=true` + `staleReason`/`staleAt`），不再反复尝试；`compression_status` 增加 `active_stale` / `active_stale_reason` 与每条修订的 `stale*` 字段。
- v0.2.6：修分页——宿主过滤 summary 后一页可能不满 100 条，不能据此当作读完；改为一直翻到空页（原来会被提前截断，只看到前 100 条原始消息）。
- v0.2.5：修复宿主 getMessagesRange 过滤 sender=summary 导致工具侧看不到官方摘要、上下文起点算错的问题（改用钩子记录的 context.json 锚点在数据库楼层里反查第 1 层）；钩子放弃替换时写 debug.log（skip reason=...）。
- v0.2.4：新增插件 logo（resources/logo.svg，manifest.logo=package_logo）。
- v0.2.3：压缩写入只写一次状态（先存楼层正文再一次性写入修订）；`.gitignore` 加 `HANDOFF.md`；`save=true` 描述与实现对齐。
- v0.2.2（本地 node 单测）：压缩自动保存 `compressed-…txt`（只含被压缩楼层正文，不含当前轮）；15 天前的旧文件被懒清理删掉、当天的不删；status 带 `saved_text_path`；undo 删对应文件。
- v0.2.1（本地 node 单测）：默认 text 不含工具结果；include=all + tool_preview=30 截断并标注；tool_preview=0 只留工具名；keyword 命中/未命中；save=true 写 retrieval/ 文件；max_chars 截断；非法 include 报错。
- v0.2.1 真机：`extract_floors` 默认 text 返回 2439 字（第 1 层）；`keyword` 命中 8 行带行号、未命中给提示；`save=true` 写 `retrieval/floors-<chat>-<lo>-<hi>-<ts>.txt` 并返回路径。
- **实测发现**：宿主 `getMessagesRange/getMessages` 返回的消息已被清掉工具调用、工具结果和状态 XML（官方文档如此写），所以 `include=tools|all` 目前取不到工具内容——`tool_preview` 是预留，不是当前主要限制手段；真正起作用的是 `include=text` 默认、`keyword`、`max_chars`、`save`。
- v0.2.0（本地 node 单测）：第一步只返回 guide 不写入；缺 body 报错；写 rev 渲染出「楼层索引 + 楼层正文」；status / undo 正常。
- 工具：`compress_context`（含缺层校验）、`undo_compression`、`extract_floors`、`compression_status` 全部通过。
- 钩子：日志确认收到 `before_finalize_prompt` 与 `before_send_to_model` 两个 stage，只有后者被处理。
- 端到端（测试会话）：写入 rev 1 → 下一轮 `turns 3 -> 2`；再发一轮 `turns 5 -> 4`（摘要不叠加）；撤销后再发一轮无替换，原文恢复。
- 真机自测：压缩第 1–23 层生效（`turns 40 -> 3`）、`extract_floors` 召回第 1 层原文、`undo_compression` 撤销后原文恢复（日志不再出现 `applied`）。
- 钩子只在用户发消息那一轮触发，工具结果续轮不触发。
- 钩子替换只影响当次发送，数据库原文不变。
- 状态文件写入插件配置目录。

## 已知限制

- 楼层号基于 `preparedHistory` 里的 `kind === "USER"` 计数；若宿主裁剪或重排了历史，楼层号可能与数据库里的不一致——对应关系无法确认时钩子保留原历史不替换。
- 摘要轮只设了 `kind`、`content`、`metadata`，没有 `parts`。
- 仅支持 `before_send_to_model` 这一个阶段。
- 插件无法触发官方压缩，也无法写入官方 `sender=summary` 消息：压缩只在发送前生效，聊天界面不显示摘要卡片。
