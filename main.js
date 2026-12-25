"use strict";

/**
 * 上下文压缩插件 - main 入口（main 上下文）
 * 注册提示词钩子：发送给模型前，把已压缩的楼层换成摘要。
 */

const state = require("./shared/state.js");

function safeLog(msg) {
  try {
    state.appendDebugLog(msg);
  } catch (_) {}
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

    const st = await state.readState();
    const chat = st.chats && st.chats[chatId];
    if (!chat || !Array.isArray(chat.revisions) || !chat.revisions.length) {
      return null;
    }
    const rev = chat.revisions[chat.revisions.length - 1];

    const next = state.applyCompression(history, rev);
    if (!next) return null;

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
