"use strict";

/**
 * 上下文压缩插件 - 共享模块
 * 同时被 main 上下文（钩子）和 sandbox 上下文（工具）加载。
 * 负责：状态文件读写（原子写 + 串行化）、楼层拆分、摘要渲染。
 */

const STATE_FILE = "compression_state.json";
const DEBUG_LOG = "debug.log";
const CONTEXT_FILE = "context.json";

let lockChain = Promise.resolve();
let tmpSeq = 0;

function errText(e) {
  if (!e) return "unknown";
  return e && e.message ? String(e.message) : String(e);
}

/** 串行化「读-改-写」：同一时刻只允许一个状态操作在跑 */
function withStateLock(fn) {
  const run = lockChain.then(fn, fn);
  lockChain = run.then(function () {}, function () {});
  return run;
}

function dirCandidates() {
  const out = [];
  try {
    if (typeof getPluginConfigDir === "function") {
      const d = getPluginConfigDir();
      if (d) out.push(String(d));
    }
  } catch (_) {}
  try {
    if (typeof getPluginConfigDir === "function") {
      const d = getPluginConfigDir("com.viya.context_compressor");
      if (d) out.push(String(d));
    }
  } catch (_) {}
  try {
    if (typeof ToolPkg !== "undefined" && ToolPkg && typeof ToolPkg.getConfigDir === "function") {
      const d = ToolPkg.getConfigDir();
      if (d) out.push(String(d));
    }
  } catch (_) {}
  try {
    if (typeof getConfigDir === "function") {
      const d = getConfigDir();
      if (d) out.push(String(d));
    }
  } catch (_) {}
  return out;
}

function getStateDir() {
  const c = dirCandidates();
  return c.length ? c[0] : "";
}

function statePath() {
  const dir = getStateDir();
  if (!dir) throw new Error("无法确定插件配置目录");
  return dir.replace(/\/+$/, "") + "/" + STATE_FILE;
}

function debugLogPath() {
  const dir = getStateDir();
  if (!dir) return "";
  return dir.replace(/\/+$/, "") + "/" + DEBUG_LOG;
}

async function appendDebugLog(line) {
  try {
    const p = debugLogPath();
    if (!p) return;
    const stamp = new Date().toISOString();
    await Tools.Files.write(p, "[" + stamp + "] " + line + "\n", true);
  } catch (_) {}
}

/**
 * 严格的存在性检查：只有宿主明确返回 exists=false 才算不存在。
 * 检查本身失败（抛错或返回异常）时向上抛错，绝不当作「不存在」。
 */
async function existsStrict(path) {
  const r = await Tools.Files.exists(path);
  if (!r || typeof r.exists !== "boolean") {
    throw new Error("文件存在性检查返回异常");
  }
  return r.exists;
}

async function readText(path) {
  let lastErr = null;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await Tools.Files.read(path);
      const c = r && r.content != null ? String(r.content) : "";
      if (c.trim().length > 0) return c;
      lastErr = new Error("读取内容为空");
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("读取失败");
}

function emptyState() {
  return { version: 1, chats: {} };
}

async function readState() {
  const p = statePath();
  let present;
  try {
    present = await existsStrict(p);
  } catch (e) {
    throw new Error("状态文件存在性检查失败: " + errText(e));
  }
  if (!present) return emptyState();
  let raw;
  try {
    raw = await readText(p);
  } catch (e) {
    throw new Error("状态文件读取失败: " + errText(e));
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error("状态文件 JSON 解析失败: " + errText(e));
  }
  if (!parsed || typeof parsed !== "object" || !parsed.chats || typeof parsed.chats !== "object") {
    throw new Error("状态文件结构异常");
  }
  if (!parsed.version) parsed.version = 1;
  return parsed;
}

async function writeState(st) {
  const p = statePath();
  tmpSeq += 1;
  const tmp = p + ".tmp." + Date.now() + "-" + tmpSeq;
  const text = JSON.stringify(st, null, 2);
  await Tools.Files.write(tmp, text, false);
  let backText = "";
  try {
    const back = await Tools.Files.read(tmp);
    backText = back && back.content != null ? String(back.content) : "";
  } catch (e) {
    try { await Tools.Files.deleteFile(tmp); } catch (_) {}
    throw new Error("临时文件回读失败: " + errText(e));
  }
  if (backText.length !== text.length) {
    try { await Tools.Files.deleteFile(tmp); } catch (_) {}
    throw new Error("临时文件回读校验失败（长度不符）");
  }
  await Tools.Files.move(tmp, p);
}

/* ---------------- 楼层与摘要 ---------------- */

/**
 * 识别压缩摘要轮，返回它已覆盖到的楼层号；不是摘要轮返回 null。
 * 只信任插件写入的 metadata 标记，不按正文标题猜测（避免普通消息被误认）。
 */
function summaryThroughFloor(turn) {
  if (!turn) return null;
  const meta = turn.metadata && turn.metadata.contextCompressor;
  if (meta && typeof meta.throughFloor === "number") return meta.throughFloor;
  return null;
}

/**
 * 把 history 拆成：system / leading(楼层0) / floors / offset
 * offset 来自已存在的压缩摘要轮（说明宿主把上次替换结果传回来了）
 */
function splitFloors(history) {
  const system = [];
  const leading = [];
  const floors = [];
  let offset = 0;
  let seenUser = false;
  let current = null;

  for (let i = 0; i < history.length; i++) {
    const t = history[i];
    if (!t) continue;
    const covered = summaryThroughFloor(t);
    if (covered != null) {
      if (covered > offset) offset = covered;
      continue;
    }
    const kind = String(t.kind || "").toUpperCase();
    if (kind === "SYSTEM") {
      system.push(t);
      continue;
    }
    if (kind === "USER") {
      seenUser = true;
      current = { index: floors.length + 1, turns: [t] };
      floors.push(current);
      continue;
    }
    if (!seenUser) {
      leading.push(t);
      continue;
    }
    if (current) current.turns.push(t);
  }

  return { system: system, leading: leading, floors: floors, offset: offset };
}

function renderSummary(rev) {
  const lines = [];
  lines.push("【上下文压缩摘要｜rev " + rev.rev + "｜已压缩第 1–" + rev.throughFloor + " 层】");
  lines.push(String(rev.overview == null ? "" : rev.overview).trim());
  lines.push("");
  lines.push("楼层索引：");
  const notes = Array.isArray(rev.floorNotes) ? rev.floorNotes : [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i] || {};
    const about = n.about == null ? "" : String(n.about);
    const key = n.key == null ? "" : String(n.key);
    lines.push("- 第 " + n.floor + " 层：" + about + (key ? "｜" + key : ""));
  }
  const bodies = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i] || {};
    const body = n.body == null ? "" : String(n.body).trim();
    if (!body) continue;
    const about = n.about == null ? "" : String(n.about).trim();
    bodies.push("### 第 " + n.floor + " 层" + (about ? " · " + about : "") + "\n" + body);
  }
  if (bodies.length) {
    lines.push("");
    lines.push("楼层正文：");
    lines.push(bodies.join("\n\n"));
  }
  lines.push("");
  lines.push("（第 1–" + rev.throughFloor + " 层原文已移出上下文；需要原文可调用 extract_floors 按楼层提取）");
  return lines.join("\n");
}

function makeSummaryTurn(rev) {
  return {
    kind: "SUMMARY",
    content: rev.rendered && String(rev.rendered).length ? String(rev.rendered) : renderSummary(rev),
    metadata: {
      contextCompressor: {
        rev: rev.rev,
        throughFloor: rev.throughFloor
      }
    }
  };
}

/** 楼层笔记必须严格覆盖 1..throughFloor */
function notesCoverRange(rev) {
  const notes = Array.isArray(rev.floorNotes) ? rev.floorNotes : null;
  if (!notes || notes.length !== rev.throughFloor) return false;
  for (let i = 0; i < notes.length; i++) {
    if (!notes[i] || notes[i].floor !== i + 1) return false;
  }
  return true;
}

/** 这些跳过原因说明楼层起点变了（官方摘要接管/历史被裁剪），修订已失效 */
function isStaleReason(reason) {
  const r = String(reason == null ? "" : reason);
  return r.indexOf("anchor-mismatch") === 0 || r.indexOf("limit>=floors") === 0 ||
    r.indexOf("offset>=through") === 0 || r.indexOf("floor-sig-mismatch") === 0 ||
    r.indexOf("floor-sig-missing") === 0 || r === "no-anchor";
}

/** 轻量指纹（FNV-1a 32 位）：用来比对楼层是否还是原来那一层，不回传原文 */
function fp(text) {
  const s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16);
}

function normText(c) {
  return String(c == null ? "" : c).replace(/\s+/g, " ").trim();
}

/** 锚点指纹：首条用户消息前 60 字的指纹（只存指纹，不存原文；与旧版 anchorText 的切片口径一致） */
function anchorFpOf(text) {
  return fp(String(text == null ? "" : text).trim().slice(0, 60));
}

function kindCharTurn(t) {
  const k = String((t && t.kind) || "").toUpperCase();
  if (k === "USER") return "U";
  if (k === "ASSISTANT") return "A";
  if (k === "TOOL_CALL") return "C";
  if (k === "TOOL_RESULT") return "R";
  return k ? k.slice(0, 1) : "?";
}

function kindCharSender(s) {
  const x = String(s == null ? "" : s).toLowerCase();
  if (!x) return "?";
  if (x.indexOf("user") >= 0 && x.indexOf("assistant") < 0) return "U";
  if (x === "ai" || x.indexOf("assistant") >= 0) return "A";
  return "A";
}

/** 楼层签名（连续消息特征）：本层用户正文 + 本层条数 + 下一层用户正文的指纹；不存原文。
 * 两侧（钩子 history 的 turn / 工具消息）都只依赖用户正文，保证可比。 */
function floorSigOf(userText, count, nextUserText) {
  return fp(normText(userText)) + ":" + count + ":" + fp(normText(nextUserText));
}

/** 从「用户正文 + 条数」数组算每层签名（下一层取 i+1） */
function floorSigsFromTexts(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const next = i + 1 < rows.length ? rows[i + 1].text : "";
    out.push(floorSigOf(rows[i].text, rows[i].count, next));
  }
  return out;
}

/** 钩子侧：从 history 的楼层算签名数组 */
function floorSigsOfTurns(parsedFloors) {
  const rows = [];
  for (let i = 0; i < parsedFloors.length; i++) {
    const turns = parsedFloors[i].turns || [];
    const first = turns[0];
    rows.push({ text: first && typeof first.content === "string" ? first.content : "", count: turns.length });
  }
  return floorSigsFromTexts(rows);
}

/** 工具侧：从数据库消息楼层算签名数组 */
function floorSigsOfMessages(floors) {
  const rows = [];
  for (let i = 0; i < floors.length; i++) {
    const msgs = floors[i].messages || [];
    const first = msgs[0];
    rows.push({ text: first && first.content != null ? String(first.content) : "", count: msgs.length });
  }
  return floorSigsFromTexts(rows);
}

function floorSignatureOfMessages(msgs) {
  const arr = Array.isArray(msgs) ? msgs : [];
  const first = arr[0];
  return floorSigOf(first && first.content != null ? String(first.content) : "", arr.length, "");
}

/** 修订的锚点指纹（兼容旧修订：从 anchorText 现算） */
function revAnchorFp(rev) {
  if (!rev) return "";
  if (rev.anchorFp) return String(rev.anchorFp);
  if (rev.anchorText) return anchorFpOf(rev.anchorText);
  return "";
}

/** 说明 applyCompression 为什么会放弃替换（给 debug.log 用，不参与逻辑） */
function diagnoseSkip(history, rev) {
  if (!rev) return "no-rev";
  if (!notesCoverRange(rev)) return "notes-range";
  const parsed = splitFloors(history);
  if (parsed.offset >= rev.throughFloor) return "offset>=through(offset=" + parsed.offset + ")";
  if (parsed.floors.length === 0) return "no-floors";
  const aFp = revAnchorFp(rev);
  if (!aFp) return "no-anchor";
  if (parsed.offset === 0) {
    const firstTurn = parsed.floors[0] && parsed.floors[0].turns && parsed.floors[0].turns[0];
    const firstText = firstTurn && typeof firstTurn.content === "string" ? firstTurn.content.trim() : "";
    if (anchorFpOf(firstText) !== aFp) {
      return "anchor-mismatch ctx_fp=" + anchorFpOf(firstText) + " rev_fp=" + aFp;
    }
  }
  const limit = rev.throughFloor - parsed.offset;
  if (limit >= parsed.floors.length) return "limit>=floors(" + limit + ">=" + parsed.floors.length + ")";
  const sigBad = sigCheck(parsed, rev, limit);
  if (sigBad === -2) return "floor-sig-missing";
  if (sigBad >= 0) return "floor-sig-mismatch at floor " + (sigBad + 1);
  return "ok";
}

/** 逐个比对将要被替换楼层的签名与顺序；返回第一个不符的楼层下标，全部相符返回 -1，指纹缺失返回 -2。 */
function sigMismatchAt(parsed, rev, limit) {
  const sig = Array.isArray(rev.floorSig) ? rev.floorSig : null;
  if (!sig || sig.length < rev.throughFloor) return -2; // 无法对齐
  const got = floorSigsOfTurns(parsed.floors);
  for (let i = 0; i < limit; i++) {
    if (sig[parsed.offset + i] !== got[i]) return i;
  }
  return -1;
}

/** 兼容旧修订的指纹（v0.3.1 之前只有首条用户消息指纹） */
function legacySigMismatchAt(parsed, rev, limit) {
  const sig = Array.isArray(rev.floorSig) ? rev.floorSig : null;
  if (!sig || sig.length < rev.throughFloor) return -2;
  for (let i = 0; i < limit; i++) {
    const expect = sig[parsed.offset + i];
    const t = parsed.floors[i] && parsed.floors[i].turns && parsed.floors[i].turns[0];
    const got = fp(normText(t && t.content));
    if (expect !== got) return i;
  }
  return -1;
}

/** 新签名（带 ":"）走 sigMismatchAt，旧签名（纯 8 位十六进制）走 legacy */
function sigCheck(parsed, rev, limit) {
  const sig = Array.isArray(rev.floorSig) ? rev.floorSig : null;
  if (!sig || !sig.length) return -2;
  const sample = String(sig[0] == null ? "" : sig[0]);
  if (sample.indexOf(":") >= 0) return sigMismatchAt(parsed, rev, limit);
  return legacySigMismatchAt(parsed, rev, limit);
}

/**
 * 用最新 revision 重组 history。
 * 任何一项校验不通过（笔记范围不对、会覆盖最后一层、对应关系无法确认）都返回 null，
 * 保留原历史。当前待发送的用户轮（最后一层）始终保留。
 */
function applyCompression(history, rev) {
  if (!rev || typeof rev.throughFloor !== "number") return null;
  if (rev.throughFloor < 1) return null;
  if (!notesCoverRange(rev)) return null;
  const aFp = revAnchorFp(rev);
  if (!aFp) return null;

  const parsed = splitFloors(history);
  if (parsed.offset >= rev.throughFloor) return null;
  if (parsed.floors.length === 0) return null;

  // 楼层锚点：只在没有旧摘要（offset=0）时校验——修订记录的第 1 层用户消息指纹，
  // 必须和当前 history 的第 1 层对得上。对不上说明楼层编号的起点变了
  // （例如宿主新生成了一条官方摘要、或裁剪过历史），放弃替换。
  if (parsed.offset === 0) {
    const firstTurn = parsed.floors[0] && parsed.floors[0].turns && parsed.floors[0].turns[0];
    const firstText = firstTurn && typeof firstTurn.content === "string" ? firstTurn.content.trim() : "";
    if (anchorFpOf(firstText) !== aFp) return null;
  }

  // 相对当前 history 要移除的楼层数（按 1 起算的 index 上限）
  const limit = rev.throughFloor - parsed.offset;
  // 最后一层是当前待发送的轮次，必须留一层；达到或超过说明编号对不上，放弃替换
  if (limit >= parsed.floors.length) return null;
  // 逐层核对将被替换楼层的签名与顺序；指纹缺失/不符/无法对齐都保留原历史
  if (sigCheck(parsed, rev, limit) !== -1) return null;

  const kept = [];
  let removed = 0;
  for (let i = 0; i < parsed.floors.length; i++) {
    const f = parsed.floors[i];
    if (f.index <= limit) {
      removed += 1;
    } else {
      kept.push(f);
    }
  }
  if (removed <= 0) return null;

  const out = [];
  for (let i = 0; i < parsed.system.length; i++) out.push(parsed.system[i]);
  for (let i = 0; i < parsed.leading.length; i++) out.push(parsed.leading[i]);
  out.push(makeSummaryTurn(rev));
  for (let i = 0; i < kept.length; i++) {
    const turns = kept[i].turns;
    for (let j = 0; j < turns.length; j++) out.push(turns[j]);
  }
  return out;
}

function resolveChatId(payload) {
  if (!payload) return "";
  if (payload.chatId) return String(payload.chatId);
  const ctx = payload.metadata && payload.metadata.executionContext;
  if (ctx && ctx.chatId) return String(ctx.chatId);
  return "";
}

/** 把参数里的 floor_notes 归一化成数组（兼容 JSON 字符串传参） */
function normalizeFloorNotes(input) {
  let arr = input;
  if (typeof arr === "string") {
    try { arr = JSON.parse(arr); } catch (_) { return null; }
  }
  if (!Array.isArray(arr)) return null;
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const n = arr[i];
    if (!n || typeof n !== "object") return null;
    const floor = Number(n.floor);
    if (!Number.isFinite(floor)) return null;
    out.push({
      floor: Math.floor(floor),
      about: n.about == null ? "" : String(n.about),
      key: n.key == null ? "" : String(n.key),
      body: n.body == null ? "" : String(n.body)
    });
  }
  return out;
}



function contextPath() {
  const dir = getStateDir();
  if (!dir) throw new Error("无法确定插件配置目录");
  return dir.replace(/\/+$/, "") + "/" + CONTEXT_FILE;
}

/** 读取钩子记录的上下文锚点（每会话：第 1 层用户消息的开头） */
async function readContextState() {
  const p = contextPath();
  let present = false;
  try { present = await existsStrict(p); } catch (e) { throw new Error("上下文锚点存在性检查失败: " + errText(e)); }
  if (!present) return { version: 1, chats: {} };
  let raw;
  try { raw = await readText(p); } catch (e) { throw new Error("上下文锚点读取失败: " + errText(e)); }
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { return { version: 1, chats: {} }; }
  if (!parsed || typeof parsed !== "object" || !parsed.chats || typeof parsed.chats !== "object") {
    return { version: 1, chats: {} };
  }
  if (!parsed.version) parsed.version = 1;
  return parsed;
}

async function writeContextState(ctx) {
  const p = contextPath();
  tmpSeq += 1;
  const tmp = p + ".tmp." + Date.now() + "-" + tmpSeq;
  const text = JSON.stringify(ctx, null, 2);
  await Tools.Files.write(tmp, text, false);
  let backText = "";
  try {
    const back = await Tools.Files.read(tmp);
    backText = back && back.content != null ? String(back.content) : "";
  } catch (e) {
    try { await Tools.Files.deleteFile(tmp); } catch (_) {}
    throw new Error("上下文锚点临时文件回读失败: " + errText(e));
  }
  if (backText.length !== text.length) {
    try { await Tools.Files.deleteFile(tmp); } catch (_) {}
    throw new Error("上下文锚点临时文件回读校验失败（长度不符）");
  }
  await Tools.Files.move(tmp, p);
}

module.exports = {
  STATE_FILE: STATE_FILE,
  CONTEXT_FILE: CONTEXT_FILE,
  readContextState: readContextState,
  writeContextState: writeContextState,
  getStateDir: getStateDir,
  statePath: statePath,
  appendDebugLog: appendDebugLog,
  withStateLock: withStateLock,
  readState: readState,
  writeState: writeState,
  emptyState: emptyState,
  splitFloors: splitFloors,
  summaryThroughFloor: summaryThroughFloor,
  renderSummary: renderSummary,
  makeSummaryTurn: makeSummaryTurn,
  applyCompression: applyCompression,
  diagnoseSkip: diagnoseSkip,
  isStaleReason: isStaleReason,
  fp: fp,
  normText: normText,
  anchorFpOf: anchorFpOf,
  revAnchorFp: revAnchorFp,
  floorSigOf: floorSigOf,
  floorSigsFromTexts: floorSigsFromTexts,
  floorSigsOfTurns: floorSigsOfTurns,
  floorSigsOfMessages: floorSigsOfMessages,
  floorSignatureOfMessages: floorSignatureOfMessages,
  resolveChatId: resolveChatId,
  normalizeFloorNotes: normalizeFloorNotes,
  errText: errText
};
