// Shared helpers for per-user conversation visibility and message cutoff timestamps

// Return the effective cutoff timestamp after which messages remain visible for userId
export const getUserMessageCutoff = (conversation, userId) => {
  if (!conversation || !userId) return null;
  const uid = userId.toString();

  const myDelete = (conversation.deletedBy || []).find(
    (d) => d?.user?.toString() === uid
  );
  const myClear = (conversation.clearedBy || []).find(
    (c) => c?.user?.toString() === uid
  );

  const deleteTime = myDelete?.deletedAt ? new Date(myDelete.deletedAt).getTime() : NaN;
  const clearTime = myClear?.clearedAt ? new Date(myClear.clearedAt).getTime() : NaN;

  const hasDelete = Number.isFinite(deleteTime);
  const hasClear = Number.isFinite(clearTime);

  if (hasDelete && hasClear) {
    return new Date(Math.max(deleteTime, clearTime));
  }
  if (hasClear) return new Date(clearTime);
  if (hasDelete) return new Date(deleteTime);
  return null;
};
