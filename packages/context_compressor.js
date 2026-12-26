/* METADATA
{
    "name": "context_compressor",
    "api_version": "2.0.1",
    "display_name": {
        "zh": "自主压缩工具",
        "en": "Autonomous Compressor"
    },
    "description": {
        "zh": "把较早的对话楼层压缩成一份结构化摘要，释放上下文。写摘要、撤销压缩、按楼层提取原文、查看压缩状态。",
        "en": "Compress earlier conversation floors into a structured summary to free context. Write summaries, undo compression, extract original floors, and inspect status."
    },
    "enabledByDefault": true,
    "tools": [
        {
            "name": "compress_context",
            "description": {
                "zh": "把第 1 层到 through_floor 层的对话压缩成一份带楼层索引和逐层正文的摘要，下一轮发送前替换掉原文。分两步调用：① 只传 through_floor → 不写入，返回【压缩规范】（官方对话摘要格式 + 逐层正文要求）和这 N 层的楼层清单；② 按规范写好，再带上 overview 和 floor_notes 调一次 → 写入修订，并把这次被压缩的楼层正文自动保存到 retrieval/ 下的 txt（返回 saved_text_path，可用 grep/read 查），同时顺带清理超过 14 天的旧文件。用户没提额外要求时按官方规范压缩。只作用于当前会话。楼层号按宿主上下文口径：最近一条官方摘要（sender=summary）之后的 USER 轮从 1 开始计数。写入前会严格校验：读取不完整、锚点未确认（anchor_known=false）或 through_floor 不小于楼层数时都拒绝写入；并为每一层记录指纹供钩子逐层核对。",
                "en": "Compress floors 1..through_floor into a summary with a floor index and per-floor body text; a hook swaps the originals out before the next send. Two-step call: (1) pass only through_floor -> nothing is written; returns the compression guide (official conversation-summary format + per-floor body rules) and the list of those floors; (2) follow the guide and call again with overview and floor_notes -> writes the revision, auto-saves the compressed floors' text to a txt under retrieval/ (returns saved_text_path for grep/read), and lazily deletes files older than 14 days. Without extra user instructions, compress by the official spec. Only affects the current chat. Floors are numbered from 1 starting after the latest official summary (sender=summary). Strict checks before writing: refuses when the read is incomplete, when the context anchor is unconfirmed (anchor_known=false), or when through_floor is not less than the floor count; records a fingerprint per floor for the hook to verify."
            },
            "parameters": [
                {
                    "name": "through_floor",
                    "description": {"zh": "压缩到第几层（含），按上下文口径编号，必须小于当前上下文的楼层数", "en": "Compress through this floor (inclusive), numbered in context scope; must be less than the current context floor count"},
                    "type": "integer",
                    "required": true
                },
                {
                    "name": "overview",
                    "description": {"zh": "整体摘要正文（第二步填；按第一步返回的官方格式写）", "en": "Overall summary text (second step; follow the official format returned by the first step)"},
                    "type": "string",
                    "required": false
                },
                {
                    "name": "floor_notes",
                    "description": {
                        "zh": "楼层笔记数组，每个元素 {floor, about, key, body}，必须覆盖 1..through_floor 的每一层；body 是该层的压缩正文（第二步填）",
                        "en": "Array of {floor, about, key, body} notes covering every floor from 1 to through_floor; body is the compressed text of that floor (second step)"
                    },
                    "type": "array",
                    "required": false
                },
                {
                    "name": "extra_requirements",
                    "description": {"zh": "可选的额外压缩要求（例如「保留所有路径和 commit」）。会叠加在官方规范之后；不传就完全按官方规范", "en": "Optional extra compression requirements; appended after the official spec. Omit to follow the official spec alone"},
                    "type": "string",
                    "required": false
                }
            ]
        },
        {
            "name": "undo_compression",
            "description": {
                "zh": "撤销最近的压缩修订（默认 1 步），弹出末尾的修订，并删掉对应修订保存的楼层正文文件（原文仍在数据库，可用 extract_floors 重新生成）。只作用于当前会话。",
                "en": "Undo the most recent compression revisions (default 1 step) by popping them from the end, and delete the floor-text files saved for those revisions (the originals stay in the database and can be regenerated with extract_floors). Only affects the current chat."
            },
            "parameters": [
                {
                    "name": "steps",
                    "description": {"zh": "撤销步数，默认 1", "en": "Number of steps to undo, default 1"},
                    "type": "integer",
                    "required": false
                }
            ]
        },
        {
            "name": "extract_floors",
            "description": {
                "zh": "从数据库按楼层号召回原文。默认只返回正文（用户消息 + 助手文本）——当前宿主接口只返回正文，工具调用与结果已由宿主清掉，include=tools/all 是预留给以后宿主开放时用的，现在取不到工具内容。可用 keyword 只返回命中的行；save=true 把全文写到 retrieval/ 文件并返回路径，再用 grep/read 去查。结果进入模型上下文；凭据过滤范围：PEM 私钥块、sk-…、ghp_/github_pat_/AKIA 令牌、Bearer、Basic 授权值、api_key/token/secret/password 等赋值，先脱敏再截断。只作用于当前会话。默认按上下文口径编号（官方摘要之后从 1 起）；scope=all 时按数据库全部楼层编号。读取不完整或没有上下文锚点时，按上下文口径会拒绝并提示改用 scope=all。",
                "en": "Recall original text of floors by number from the database. By default returns text only (user message + assistant text) — the current host API returns text only; tool calls/results are stripped by the host, so include=tools/all is reserved for when the host exposes them. Use keyword to return only matching lines; use save=true to write the full text to a file and return its path for grep/read. The result enters the model context; redaction covers PEM private key blocks, sk-…, ghp_/github_pat_/AKIA tokens, Bearer and Basic credentials, and api_key/token/secret/password assignments, applied before truncation. Only affects the current chat. Numbered in context scope by default (from 1 after the latest official summary); scope=all numbers every floor in the database. When the read is incomplete or no context anchor is recorded, context scope refuses and suggests scope=all."
            },
            "parameters": [
                {
                    "name": "from_floor",
                    "description": {"zh": "起始楼层（含），从 1 开始", "en": "Start floor (inclusive), from 1"},
                    "type": "integer",
                    "required": true
                },
                {
                    "name": "to_floor",
                    "description": {"zh": "结束楼层（含）", "en": "End floor (inclusive)"},
                    "type": "integer",
                    "required": true
                },
                {
                    "name": "scope",
                    "description": {"zh": "楼层口径：context（默认，最近一条官方摘要之后，编号从 1 起）或 all（数据库全部楼层，含官方摘要之前已移出上下文的楼层）", "en": "Floor scope: context (default, after the latest official summary, numbered from 1) or all (every floor in the database, including floors before the official summary)"},
                    "type": "string",
                    "required": false
                },
                {
                    "name": "include",
                    "description": {"zh": "包含内容：text（默认，只用户/助手正文）、tools（只要工具调用与结果）、all（全部）", "en": "Content to include: text (default, user/assistant text only), tools (tool calls and results only), all (everything)"},
                    "type": "string",
                    "required": false
                },
                {
                    "name": "tool_preview",
                    "description": {"zh": "每条工具结果保留的字数（默认 300，0 = 只留工具名，-1 = 全量）。仅在 include=tools 或 all 时生效", "en": "Chars kept per tool result (default 300; 0 = tool name only; -1 = full). Only used with include=tools or all"},
                    "type": "integer",
                    "required": false
                },
                {
                    "name": "keyword",
                    "description": {"zh": "只返回包含该关键词的行（不区分大小写），并给出行号；未命中会明确说明", "en": "Return only lines containing this keyword (case-insensitive) with line numbers; says so when nothing matches"},
                    "type": "string",
                    "required": false
                },
                {
                    "name": "save",
                    "description": {"zh": "true 时把召回文本写入插件目录下的 retrieval/ 文件，返回 saved_path（可用 grep/read 查询）；内联部分仍按 max_chars 截断", "en": "When true, writes the recalled text to a file under retrieval/ in the plugin dir and returns saved_path (for grep/read); the inline part is still capped by max_chars"},
                    "type": "boolean",
                    "required": false
                },
                {
                    "name": "max_chars",
                    "description": {"zh": "内联正文的最大字数（默认 12000，超出会截断并提示改用 keyword 或 save）", "en": "Max chars to inline (default 12000; longer content is truncated with a hint to use keyword or save)"},
                    "type": "integer",
                    "required": false
                }
            ]
        },
        {
            "name": "compression_status",
            "description": {
                "zh": "查看当前会话的压缩状态：修订列表（含 stale 失效标记、anchor_fp 指纹、has_floor_sig）、生效修订、上下文楼层数、官方摘要之前的楼层数、anchor_known / anchor_why（锚点是否确认，确认不了时 context_source=unknown）。",
                "en": "Show compression status for the chat: revision list (with stale flags, anchor_fp fingerprint, has_floor_sig), effective revision, context floor count, floors before the official summary, and anchor_known / anchor_why (whether the context anchor is confirmed; context_source=unknown when it is not)."
            },
            "parameters": []
        }
    ]
}
*/

"use strict";

const state = require("../shared/state.js");
const guide = require("../shared/guide.js");
const retrieval = require("../shared/retrieval.js");

/* ---------- 通用 ---------- */

function fail(error) {
  return { success: false, error: error, message: error };
}

function errText(e) {
  return state.errText(e);
}

/** 异步收尾：宿主会 await 返回的 Promise，结果同时用 complete() 回传 */
function finish(promise) {
  return promise.then(function (res) {
    complete(res);
    return res;
  }).catch(function (e) {
    const r = fail(errText(e));
    complete(r);
    return r;
  });
}

/** 只使用宿主提供的当前会话，不接受调用方指定其他会话 */
function currentChatId() {
  try {
    const id = typeof getChatId === "function" ? getChatId() : "";
    if (id) return String(id);
  } catch (_) {}
  return "";
}

function toInt(value) {
  if (typeof value === "number") return Math.floor(value);
  const n = parseInt(String(value == null ? "" : value).trim(), 10);
  return Number.isFinite(n) ? n : NaN;
}

/** 遮蔽常见凭据形态，避免把密钥回传给模型（必须先脱敏再截断） */
function redactSecrets(text) {
  let s = String(text == null ? "" : text);
  // PEM 私钥块（含未闭合的 BEGIN 行）
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]");
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, "[REDACTED PRIVATE KEY]");
  s = s.replace(/\bsk-[A-Za-z0-9_-]{12,}/g, "sk-[REDACTED]");
  s = s.replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "gh_[REDACTED]");
  s = s.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "github_pat_[REDACTED]");
  s = s.replace(/\bAKIA[0-9A-Z]{16}\b/g, "AKIA[REDACTED]");
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._\-]{4,}/gi, "$1[REDACTED]");
  // Basic：带 Authorization 前缀的一律脱敏（含很短的授权值）；
  // 没有前缀时只脱敏「看起来像凭据」的串（含数字/大写/+/=），避免误伤 "Basic information" 这类英文
  s = s.replace(/((?:Authorization\s*[:=]\s*)?Basic\s+)([A-Za-z0-9+/=]{4,})/gi, function (m, p1, tok) {
    if (!/authorization/i.test(p1) && /^[a-z]+$/.test(tok)) return m;
    return p1 + "[REDACTED]";
  });
  s = s.replace(/((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)\s*["']?\s*[:=]\s*["']?(?:Bearer\s+|Basic\s+)?)([^\s"',;]{1,})/gi, "$1[REDACTED]");
  return s;
}

/* ---------- 取数 ---------- */

function senderIsUser(sender) {
  const s = String(sender == null ? "" : sender).toLowerCase();
  if (!s) return false;
  if (s === "user" || s === "human" || s === "me") return true;
  if (s.indexOf("user") >= 0 && s.indexOf("assistant") < 0) return true;
  return false;
}

/**
 * 拉取会话全部消息。
 * 返回 { messages, complete, note }：分页中途失败或达到上限时 complete=false，
 * 调用方必须把结果标记为不完整，不能当全量。
 */
async function fetchAllMessages(chatId) {
  const PAGE = 100;
  const MAX_PAGES = 50;
  const all = [];
  let complete = true;
  let note = "";

  for (let page = 0; page < MAX_PAGES; page++) {
    const start = page * PAGE;
    const end = start + PAGE - 1;
    let res;
    try {
      res = await Tools.Chat.getMessagesRange(chatId, { order: "asc", start: start, end: end });
    } catch (e) {
      if (page === 0) {
        const r2 = await Tools.Chat.getMessages(chatId, { order: "asc" });
        const msgs = Array.isArray(r2 && r2.messages) ? r2.messages : [];
        return {
          messages: msgs,
          complete: false,
          note: "分页读取失败，已回退到 getMessages（可能不是全量）: " + errText(e)
        };
      }
      complete = false;
      note = "第 " + (page + 1) + " 页读取失败，结果不完整: " + errText(e);
      break;
    }
    // 返回结构异常（没有 messages 数组）不能当作「读完了」，要标成不完整
    if (!res || !Array.isArray(res.messages)) {
      complete = false;
      note = "第 " + (page + 1) + " 页返回结构异常（缺少 messages 数组），结果可能不完整";
      break;
    }
    const msgs = res.messages;
    if (!msgs.length) break;
    // 宿主会过滤掉 sender=summary 的消息（buildChatMessagesResult），
    // 所以一页返回的条数可能小于请求的区间长度，不能拿「不满一页」当作读完了。
    // 只要这一页还有数据就继续往后翻，直到空页。
    // 防死循环：用内容特征判断「这一页与已读部分完全重复」，而不是只看单条时间戳
    //（不同消息时间戳相同/缺失时，单条时间戳比较会误判并丢消息）。
    if (page > 0) {
      const overlap = pageOverlapCount(all, msgs);
      if (overlap >= msgs.length) {
        // 整页都是已读过的内容：无法确认后面还有没有新消息，标成不完整
        complete = false;
        note = "第 " + (page + 1) + " 页与已读内容完全重复，无法确认是否读完";
        break;
      }
    }
    for (let i = 0; i < msgs.length; i++) all.push(msgs[i]);
    if (page === MAX_PAGES - 1) {
      complete = false;
      note = "已达到 " + MAX_PAGES + " 页上限（" + (MAX_PAGES * PAGE) + " 条），后面可能还有消息";
    }
  }
  return { messages: all, complete: complete, note: note };
}

/** 这一页有多少条与已读末尾重叠（按内容特征逐条比对，不看单条时间戳） */
function pageOverlapCount(all, msgs) {
  const max = Math.min(all.length, msgs.length);
  let n = 0;
  for (let i = 0; i < max; i++) {
    const a = all[all.length - max + i];
    const b = msgs[i];
    if (msgKey(a) !== msgKey(b)) break;
    n += 1;
  }
  return n;
}

function msgKey(m) {
  if (!m) return "?";
  const sender = String(m.sender == null ? "" : m.sender);
  const ts = m.timestamp == null ? "" : String(m.timestamp);
  const c = String(m.content == null ? "" : m.content);
  return sender + "|" + ts + "|" + c.length + "|" + state.fp(c);
}

/**
 * 按 USER 轮分楼层。startIndex 之前的消息不参与（官方摘要及其之前的楼层不在上下文里）。
 */
function groupFloors(messages, startIndex) {
  const floors = [];
  let current = null;
  const start = typeof startIndex === "number" && startIndex > 0 ? startIndex : 0;
  for (let i = start; i < messages.length; i++) {
    const m = messages[i] || {};
    if (senderIsUser(m.sender)) {
      current = { floor: floors.length + 1, messages: [m] };
      floors.push(current);
    } else if (current) {
      current.messages.push(m);
    }
  }
  return floors;
}

/**
 * 在数据库楼层里找到锚点楼层（1 起）：第 1 层用户消息的锚点指纹匹配的那一层。
 * 返回 { floor, count }：count = 命中数（>1 说明匹配不唯一，不能确定起点）。
 */
function findAnchorFloors(messages, anchorFp) {
  const a = String(anchorFp == null ? "" : anchorFp).trim();
  if (!a) return { floor: 0, count: 0 };
  const floors = groupFloors(messages, 0);
  const hits = [];
  for (let i = 0; i < floors.length; i++) {
    const first = floors[i].messages[0];
    const c = first && first.content != null ? String(first.content) : "";
    if (state.anchorFpOf(c) === a) hits.push(i + 1);
  }
  if (!hits.length) return { floor: 0, count: 0 };
  return { floor: hits[0], count: hits.length };
}

/** 官方摘要（sender=summary）：宿主上下文从这里开始 */
function lastSummaryIndex(messages) {
  let idx = -1;
  for (let i = 0; i < messages.length; i++) {
    if (String(messages[i] && messages[i].sender || "").toLowerCase() === "summary") idx = i;
  }
  return idx;
}

/**
 * 钩子记录的上下文锚点（context.json）：宿主 getMessagesRange 会把 sender=summary 的消息过滤掉，
 * 工具侧看不到官方摘要，只能靠钩子看到的历史第 1 层锚点反查上下文起点。
 */
async function contextAnchorFor(chatId) {
  try {
    const ctx = await state.readContextState();
    const c = ctx && ctx.chats && ctx.chats[chatId];
    if (!c) return "";
    if (c.anchorFp) return String(c.anchorFp);
    if (c.anchorText) return state.anchorFpOf(c.anchorText); // 旧版 context.json 兼容
    return "";
  } catch (_) {
    return "";
  }
}

/**
 * 量出上下文楼层：与宿主加载上下文的口径一致——最近一条官方摘要之后的消息，按 USER 轮从 1 数。
 * 没有官方摘要时就是全库楼层。
 * 宿主 getMessagesRange 会过滤 sender=summary，所以工具侧通常看不到官方摘要，
 * 这时用钩子记录的上下文锚点（ctxAnchor）在数据库楼层里反查第 1 层。
 * 返回 { total, before, anchorFloor, anchorText }
 *   total       上下文楼层数
 *   before      官方摘要之前的数据库楼层数（已不在上下文里）
 *   anchorFloor 上下文第 1 层在数据库里的楼层号（1 起）
 *   anchorText  上下文第 1 层首条用户消息的开头（用作修订锚点）
 */
function measureContext(messages, ctxAnchor) {
  const all = groupFloors(messages, 0);
  const dbFloors = all.length;
  const idx = lastSummaryIndex(messages);
  if (idx < 0) {
    const a = String(ctxAnchor == null ? "" : ctxAnchor).trim();
    if (a) {
      const hit = findAnchorFloors(messages, a);
      if (hit.count === 1) {
        const f = hit.floor;
        const first = all[f - 1] && all[f - 1].messages && all[f - 1].messages[0];
        const c = first && first.content != null ? String(first.content) : "";
        return { total: dbFloors - (f - 1), before: f - 1, anchorFloor: f, anchorFp: state.anchorFpOf(c), anchorKnown: true, anchorWhy: "" };
      }
      // 找不到 或 匹配不唯一：不能当作「没有官方摘要」回退到第 1 层
      const c0 = all[0] && all[0].messages && all[0].messages[0];
      const t0 = c0 && c0.content != null ? String(c0.content) : "";
      return { total: dbFloors, before: 0, anchorFloor: 1, anchorFp: state.anchorFpOf(t0), anchorKnown: false, anchorWhy: hit.count > 1 ? "anchor-ambiguous" : "anchor-not-found" };
    }
    const first = all[0] && all[0].messages && all[0].messages[0];
    const c = first && first.content != null ? String(first.content) : "";
    return { total: dbFloors, before: 0, anchorFloor: 1, anchorFp: state.anchorFpOf(c), anchorKnown: false, anchorWhy: "no-anchor" };
  }
  const after = messages.slice(idx + 1);
  const floors = groupFloors(after, 0);
  const before = dbFloors - floors.length;
  const first = floors[0] && floors[0].messages && floors[0].messages[0];
  const c = first && first.content != null ? String(first.content) : "";
  return { total: floors.length, before: before, anchorFloor: before + 1, anchorFp: state.anchorFpOf(c), anchorKnown: true, anchorWhy: "" };
}

/** 上下文起点不确定时给调用方的统一说明 */
function anchorUnknownText(m) {
  if (m && m.anchorWhy === "anchor-ambiguous") {
    return "钩子记录的上下文锚点在数据库里匹配到多个楼层（首条用户消息重复），无法确认上下文起点";
  }
  if (m && m.anchorWhy === "anchor-not-found") {
    return "钩子记录的上下文锚点在数据库里找不到（历史被裁剪/重排，或官方摘要已接管），无法确认上下文起点";
  }
  return "没有上下文锚点记录（钩子还没记录过这个会话的首条用户消息），无法确认上下文起点";
}

/* ---------- 1. compress_context ---------- */

async function doCompress(p) {
  const chatId = currentChatId();
  if (!chatId) return fail("无法确定当前会话 id");

  const through = toInt(p.through_floor);
  if (!Number.isFinite(through) || through < 1) {
    return fail("through_floor 必须是 >= 1 的整数");
  }

  const overview = p.overview == null ? "" : String(p.overview).trim();
  const hasNotes = p.floor_notes != null && !(typeof p.floor_notes === "string" && !p.floor_notes.trim());
  const hasOverview = overview.length > 0;

  // 第一步：只有 through_floor → 返回压缩规范 + 楼层清单，不写入
  if (!hasOverview && !hasNotes) {
    let floorsList = [];
    let totalFloors = null;
    let contextSource = "none";
    let fetchedNote = "";
    let readComplete = true;
    try {
      const fetched = await fetchAllMessages(chatId);
      fetchedNote = fetched.note || "";
      readComplete = fetched.complete;
      const m = measureContext(fetched.messages, await contextAnchorFor(chatId));
      totalFloors = m.total;
      contextSource = m.anchorKnown ? (m.before > 0 ? "context" : "db") : "unknown";
      if (fetched.complete && m.anchorKnown && through >= m.total) {
        return fail("through_floor 必须小于当前上下文的楼层数（共 " + m.total + " 层，最后一层是当前轮，不能压缩）");
      }
      if (!m.anchorKnown) {
        return fail(anchorUnknownText(m) + "；第一步未返回楼层清单，不能写入。可用 scope=all 的 extract_floors 查看数据库全部楼层。");
      }
      const all = groupFloors(fetched.messages, 0);
      const skipped = Math.max(0, m.anchorFloor - 1);
      const ctxFloors = all.slice(skipped);
      const hi = Math.min(through, ctxFloors.length);
      for (let f = 1; f <= hi; f++) {
        const fl = ctxFloors[f - 1];
        const first = fl.messages[0] || {};
        // 先对完整内容脱敏，再截断预览
        const preview = redactSecrets(String(first.content == null ? "" : first.content).replace(/\s+/g, " ").trim()).slice(0, 120);
        floorsList.push({
          floor: f,
          user_preview: preview,
          message_count: fl.messages.length
        });
      }
    } catch (e) {
      fetchedNote = errText(e);
      readComplete = false;
    }
    return {
      success: true,
      step: "guide",
      written: false,
      through_floor: through,
      total_floors: totalFloors,
      read_complete: readComplete,
      context_source: contextSource,
      floors: floorsList,
      note: fetchedNote,
      guide: guide.buildGuide(p.extra_requirements),
      message: (readComplete ? "" : "（注意：消息未完整读取，楼层数可能不准；第二步会重新校验，不完整时拒绝写入）") +
        "第一步：未写入。按 guide 写好 overview 和 floor_notes（每层含 floor/about/key/body），再带上这两个参数调一次 compress_context 才会写入。"
    };
  }

  // 第二步：写修订
  if (!hasOverview) return fail("overview 不能为空（第一步只传 through_floor，第二步再带 overview + floor_notes）");

  const notes = state.normalizeFloorNotes(p.floor_notes);
  if (!notes) return fail("floor_notes 必须是数组，元素形如 {floor, about, key, body}");

  // 先核对楼层上限，再遍历笔记（避免超大的 through_floor 空转占用运行时）
  const fetched = await fetchAllMessages(chatId);
  if (!fetched.complete) {
    return fail("读取会话消息不完整，已停止写入：" + (fetched.note || "分页未读完"));
  }
  const measured = measureContext(fetched.messages, await contextAnchorFor(chatId));
  const totalFloors = measured.total;
  const anchorFp = measured.anchorFp;
  const contextSource = measured.anchorKnown ? (measured.before > 0 ? "context" : "db") : "unknown";
  if (!measured.anchorKnown) {
    return fail(anchorUnknownText(measured) + "；已停止写入。可用 scope=all 的 extract_floors 查看数据库全部楼层。");
  }
  if (!anchorFp) {
    return fail("无法确认上下文起点（第 1 层用户消息为空），已停止写入");
  }
  if (through >= totalFloors) {
    return fail("through_floor 必须小于当前上下文的楼层数（共 " + totalFloors + " 层，最后一层是当前轮，不能压缩）");
  }

  const byFloor = {};
  for (let i = 0; i < notes.length; i++) byFloor[notes[i].floor] = notes[i];
  const missing = [];
  for (let f = 1; f <= through; f++) if (!byFloor[f]) missing.push(f);
  if (missing.length) return fail("floor_notes 缺少楼层: " + missing.join(", "));
  const ordered = [];
  for (let f = 1; f <= through; f++) ordered.push(byFloor[f]);

  const emptyBody = [];
  for (let f = 1; f <= through; f++) {
    const b = ordered[f - 1] && ordered[f - 1].body != null ? String(ordered[f - 1].body).trim() : "";
    if (!b) emptyBody.push(f);
  }
  if (emptyBody.length) {
    return fail("floor_notes 缺少压缩正文 body 的楼层: " + emptyBody.join(", ") + "（每层都要有 body，不能只给 about/key）");
  }

  // 摘要与笔记先脱敏，再保存 / 返回 / 注入历史
  const cleanOverview = redactSecrets(overview);
  const cleanNotes = [];
  for (let i = 0; i < ordered.length; i++) {
    cleanNotes.push({
      floor: ordered[i].floor,
      about: redactSecrets(ordered[i].about),
      key: redactSecrets(ordered[i].key),
      body: redactSecrets(ordered[i].body)
    });
  }

  // 第 1..through 层正文（压缩时自动落盘）+ 每层签名（钩子据此逐层核对是否还是原来那层）
  let floorsText = "";
  const floorSig = [];
  {
    const all = groupFloors(fetched.messages, 0);
    const skipped = Math.max(0, measured.anchorFloor - 1);
    const ctxFloors = all.slice(skipped);
    floorSig.push.apply(floorSig, state.floorSigsOfMessages(ctxFloors).slice(0, through));
    const blocks = [];
    for (let f = 1; f <= through; f++) {
      const fl = ctxFloors[f - 1];
      if (!fl) return fail("第 " + f + " 层不存在，已停止写入");
      const lines = ["===== 第 " + f + " 层 ====="];
      for (let i = 0; i < fl.messages.length; i++) {
        lines.push(renderMessage(fl.messages[i], { include: "text" }));
      }
      blocks.push(lines.join("\n"));
    }
    floorsText = blocks.join("\n\n");
  }

  const result = await state.withStateLock(async function () {
    const st = await state.readState();
    if (!st.chats[chatId]) st.chats[chatId] = { revisions: [] };
    const revs = st.chats[chatId].revisions;
    let maxRev = 0;
    for (let i = 0; i < revs.length; i++) {
      if (revs[i] && revs[i].rev > maxRev) maxRev = revs[i].rev;
    }

    const rev = {
      rev: maxRev + 1,
      createdAt: Date.now(),
      throughFloor: through,
      overview: cleanOverview,
      floorNotes: cleanNotes,
      anchorFp: anchorFp,
      floorSig: floorSig,
      rendered: "",
      savedTextPath: ""
    };
    rev.rendered = state.renderSummary(rev);

    // 先把本次压缩的楼层正文写盘，再把路径连同修订一次性写进状态（只写一次状态，避免中途崩溃时路径丢失）
    let savedTextPath = "";
    let savedError = "";
    let cleaned = 0;
    let cleanupError = "";
    try {
      const dir = state.getStateDir();
      if (dir && floorsText) {
        savedTextPath = await retrieval.saveCompressedText(dir, chatId, rev, floorsText);
        rev.savedTextPath = savedTextPath;
      }
    } catch (e) {
      savedError = errText(e);
    }
    try {
      const dir = state.getStateDir();
      if (dir) {
        const r = await retrieval.cleanupOld(dir);
        cleaned = r.removed;
        if (r.failed.length) cleanupError = "有 " + r.failed.length + " 个旧文件删除失败: " + r.failed.join(", ");
        else if (r.error) cleanupError = r.error;
      }
    } catch (e) {
      cleanupError = errText(e);
    }

    revs.push(rev);
    await state.writeState(st);

    return {
      success: true,
      rev: rev.rev,
      through_floor: through,
      total_floors: totalFloors,
      context_source: contextSource,
      anchor_fp: anchorFp,
      saved_text_path: savedTextPath,
      saved_error: savedError,
      cleaned_files: cleaned,
      cleanup_error: cleanupError,
      message: "已写入压缩 rev " + rev.rev + "：第 1–" + through + " 层将在下一轮发送前替换为摘要。" +
        (savedTextPath ? "本次楼层正文已保存到 " + savedTextPath : (savedError ? "楼层正文保存失败（" + savedError + "）" : "")),
      rendered: rev.rendered
    };
  });
  return result;
}

function compress_context(params) {
  return finish(doCompress(params || {}));
}

/* ---------- 2. undo_compression ---------- */

async function doUndo(p) {
  const chatId = currentChatId();
  if (!chatId) return fail("无法确定当前会话 id");

  let steps = p.steps == null ? 1 : toInt(p.steps);
  if (!Number.isFinite(steps) || steps < 1) steps = 1;

  const result = await state.withStateLock(async function () {
    const st = await state.readState();
    const chat = st.chats[chatId];
    if (!chat || !Array.isArray(chat.revisions) || !chat.revisions.length) {
      return { success: true, removed: 0, remaining: 0, message: "当前会话没有压缩记录，无需撤销。" };
    }

    const before = chat.revisions.length;
    const removed = Math.min(steps, before);
    const popped = chat.revisions.splice(before - removed, removed);
    await state.writeState(st);

    // 撤销时顺手删掉对应修订保存的楼层正文文件（删了也能用 extract_floors 重新生成）
    let removedFiles = 0;
    const removeFailures = [];
    for (let i = 0; i < popped.length; i++) {
      const r = popped[i];
      if (r && r.savedTextPath) {
        if (await retrieval.removeFile(r.savedTextPath)) removedFiles += 1;
        else removeFailures.push(r.savedTextPath);
      }
    }

    const remaining = chat.revisions.length;
    const active = remaining ? chat.revisions[remaining - 1] : null;
    return {
      success: true,
      removed: removed,
      removed_files: removedFiles,
      remove_failed: removeFailures,
      remaining: remaining,
      active_rev: active ? active.rev : null,
      active_through_floor: active ? active.throughFloor : 0,
      message: (removed < steps
        ? "只有 " + before + " 条记录，已全部撤销（" + removed + " 条）。"
        : "已撤销 " + removed + " 条。") +
        (removeFailures.length ? "（有 " + removeFailures.length + " 个楼层正文文件删除失败，可稍后手动清理）" : "")
    };
  });
  return result;
}

function undo_compression(params) {
  return finish(doUndo(params || {}));
}

/* ---------- 3. extract_floors ---------- */

function renderMessage(m, opt) {
  const include = (opt && opt.include) || "text";
  const toolPreview = opt && typeof opt.toolPreview === "number" ? opt.toolPreview : 300;
  const parts = [];
  const sender = String(m.sender == null ? "" : m.sender);
  const role = senderIsUser(sender) ? "用户" : (sender || "其他");
  parts.push("[" + role + "]");

  const partList = Array.isArray(m.parts) ? m.parts : null;
  let joined = "";
  if (partList && partList.length) {
    for (let i = 0; i < partList.length; i++) {
      const pt = partList[i] || {};
      const kind = String(pt.kind || "");
      const content = pt.content == null ? "" : String(pt.content);
      if (!content && !pt.toolName) continue;
      if (kind === "tool_call") {
        if (include === "tools" || include === "all") {
          parts.push("工具调用 " + (pt.toolName || "") + (content ? ": " + content : ""));
        }
      } else if (kind === "tool_result") {
        if (include === "tools" || include === "all") {
          let body = content;
          if (toolPreview === 0) body = "";
          else if (toolPreview > 0 && body.length > toolPreview) {
            body = body.slice(0, toolPreview) + "…（截断，共 " + content.length + " 字）";
          }
          parts.push("工具结果 " + (pt.toolName || "") + (body ? ": " + body : "（已省略）"));
        }
      } else if (kind === "thinking") {
        continue;
      } else {
        if (include === "text" || include === "all") parts.push(content);
      }
    }
    joined = parts.join("\n");
  }
  // 正文若没被 parts 覆盖，一律补上（按正文片段判断，不把角色标签纳入比较，避免短正文与标签重合时被漏掉）
  const base = m.content == null ? "" : String(m.content);
  if ((include === "text" || include === "all") && base.trim()) {
    let already = false;
    if (partList && partList.length) {
      for (let i = 0; i < partList.length; i++) {
        const pt = partList[i] || {};
        if (String(pt.kind || "") === "tool_call" || String(pt.kind || "") === "tool_result" || String(pt.kind || "") === "thinking") continue;
        const c = pt.content == null ? "" : String(pt.content);
        if (c.trim() === base.trim()) { already = true; break; }
      }
    }
    if (!already) parts.push(base);
  }
  return redactSecrets(parts.join("\n"));
}

async function doExtract(p) {
  const chatId = currentChatId();
  if (!chatId) return fail("无法确定当前会话 id");

  const from = toInt(p.from_floor);
  const to = toInt(p.to_floor);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1 || to < from) {
    return fail("需要 1 <= from_floor <= to_floor");
  }
  let scope = p.scope == null ? "" : String(p.scope).trim().toLowerCase();
  if (!scope) scope = "context";
  if (scope !== "context" && scope !== "all") return fail("scope 只能是 context 或 all");

  let include = p.include == null ? "" : String(p.include).trim().toLowerCase();
  if (!include) include = "text";
  if (include !== "text" && include !== "tools" && include !== "all") return fail("include 只能是 text / tools / all");

  let toolPreview = 300;
  if (p.tool_preview != null && String(p.tool_preview).trim() !== "") {
    const tp = toInt(p.tool_preview);
    if (!Number.isFinite(tp)) return fail("tool_preview 必须是整数（默认 300，0=只要工具名，-1=全量）");
    toolPreview = tp;
  }

  const keyword = p.keyword == null ? "" : String(p.keyword).trim();
  const save = p.save === true || String(p.save).toLowerCase() === "true";

  let maxChars = 12000;
  if (p.max_chars != null && String(p.max_chars).trim() !== "") {
    const mc = toInt(p.max_chars);
    if (!Number.isFinite(mc) || mc < 100) return fail("max_chars 必须是 >= 100 的整数");
    maxChars = mc;
  }

  let fetched;
  try {
    fetched = await fetchAllMessages(chatId);
  } catch (e) {
    return fail("读取会话消息失败: " + errText(e));
  }
  const messages = fetched.messages;
  const ctxAnchor = await contextAnchorFor(chatId);
  if (scope === "context" && !fetched.complete) {
    return fail("读取会话消息不完整（" + (fetched.note || "分页未读完") + "），无法确认当前上下文起点，已停止按上下文口径召回；可用 scope=\"all\" 按数据库全部楼层提取。");
  }
  if (scope === "context" && !ctxAnchor) {
    return fail("没有上下文锚点记录，无法确认当前上下文起点（宿主接口不返回官方摘要，判断不了是否有摘要接管）；请用 scope=\"all\" 按数据库全部楼层提取。");
  }
  const measured = measureContext(messages, ctxAnchor);
  if (scope === "context" && !measured.anchorKnown) {
    return fail(anchorUnknownText(measured) + "，已停止按上下文口径召回；可用 scope=\"all\" 按数据库全部楼层提取。");
  }
  const allFloors = groupFloors(messages, 0);
  let floors;
  let skipped = 0;
  if (scope === "all") {
    floors = allFloors;
  } else {
    // 上下文口径：从锚点楼层开始（与钩子看到的第 1 层对齐）
    skipped = Math.max(0, measured.anchorFloor - 1);
    floors = allFloors.slice(skipped);
  }
  const total = floors.length;
  if (total === 0) {
    return { success: true, scope: scope, total_floors: 0, before_floors: measured.before, complete: fetched.complete, message: "该会话没有可用的用户消息楼层。", content: "" };
  }

  const hi = Math.min(to, total);
  const lo = Math.max(1, from);
  const blocks = [];
  const opt = { include: include, toolPreview: toolPreview };
  for (let f = lo; f <= hi; f++) {
    const fl = floors[f - 1];
    const lines = ["===== 第 " + f + " 层 ====="];
    for (let i = 0; i < fl.messages.length; i++) {
      lines.push(renderMessage(fl.messages[i], opt));
    }
    blocks.push(lines.join("\n"));
  }

  let content = blocks.join("\n\n");
  if (to > total) content += "\n\n（请求到第 " + to + " 层，实际只有 " + total + " 层）";
  if (scope === "context" && skipped > 0) {
    content += "\n\n（上下文第 1 层对应数据库第 " + (skipped + 1) + " 层；之前还有 " + skipped + " 层已不在上下文里，用 scope=\"all\" 可按数据库全部楼层提取）";
  }
  if (!fetched.complete) content += "\n\n（注意：消息未完整读取——" + fetched.note + "）";

  const fullChars = content.length;
  const fullLines = content.split("\n");

  // keyword 过滤：只保留命中的行（带行号），命中的层标题也保留
  let hitLines = null;
  if (keyword) {
    const kw = keyword.toLowerCase();
    const picked = [];
    let lastFloorHeader = "";
    for (let i = 0; i < fullLines.length; i++) {
      const line = fullLines[i];
      if (line.indexOf("===== 第 ") === 0) {
        lastFloorHeader = line;
        continue;
      }
      if (line.toLowerCase().indexOf(kw) >= 0) {
        if (lastFloorHeader) {
          picked.push(lastFloorHeader);
          lastFloorHeader = "";
        }
        picked.push("L" + (i + 1) + ": " + line);
      }
    }
    hitLines = picked;
  }

  // save=true：把全文（或命中行）写到插件目录 retrieval/ 下（写入失败就报错，不再回退写到配置根目录）
  let savedPath = "";
  if (save) {
    try {
      const dir = state.getStateDir();
      if (!dir) throw new Error("无法确定插件配置目录");
      const payload = keyword ? hitLines.join("\n") : content;
      savedPath = await retrieval.saveRetrievedText(dir, chatId, lo, hi, keyword, payload);
    } catch (e) {
      return fail("写入召回文件失败: " + errText(e));
    }
  }

  let inlineText;
  let truncated = false;
  if (keyword) {
    if (!hitLines.length) {
      inlineText = "（未命中关键词「" + keyword + "」，共 " + fullLines.length + " 行 / " + fullChars + " 字。可换关键词，或 save=true 导出全文后用 grep 查）";
    } else {
      inlineText = hitLines.join("\n");
      if (inlineText.length > maxChars) {
        inlineText = inlineText.slice(0, maxChars);
        truncated = true;
      }
    }
  } else {
    inlineText = content;
    if (inlineText.length > maxChars) {
      inlineText = inlineText.slice(0, maxChars) + "\n\n…（已截断，全文 " + fullChars + " 字。用 keyword 定位，或 save=true 导出全文后用 grep/read 查）";
      truncated = true;
    }
  }

  return {
    success: true,
    chat_id: chatId,
    scope: scope,
    include: include,
    tool_preview: toolPreview,
    keyword: keyword || null,
    total_floors: total,
    before_floors: scope === "context" ? skipped : 0,
    db_total_floors: allFloors.length,
    anchor_floor_in_db: skipped + 1,
    from_floor: lo,
    to_floor: hi,
    message_count: messages.length,
    complete: fetched.complete,
    note: fetched.note,
    total_chars: fullChars,
    total_lines: fullLines.length,
    keyword_hits: keyword ? hitLines.length : null,
    truncated: truncated,
    saved_path: savedPath,
    content: inlineText
  };
}

function extract_floors(params) {
  return finish(doExtract(params || {}));
}

/* ---------- 4. compression_status ---------- */

async function doStatus(p) {
  const chatId = currentChatId();
  if (!chatId) return fail("无法确定当前会话 id");

  const st = await state.readState();
  const chat = st.chats[chatId];
  const revs = chat && Array.isArray(chat.revisions) ? chat.revisions : [];
  const active = revs.length ? revs[revs.length - 1] : null;

  let totalFloors = null;
  let beforeFloors = null;
  let dbTotalFloors = null;
  let anchorFloor = null;
  let anchorFp = "";
  let anchorKnown = null;
  let anchorWhy = "";
  let contextSource = "none";
  let readError = null;
  let complete = null;
  try {
    const fetched = await fetchAllMessages(chatId);
    complete = fetched.complete;
    if (!fetched.complete) readError = fetched.note;
    const ctxAnchor = await contextAnchorFor(chatId);
    const m = measureContext(fetched.messages, ctxAnchor);
    totalFloors = m.total;
    beforeFloors = m.before;
    dbTotalFloors = groupFloors(fetched.messages, 0).length;
    anchorFloor = m.anchorFloor;
    anchorFp = m.anchorFp;
    contextSource = m.anchorKnown ? (m.before > 0 ? "context" : "db") : "unknown";
    anchorKnown = m.anchorKnown;
    anchorWhy = m.anchorWhy;
  } catch (e) {
    readError = errText(e);
  }

  const list = [];
  for (let i = 0; i < revs.length; i++) {
    const r = revs[i];
    list.push({
      rev: r.rev,
      through_floor: r.throughFloor,
      created_at: r.createdAt,
      overview_preview: redactSecrets(String(r.overview || "")).slice(0, 80),
      anchor_fp: state.revAnchorFp(r),
      has_floor_sig: Array.isArray(r.floorSig) && r.floorSig.length >= r.throughFloor,
      saved_text_path: r.savedTextPath || "",
      stale: r.stale === true,
      stale_reason: r.staleReason || "",
      stale_at: r.staleAt || null
    });
  }

  return {
    success: true,
    chat_id: chatId,
    active_rev: active ? active.rev : null,
    active_through_floor: active ? active.throughFloor : 0,
    active_stale: active ? active.stale === true : false,
    active_stale_reason: active && active.stale ? (active.staleReason || "") : "",
    total_floors: totalFloors,
    before_floors: beforeFloors,
    db_total_floors: dbTotalFloors,
    anchor_floor_in_db: anchorFloor,
    anchor_fp: anchorFp,
    anchor_known: anchorKnown,
    anchor_why: anchorWhy,
    context_source: contextSource,
    complete: complete,
    read_error: readError,
    revisions: list,
    state_dir: state.getStateDir()
  };
}

function compression_status(params) {
  return finish(doStatus(params || {}));
}

exports.compress_context = compress_context;
exports.undo_compression = undo_compression;
exports.extract_floors = extract_floors;
exports.compression_status = compression_status;
