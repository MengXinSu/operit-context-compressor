"use strict";

/**
 * 上下文压缩插件 - main 入口（main 上下文）
 * 注册提示词钩子：发送给模型前，把已压缩的楼层换成摘要。
 * 同时记录本次发送的上下文边界（第 1 层用户消息的开头），
 * 工具侧据此把「上下文口径」的楼层号对齐到数据库。
 */

const state = require("./shared/state.js");

function safeLog(msg) {
  try {
    state.appendDebugLog(msg);
  } catch (_) {}
}

/** 取本次 history 第 1 层首条用户消息的锚点指纹（只存指纹，不存原文） */
function measureAnchorFp(history) {
  const parsed = state.splitFloors(history);
  const floors = parsed.floors || [];
  if (!floors.length) return "";
  const first = floors[0].turns && floors[0].turns[0];
  const c = first && typeof first.content === "string" ? first.content : "";
  const fpv = state.anchorFpOf(c);
  return fpv;
}

/** 把上下文锚点指纹写进 context.json（只在变化时写；失败不影响发送） */
async function rememberAnchor(chatId, history) {
  try {
    const anchorFp = measureAnchorFp(history);
    if (!anchorFp) return;
    const ctx = await state.readContextState();
    const prev = ctx.chats[chatId];
    if (prev && prev.anchorFp === anchorFp) return;
    ctx.chats[chatId] = { anchorFp: anchorFp, updatedAt: Date.now() };
    await state.writeContextState(ctx);
  } catch (e) {
    await safeLog("anchor record error: " + state.errText(e));
  }
}

/** 把某条修订标成失效（官方摘要接管上下文后，旧修订的楼层号对不上了） */
async function markStale(chatId, revNo, reason) {
  try {
    await state.withStateLock(async function () {
      const st = await state.readState();
      const chat = st.chats && st.chats[chatId];
      if (!chat || !Array.isArray(chat.revisions)) return;
      let hit = null;
      for (let i = 0; i < chat.revisions.length; i++) {
        const r = chat.revisions[i];
        if (r && r.rev === revNo) { hit = r; break; }
      }
      if (!hit || hit.stale) return;
      hit.stale = true;
      hit.staleReason = reason;
      hit.staleAt = Date.now();
      await state.writeState(st);
    });
  } catch (e) {
    await safeLog("mark stale error: " + state.errText(e));
  }
}

async function onPromptFinalize(event) {
  try {
    const payload = (event && event.eventPayload) || {};
    const stage = String(payload.stage || (event && event.eventName) || "");
    if (stage && stage.indexOf("send_to_model") < 0) {
      return null;
    }
    const chatId = state.resolveChatId(payload);
    if (!chatId) return null;

    const history = Array.isArray(payload.preparedHistory)
      ? payload.preparedHistory
      : (Array.isArray(payload.chatHistory) ? payload.chatHistory : []);
    if (!history.length) return null;

    await rememberAnchor(chatId, history);

    const st = await state.readState();
    const chat = st.chats && st.chats[chatId];
    if (!chat || !Array.isArray(chat.revisions) || !chat.revisions.length) {
      return null;
    }
    const rev = chat.revisions[chat.revisions.length - 1];

    // 已经标记失效（例如官方摘要接管了上下文）的修订不再反复尝试
    if (rev.stale) return null;

    const next = state.applyCompression(history, rev);
    if (!next) {
      const reason = state.diagnoseSkip(history, rev);
      try {
        await safeLog("skip chat=" + chatId + " rev=" + rev.rev + " through=" + rev.throughFloor + " reason=" + reason);
      } catch (_) {}
      // 楼层起点变了（官方摘要接管、或历史被裁剪）：把这条修订标成失效，状态里一眼可见
      if (state.isStaleReason(reason)) {
        await markStale(chatId, rev.rev, reason);
      }
      return null;
    }

    await safeLog("applied chat=" + chatId + " rev=" + rev.rev + " through=" + rev.throughFloor + " turns " + history.length + " -> " + next.length);
    return { preparedHistory: next };
  } catch (e) {
    await safeLog("finalize error: " + state.errText(e));
    return null;
  }
}

function registerToolPkg() {
  ToolPkg.registerPromptFinalizeHook({
    id: "context_compressor_finalize",
    function: onPromptFinalize
  });
  return true;
}

exports.registerToolPkg = registerToolPkg;
exports.onPromptFinalize = onPromptFinalize;
