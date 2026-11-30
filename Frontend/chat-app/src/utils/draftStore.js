// In-memory store preserving unsent message drafts per conversation ID
const drafts = new Map();

export const getDraft = (conversationId) => {
  if (!conversationId) return '';
  return drafts.get(conversationId.toString()) || '';
};

export const setDraft = (conversationId, text) => {
  if (!conversationId) return;
  const key = conversationId.toString();
  if (!text) {
    drafts.delete(key);
  } else {
    drafts.set(key, text);
  }
};

export const clearDrafts = () => {
  drafts.clear();
};
