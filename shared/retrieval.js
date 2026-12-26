"use strict";

/**
 * 召回/压缩文本的落盘与清理。
 * 文件都放在插件配置目录的 retrieval/ 下，文件名自带 ISO 时间戳（lastModified 是格式化字符串，不可靠）。
 * 清理策略：懒清理——只在 compress_context 写入时顺带执行一次，删掉超过 RETENTION_DAYS 天的文件。
 * 删了不影响原文：数据库不动，extract_floors 随时能再生成。
 */

const RETRIEVAL_DIR = "retrieval";
const RETENTION_DAYS = 14;

function pad(n, w) {
  let s = String(n);
  while (s.length < w) s = "0" + s;
  return s;
}

/** 文件名用时间戳：2026-12-25T16-55-45-645Z */
function stampNow(d) {
  const t = d || new Date();
  return t.getUTCFullYear() + "-" + pad(t.getUTCMonth() + 1, 2) + "-" + pad(t.getUTCDate(), 2) +
    "T" + pad(t.getUTCHours(), 2) + "-" + pad(t.getUTCMinutes(), 2) + "-" + pad(t.getUTCSeconds(), 2) +
    "-" + pad(t.getUTCMilliseconds(), 3) + "Z";
}

/** 从文件名里解析时间戳（毫秒）；解析不出返回 0 */
function parseStamp(name) {
  const m = /(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(String(name || ""));
  if (!m) return 0;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7]));
}

function retrievalDir(stateDir) {
  return String(stateDir).replace(/\/+$/, "") + "/" + RETRIEVAL_DIR;
}

function chatShort(chatId) {
  return String(chatId || "").slice(0, 8);
}

/** 压缩时自动保存：第 1..through 层的正文 */
async function saveCompressedText(stateDir, chatId, rev, text) {
  const dir = retrievalDir(stateDir);
  const name = "compressed-" + chatShort(chatId) + "-rev" + rev.rev + "-1-" + rev.throughFloor + "-" + stampNow() + ".txt";
  const path = dir + "/" + name;
  await Tools.Files.write(path, String(text == null ? "" : text), false);
  return path;
}

/** 通用保存（extract_floors 的 save=true 用） */
async function saveRetrievedText(stateDir, chatId, lo, hi, keyword, text) {
  const dir = retrievalDir(stateDir);
  const name = "floors-" + chatShort(chatId) + "-" + lo + "-" + hi + (keyword ? "-kw" : "") + "-" + stampNow() + ".txt";
  const path = dir + "/" + name;
  await Tools.Files.write(path, String(text == null ? "" : text), false);
  return path;
}

/** 懒清理：删掉 retrieval/ 里超过 RETENTION_DAYS 天的文件。返回 {removed, failed, error}。 */
async function cleanupOld(stateDir, nowMs) {
  let removed = 0;
  const failed = [];
  const dir = retrievalDir(stateDir);
  let listed;
  try {
    listed = await Tools.Files.list(dir);
  } catch (e) {
    const msg = e && e.message ? String(e.message) : String(e);
    if (/not.?found|不存在|no such/i.test(msg)) return { removed: 0, failed: [], error: "" };
    return { removed: 0, failed: [], error: msg };
  }
  const entries = listed && Array.isArray(listed.entries) ? listed.entries : [];
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  const cutoff = RETENTION_DAYS * 24 * 60 * 60 * 1000;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] || {};
    if (e.isDirectory) continue;
    const name = String(e.name || "");
    if (!/^(compressed-|floors-).*\.txt$/.test(name)) continue;
    const ts = parseStamp(name);
    if (!ts) continue;
    if (now - ts > cutoff) {
      try {
        await Tools.Files.deleteFile(dir + "/" + name);
        removed += 1;
      } catch (_) {
        failed.push(name);
      }
    }
  }
  return { removed: removed, failed: failed, error: "" };
}

/** 删除单个文件（撤销压缩时用）；不存在或失败都静默 */
async function removeFile(path) {
  const p = String(path || "").trim();
  if (!p) return false;
  try {
    await Tools.Files.deleteFile(p);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  RETRIEVAL_DIR: RETRIEVAL_DIR,
  RETENTION_DAYS: RETENTION_DAYS,
  stampNow: stampNow,
  parseStamp: parseStamp,
  retrievalDir: retrievalDir,
  saveCompressedText: saveCompressedText,
  saveRetrievedText: saveRetrievedText,
  cleanupOld: cleanupOld,
  removeFile: removeFile
};
