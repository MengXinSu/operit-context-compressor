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

/** 取本次 history 第 1 层首条用户消息的开头（锚点） */
function measureAnchor(history) {
  const parsed = state.splitFloors(history);
  const floors = parsed.floors || [];
  if (!floors.length) return "";
  const first = floors[0].turns && floors[0].turns[0];
  const c = first && typeof first.content === "string" ? first.content.trim() : "";
  return c.slice(0, 60);
}

/** 把上下文锚点写进 context.json（只在变化时写；失败不影响发送） */
async function rememberAnchor(chatId, history) {
  try {
    const anchorText = measureAnchor(history);
    if (!anchorText) return;
    const ctx = await state.readContextState();
    const prev = ctx.chats[chatId];
    if (prev && prev.anchorText === anchorText) return;
    ctx.chats[chatId] = { anchorText: anchorText, updatedAt: Date.now() };
    await state.writeContextState(ctx);
  } catch (e) {
    await safeLog("anchor record error: " + state.errText(e));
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

    const next = state.applyCompression(history, rev);
    if (!next) {
      try {
        await safeLog("skip chat=" + chatId + " rev=" + rev.rev + " through=" + rev.throughFloor + " reason=" + state.diagnoseSkip(history, rev));
      } catch (_) {}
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
