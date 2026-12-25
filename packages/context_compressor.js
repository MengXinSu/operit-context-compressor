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
                "zh": "写入一份新的压缩修订：把第 1 层到 through_floor 层的对话替换为摘要。必须提供总览和覆盖每一层的楼层笔记。只作用于当前会话。",
                "en": "Write a new compression revision: replace floors 1..through_floor with a summary. Requires an overview and per-floor notes covering every floor. Only affects the current chat."
            },
            "parameters": [
                {
                    "name": "through_floor",
                    "description": {"zh": "压缩到第几层（含），必须小于当前总楼层数", "en": "Compress through this floor (inclusive); must be less than the current floor count"},
                    "type": "integer",
                    "required": true
                },
                {
                    "name": "overview",
                    "description": {"zh": "整体摘要正文", "en": "Overall summary text"},
                    "type": "string",
                    "required": true
                },
                {
                    "name": "floor_notes",
                    "description": {
                        "zh": "楼层笔记数组，每个元素 {floor, about, key}，必须覆盖 1..through_floor 的每一层",
                        "en": "Array of {floor, about, key} notes covering every floor from 1 to through_floor"
                    },
                    "type": "array",
                    "required": true
                }
            ]
        },
        {
            "name": "undo_compression",
            "description": {
                "zh": "撤销最近的压缩修订（默认 1 步），弹出末尾的修订。只作用于当前会话。",
                "en": "Undo the most recent compression revisions (default 1 step) by popping them from the end. Only affects the current chat."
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
                "zh": "从数据库按楼层号提取完整原文（用户消息 + 助手文本 + 工具调用与结果），不截断，用于恢复被压缩掉的内容。结果会进入模型上下文；其中的密钥、令牌等凭据会被替换为 [REDACTED]。只作用于当前会话。",
                "en": "Extract full original text of floors by number from the database (user message + assistant text + tool calls and results), untruncated, to recover compressed content. The result enters the model context; credentials such as keys and tokens are replaced with [REDACTED]. Only affects the current chat."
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
                }
            ]
        },
        {
            "name": "compression_status",
            "description": {
                "zh": "查看当前会话的压缩状态：修订列表、生效修订、数据库中的总楼层数。",
                "en": "Show compression status for the chat: revision list, effective revision, total floors in the database."
            },
            "parameters": []
        }
    ]
}
*/

"use strict";

const state = require("../shared/state.js");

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

/** 遮蔽常见凭据形态，避免把密钥回传给模型 */
function redactSecrets(text) {
  let s = String(text == null ? "" : text);
  s = s.replace(/\bsk-[A-Za-z0-9_-]{12,}/g, "sk-[REDACTED]");
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._\-]{8,}/gi, "$1[REDACTED]");
  s = s.replace(/((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)\s*["']?\s*[:=]\s*["']?(?:Bearer\s+)?)([^\s"',;]{6,})/gi, "$1[REDACTED]");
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
    const msgs = res && Array.isArray(res.messages) ? res.messages : [];
    if (!msgs.length) break;
    for (let i = 0; i < msgs.length; i++) all.push(msgs[i]);
    if (msgs.length < PAGE) break;
    if (page === MAX_PAGES - 1) {
      complete = false;
      note = "已达到 " + MAX_PAGES + " 页上限（" + (MAX_PAGES * PAGE) + " 条），后面可能还有消息";
    }
  }
  return { messages: all, complete: complete, note: note };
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
  if (!overview) return fail("overview 不能为空");

  const notes = state.normalizeFloorNotes(p.floor_notes);
  if (!notes) return fail("floor_notes 必须是数组，元素形如 {floor, about, key}");

  const byFloor = {};
  for (let i = 0; i < notes.length; i++) byFloor[notes[i].floor] = notes[i];
  const missing = [];
  for (let f = 1; f <= through; f++) if (!byFloor[f]) missing.push(f);
  if (missing.length) return fail("floor_notes 缺少楼层: " + missing.join(", "));
  const ordered = [];
  for (let f = 1; f <= through; f++) ordered.push(byFloor[f]);

  // 对照数据库里的实际楼层数：最后一层是当前轮，不允许一起压掉
  let totalFloors = null;
  try {
    const fetched = await fetchAllMessages(chatId);
    if (fetched.complete) {
      let n = 0;
      for (let i = 0; i < fetched.messages.length; i++) {
        if (senderIsUser(fetched.messages[i] && fetched.messages[i].sender)) n += 1;
      }
      totalFloors = n;
    }
  } catch (_) {}
  if (totalFloors != null && through >= totalFloors) {
    return fail("through_floor 必须小于当前总楼层数（共 " + totalFloors + " 层，最后一层是当前轮，不能压缩）");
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
      overview: overview,
      floorNotes: ordered,
      rendered: ""
    };
    rev.rendered = state.renderSummary(rev);
    revs.push(rev);
    await state.writeState(st);

    return {
      success: true,
      rev: rev.rev,
      through_floor: through,
      total_floors: totalFloors,
      message: "已写入压缩 rev " + rev.rev + "：第 1–" + through + " 层将在下一轮发送前替换为摘要。",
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
    chat.revisions.splice(before - removed, removed);
    await state.writeState(st);

    const remaining = chat.revisions.length;
    const active = remaining ? chat.revisions[remaining - 1] : null;
    return {
      success: true,
      removed: removed,
      remaining: remaining,
      active_rev: active ? active.rev : null,
      active_through_floor: active ? active.throughFloor : 0,
      message: removed < steps
        ? "只有 " + before + " 条记录，已全部撤销（" + removed + " 条）。"
        : "已撤销 " + removed + " 条。"
    };
  });
  return result;
}

function undo_compression(params) {
  return finish(doUndo(params || {}));
}

/* ---------- 3. extract_floors ---------- */

function renderMessage(m) {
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
        parts.push("工具调用 " + (pt.toolName || "") + ": " + content);
      } else if (kind === "tool_result") {
        parts.push("工具结果 " + (pt.toolName || "") + ": " + content);
      } else if (kind === "thinking") {
        continue;
      } else {
        parts.push(content);
      }
    }
    joined = parts.join("\n");
  }
  // 正文若没被 parts 覆盖，一律补上（不按长度比较，避免正文较短时被漏掉）
  const base = m.content == null ? "" : String(m.content);
  if (base.trim() && joined.indexOf(base.trim()) < 0) {
    parts.push(base);
  }
  return redactSecrets(parts.join("\n"));
}

function groupFloors(messages) {
  const floors = [];
  let current = null;
  for (let i = 0; i < messages.length; i++) {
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

async function doExtract(p) {
  const chatId = currentChatId();
  if (!chatId) return fail("无法确定当前会话 id");

  const from = toInt(p.from_floor);
  const to = toInt(p.to_floor);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1 || to < from) {
    return fail("需要 1 <= from_floor <= to_floor");
  }

  let fetched;
  try {
    fetched = await fetchAllMessages(chatId);
  } catch (e) {
    return fail("读取会话消息失败: " + errText(e));
  }
  const messages = fetched.messages;

  const floors = groupFloors(messages);
  const total = floors.length;
  if (total === 0) {
    return { success: true, total_floors: 0, complete: fetched.complete, message: "该会话没有用户消息楼层。", content: "" };
  }

  const hi = Math.min(to, total);
  const lo = Math.max(1, from);
  const blocks = [];
  for (let f = lo; f <= hi; f++) {
    const fl = floors[f - 1];
    const lines = ["===== 第 " + f + " 层 ====="];
    for (let i = 0; i < fl.messages.length; i++) {
      lines.push(renderMessage(fl.messages[i]));
    }
    blocks.push(lines.join("\n"));
  }

  let content = blocks.join("\n\n");
  if (to > total) content += "\n\n（请求到第 " + to + " 层，实际只有 " + total + " 层）";
  if (!fetched.complete) content += "\n\n（注意：消息未完整读取——" + fetched.note + "）";

  return {
    success: true,
    chat_id: chatId,
    total_floors: total,
    from_floor: lo,
    to_floor: hi,
    message_count: messages.length,
    complete: fetched.complete,
    note: fetched.note,
    content: content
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
  let readError = null;
  let complete = null;
  try {
    const fetched = await fetchAllMessages(chatId);
    complete = fetched.complete;
    if (!fetched.complete) readError = fetched.note;
    let n = 0;
    for (let i = 0; i < fetched.messages.length; i++) {
      if (senderIsUser(fetched.messages[i] && fetched.messages[i].sender)) n += 1;
    }
    totalFloors = n;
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
      overview_preview: redactSecrets(String(r.overview || "").slice(0, 80))
    });
  }

  return {
    success: true,
    chat_id: chatId,
    active_rev: active ? active.rev : null,
    active_through_floor: active ? active.throughFloor : 0,
    total_floors: totalFloors,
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
