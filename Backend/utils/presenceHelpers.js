// Helpers for scoping presence and user updates to shared conversations
import Conversation from '../models/Conversation.js';

// Return unique string user IDs who share at least one conversation with userId (includes userId)
export const getRelatedUserIds = async (userId) => {
  const uid = userId.toString();
  const conversations = await Conversation.find({ members: uid }).select('members').lean();
  const related = new Set([uid]);
  conversations.forEach((convo) => {
    convo.members.forEach((memberId) => related.add(memberId.toString()));
  });
  return Array.from(related);
};

// Emit scoped onlineUsers arrays to target userIds using a single conversation lookup
export const emitScopedOnlineUsers = async (io, targetUserIds, onlineUsers) => {
  const onlineTargets = targetUserIds.filter((id) => Boolean(onlineUsers[id]));
  if (onlineTargets.length === 0) return;

  const conversations = await Conversation.find({
    members: { $in: onlineTargets },
  })
    .select('members')
    .lean();

  const peersByUser = new Map();
  onlineTargets.forEach((id) => peersByUser.set(id, new Set([id])));

  conversations.forEach((convo) => {
    const memberStrings = convo.members.map((m) => m.toString());
    memberStrings.forEach((memberId) => {
      const peerSet = peersByUser.get(memberId);
      if (peerSet) {
        memberStrings.forEach((otherId) => peerSet.add(otherId));
      }
    });
  });

  onlineTargets.forEach((targetId) => {
    const visibleOnline = Array.from(peersByUser.get(targetId) || []).filter((id) =>
      Boolean(onlineUsers[id])
    );
    io.to(targetId).emit('onlineUsers', visibleOnline);
  });
};
