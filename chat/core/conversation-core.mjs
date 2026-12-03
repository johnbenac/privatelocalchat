// Shared turn composition and dispatch. Each host owns its session repository
// and supplies the view and permitted context for the selected participants.
import { messagesForInference } from '../../conversation-messages.mjs';

export function createConversationCore({ invoke }) {
  function compose(thread, context, { continuationPrompt } = {}) {
    const messages = messagesForInference(thread, context);
    if (continuationPrompt !== undefined) messages.push({ role: 'user', content: continuationPrompt });
    return messages;
  }

  function runTurn(thread, { context, continuationPrompt, ...invocation } = {}) {
    return invoke(compose(thread, context, { continuationPrompt }), invocation);
  }


  // Stage a reply against the host's current session and commit it before dispatch.
  // A refused start restores the exact in-memory message and session timestamp.
  function openReply({ thread, message, mode, model, status, streamingStatus }) {
    const before = message ? structuredClone(message) : null;
    const updatedBefore = thread.updatedAt;
    const base = mode === 'continue' ? message.content : '';
    if (mode === 'regenerate') model.beginNewVersion(message);
    else if (mode === 'retry') {
      message.content = '';
      model.syncActiveVersion(message);
    } else if (mode === 'new') {
      message = model.makeMessage('assistant', '', { status: streamingStatus });
      thread.messages.push(message);
    }
    message.status = status;
    delete message.error;

    function setText(text) {
      const needsSpace = base && text && !/\s$/.test(base) && !/^\s/.test(text)
        && /[.!?:;,)\]]$/.test(base) && /^[\p{L}\p{N}]/u.test(text);
      message.content = base + (needsSpace ? ' ' : '') + text;
    }

    async function saveStart(persist) {
      model.touch(thread);
      let result;
      try { result = await persist(); } catch { result = { saved: false }; }
      if (result.saved) return result;
      if (mode === 'new') {
        const index = thread.messages.indexOf(message);
        if (index >= 0) thread.messages.splice(index, 1);
      } else {
        for (const key of Object.keys(message)) delete message[key];
        Object.assign(message, before);
      }
      thread.updatedAt = updatedBefore;
      return result;
    }

    return { message, base, setText, saveStart };
  }

  return { compose, invoke, runTurn, openReply };
}
