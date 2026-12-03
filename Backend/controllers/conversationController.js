// ============================================================================
// Conversation Controller
// Manages creating 1-to-1 conversations, group chats, and retrieving chat lists
// ============================================================================

import mongoose from 'mongoose';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import User from '../models/User.js';
import { isValidAvatar } from '../utils/avatarCheck.js';
import { getUserMessageCutoff } from '../utils/conversationVisibility.js';
import { syncPresenceForUsers } from '../socket/socketHandler.js';

// Create a system message and update conversation lastMessage
const createSystemMessage = async (conversation, actorId, text) => {
  const memberIds = conversation.members.map((member) => member._id || member);
  const systemMessage = await Message.create({
    conversationId: conversation._id,
    sender: actorId,
    text,
    isSystem: true,
    readBy: memberIds,
    deliveredTo: memberIds,
  });
  conversation.lastMessage = systemMessage._id;
  await conversation.save();
  return await systemMessage.populate('sender', 'name');
};

// Send a socket event to a list of user rooms
const emitToUsers = (io, userIds, eventName, data) => {
  userIds.forEach((id) => io.to(id.toString()).emit(eventName, data));
};

// Populate members and lastMessage on a conversation
const populateConversation = (conversation) =>
  conversation.populate([
    { path: 'members', select: 'name email avatar lastSeen' },
    { path: 'lastMessage', populate: { path: 'sender', select: 'name' } },
  ]);

// Strip private per-user flag arrays before sending or broadcasting a conversation
const sanitizeConversationForBroadcast = (conversation) => {
  const obj =
    typeof conversation?.toObject === 'function'
      ? conversation.toObject()
      : { ...conversation };
  const {
    pinnedBy: _p,
    mutedBy: _m,
    archivedBy: _a,
    deletedBy: _d,
    clearedBy: _c,
    ...rest
  } = obj;
  return rest;
};

// Format a conversation for a specific user with boolean pin/mute/archive flags and private arrays stripped
const formatConversationForUser = (conversation, userId, extras = {}) => {
  const uid = userId?.toString();
  const isPinned = (conversation?.pinnedBy || []).some((id) => id?.toString() === uid);
  const isMuted = (conversation?.mutedBy || []).some((id) => id?.toString() === uid);
  const isArchived = (conversation?.archivedBy || []).some((id) => id?.toString() === uid);
  return {
    ...sanitizeConversationForBroadcast(conversation),
    isPinned,
    isMuted,
    isArchived,
    ...extras,
  };
};

// Validate group exists, user is a member, and user is an admin
const getAdminGroup = async (req, res) => {
  const myId = req.user._id.toString();
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    res.status(404).json({ message: 'Conversation not found' });
    return null;
  }
  const conversation = await Conversation.findById(req.params.id);
  if (!conversation) {
    res.status(404).json({ message: 'Conversation not found' });
    return null;
  }
  if (!conversation.isGroup) {
    res.status(400).json({ message: 'This action is only for group chats' });
    return null;
  }
  const isMember = conversation.members.some((id) => id.toString() === myId);
  if (!isMember) {
    res.status(403).json({ message: 'Access denied: You are not a member' });
    return null;
  }
  const isAdmin = (conversation.admins || []).some((id) => id.toString() === myId);
  if (!isAdmin) {
    res.status(403).json({ message: 'Only admins can do this' });
    return null;
  }
  return conversation;
};

// --- Create or Get 1-to-1 Conversation ---
// Route: POST /api/conversations
// Body: { userId } - The ID of the other user
export const createOrGetConversation = async (req, res) => {
  try {
    const { userId } = req.body;

    // Check if other user ID was provided
    if (!userId) {
      return res.status(400).json({
        message: 'userId is required to start a conversation',
      });
    }

    // Check if other user ID is valid and exists
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        message: 'Invalid user ID',
      });
    }

    const currentUserId = req.user._id;

    // Prevent creating a conversation with oneself
    if (userId.toString() === currentUserId.toString()) {
      return res.status(400).json({
        message: 'Cannot create a conversation with yourself',
      });
    }

    const targetUser = await User.findById(userId).select('_id');
    if (!targetUser) {
      return res.status(404).json({
        message: 'User not found',
      });
    }

    // 1. Look for an existing 1-to-1 conversation containing BOTH users
    let conversation = await Conversation.findOne({
      isGroup: false,
      members: { $all: [currentUserId, userId], $size: 2 },
    })
      .populate('members', 'name email avatar lastSeen')
      .populate({
        path: 'lastMessage',
        populate: {
          path: 'sender',
          select: 'name',
        },
      });

    // 2. If already exists, return it with caller-specific flags and private arrays stripped
    if (conversation) {
      const convoObject = conversation.toObject();
      const cutoff = getUserMessageCutoff(convoObject, currentUserId);
      const lastMessage =
        cutoff &&
        convoObject.lastMessage &&
        new Date(convoObject.lastMessage.createdAt) <= cutoff
          ? null
          : convoObject.lastMessage;
      return res.status(200).json(
        formatConversationForUser(convoObject, currentUserId, {
          lastMessage,
          unreadCount: 0,
        })
      );
    }

    // 3. Otherwise, create a new 1-to-1 conversation
    conversation = await Conversation.create({
      isGroup: false,
      members: [currentUserId, userId],
    });

    // Populate user member details (without passwords)
    conversation = await conversation.populate('members', 'name email avatar lastSeen');

    const io = req.app.get('io');
    if (io) {
      await syncPresenceForUsers(io, conversation.members);
    }

    return res.status(201).json(
      formatConversationForUser(conversation, currentUserId, { unreadCount: 0 })
    );
  } catch (error) {
    console.error('Error creating or getting conversation:', error.message);
    return res.status(500).json({
      message: 'Server error while processing conversation',
    });
  }
};

// --- Create Group Conversation ---
// Route: POST /api/conversations/group
// Body: { name, memberIds } - Group name and array of other user IDs (minimum 2 other members)
export const createGroup = async (req, res) => {
  try {
    const { name, memberIds } = req.body || {};
    const currentUserId = req.user._id.toString();

    // 1. Validate group name
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) {
      return res.status(400).json({
        message: 'Group name must be between 1 and 60 characters',
      });
    }

    // 2. Validate memberIds: must have at least 2 valid distinct other members
    if (!Array.isArray(memberIds) || memberIds.length < 2) {
      return res.status(400).json({
        message: 'A group chat requires at least 2 other members',
      });
    }

    const otherIds = Array.from(
      new Set(
        memberIds
          .map((id) => id?.toString())
          .filter((id) => id && id !== currentUserId && mongoose.Types.ObjectId.isValid(id))
      )
    );

    if (otherIds.length < 2) {
      return res.status(400).json({
        message: 'A group chat requires at least 2 other valid members',
      });
    }

    const validOtherUsers = await User.find({ _id: { $in: otherIds } }).select('_id');
    if (validOtherUsers.length < 2) {
      return res.status(400).json({
        message: 'A group chat requires at least 2 existing users',
      });
    }

    const allMemberIds = [...validOtherUsers.map((u) => u._id.toString()), currentUserId];

    // 4. Create the group conversation with creator as admin
    let groupConversation = await Conversation.create({
      isGroup: true,
      name: name.trim(),
      members: allMemberIds,
      admins: [currentUserId],
    });

    // 5. Create initial system message and populate members + lastMessage
    await createSystemMessage(
      groupConversation,
      currentUserId,
      `${req.user.name} created the group`
    );
    await populateConversation(groupConversation);

    const sanitizedGroup = sanitizeConversationForBroadcast(groupConversation);
    const groupPayload = {
      ...sanitizedGroup,
      unreadCount: 0,
      isPinned: false,
      isMuted: false,
      isArchived: false,
    };

    // 6. Real-time notification: emit "newConversation" to every member's personal room EXCEPT creator
    const io = req.app.get('io');
    if (io) {
      const otherMemberIds = allMemberIds.filter((id) => id !== currentUserId);
      emitToUsers(io, otherMemberIds, 'newConversation', groupPayload);
      await syncPresenceForUsers(io, groupConversation.members);
    }

    return res.status(201).json(groupPayload);
  } catch (error) {
    console.error('Error creating group conversation:', error.message);
    return res.status(500).json({
      message: 'Server error while creating group conversation',
    });
  }
};

// --- Get My Conversations ---
// Route: GET /api/conversations
// Returns all conversations where the logged-in user is a member, newest first,
// with calculated unreadCount for each conversation.
export const getMyConversations = async (req, res) => {
  try {
    const currentUserId = req.user._id;

    // 1. Find all conversations containing current user as lean plain objects
    const conversations = await Conversation.find({
      members: currentUserId,
    })
      .populate('members', 'name email avatar lastSeen')
      .populate({
        path: 'lastMessage',
        populate: {
          path: 'sender',
          select: 'name',
        },
      })
      .sort({ updatedAt: -1 })
      .lean();

    // 2. Keep active (non-deleted or re-activated) conversations and prepare single unread aggregation
    const activeConvos = [];
    const matchBranches = [];
    const cutoffByConvo = new Map();

    for (const conversation of conversations) {
      const myDelete = conversation.deletedBy?.find(
        (d) => d.user?.toString() === currentUserId.toString()
      );
      const myClear = conversation.clearedBy?.find(
        (c) => c.user?.toString() === currentUserId.toString()
      );

      if (
        myDelete &&
        (!myClear || new Date(myDelete.deletedAt) >= new Date(myClear.clearedAt)) &&
        (!conversation.lastMessage ||
          new Date(conversation.lastMessage.createdAt) <= new Date(myDelete.deletedAt))
      ) {
        continue;
      }

      const cutoff = getUserMessageCutoff(conversation, currentUserId);
      if (cutoff) {
        cutoffByConvo.set(conversation._id.toString(), cutoff);
      }

      activeConvos.push(conversation);
      matchBranches.push(
        cutoff
          ? { conversationId: conversation._id, createdAt: { $gt: cutoff } }
          : { conversationId: conversation._id }
      );
    }

    // 3. Batch unread counts in a single aggregation query
    const unreadCountsByConvo = new Map();
    if (matchBranches.length > 0) {
      const unreadRows = await Message.aggregate([
        {
          $match: {
            readBy: { $ne: currentUserId },
            isDeleted: { $ne: true },
            $or: matchBranches,
          },
        },
        { $group: { _id: '$conversationId', count: { $sum: 1 } } },
      ]);
      unreadRows.forEach((row) => {
        unreadCountsByConvo.set(row._id.toString(), row.count);
      });
    }

    // 4. Attach unread, pin, mute, and archive flags without exposing internal per-user arrays
    const conversationsWithUnread = activeConvos.map((conversation) => {
      const convoId = conversation._id.toString();
      const cutoff = cutoffByConvo.get(convoId);
      const lastMessage =
        cutoff &&
        conversation.lastMessage &&
        new Date(conversation.lastMessage.createdAt) <= cutoff
          ? null
          : conversation.lastMessage;
      return formatConversationForUser(conversation, currentUserId, {
        lastMessage,
        unreadCount: unreadCountsByConvo.get(convoId) || 0,
      });
    });

    return res.status(200).json(conversationsWithUnread);
  } catch (error) {
    console.error('Error fetching conversations:', error.message);
    return res.status(500).json({
      message: 'Server error while fetching conversations',
    });
  }
};

// Clear a 1-to-1 conversation history for the current user only without updating timestamps
export const clearConversation = async (req, res) => {
  try {
    const myId = req.user._id;
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }
    const conversation = await Conversation.findById(req.params.id);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isMember = conversation.members.some(
      (id) => id.toString() === myId.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'Access denied: You are not a member' });
    }

    if (conversation.isGroup) {
      return res.status(400).json({
        message: 'Only 1-to-1 chats can be cleared',
      });
    }

    const clearedAt = new Date();
    const hasEntry = (conversation.clearedBy || []).some(
      (c) => c.user?.toString() === myId.toString()
    );

    if (hasEntry) {
      await Conversation.updateOne(
        { _id: conversation._id, 'clearedBy.user': myId },
        { $set: { 'clearedBy.$.clearedAt': clearedAt } },
        { timestamps: false }
      );
    } else {
      await Conversation.updateOne(
        { _id: conversation._id },
        { $push: { clearedBy: { user: myId, clearedAt } } },
        { timestamps: false }
      );
    }

    return res.status(200).json({ success: true, clearedAt });
  } catch (error) {
    console.error('Error clearing conversation:', error.message);
    return res.status(500).json({ message: 'Server error while clearing conversation' });
  }
};

// Soft-delete a 1-to-1 or group conversation for the current user only without deleting from the database
export const deleteConversation = async (req, res) => {
  try {
    const myId = req.user._id;
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }
    const conversation = await Conversation.findById(req.params.id);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isMember = conversation.members.some(
      (id) => id.toString() === myId.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'Access denied: You are not a member' });
    }

    const deletedAt = new Date();
    const hasEntry = (conversation.deletedBy || []).some(
      (d) => d.user?.toString() === myId.toString()
    );

    if (hasEntry) {
      await Conversation.updateOne(
        { _id: conversation._id, 'deletedBy.user': myId },
        {
          $set: { 'deletedBy.$.deletedAt': deletedAt },
          $pull: { pinnedBy: myId, archivedBy: myId },
        },
        { timestamps: false }
      );
    } else {
      await Conversation.updateOne(
        { _id: conversation._id },
        {
          $push: { deletedBy: { user: myId, deletedAt } },
          $pull: { pinnedBy: myId, archivedBy: myId },
        },
        { timestamps: false }
      );
    }

    return res.status(200).json({ success: true, deletedAt });
  } catch (error) {
    console.error('Error deleting conversation:', error.message);
    return res.status(500).json({ message: 'Server error while deleting conversation' });
  }
};

// Leave a group conversation
export const leaveGroup = async (req, res) => {
  try {
    const myId = req.user._id;
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }
    const conversation = await Conversation.findById(req.params.id);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isMember = conversation.members.some(
      (id) => id.toString() === myId.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'Access denied: You are not a member' });
    }

    if (!conversation.isGroup) {
      return res.status(400).json({ message: 'Only group conversations can be left' });
    }

    // Remove current user from members, admins, pinnedBy, mutedBy, and archivedBy
    conversation.members = conversation.members.filter(
      (id) => id.toString() !== myId.toString()
    );
    conversation.admins = (conversation.admins || []).filter(
      (id) => id.toString() !== myId.toString()
    );
    conversation.pinnedBy = (conversation.pinnedBy || []).filter(
      (id) => id.toString() !== myId.toString()
    );
    conversation.mutedBy = (conversation.mutedBy || []).filter(
      (id) => id.toString() !== myId.toString()
    );
    conversation.archivedBy = (conversation.archivedBy || []).filter(
      (id) => id.toString() !== myId.toString()
    );
    conversation.markModified('members');
    conversation.markModified('admins');
    conversation.markModified('pinnedBy');
    conversation.markModified('mutedBy');
    conversation.markModified('archivedBy');

    // Clean up empty group or promote first member and notify remaining members
    if (conversation.members.length === 0) {
      await conversation.save();
      await Message.deleteMany({ conversationId: conversation._id });
      await Conversation.findByIdAndDelete(conversation._id);
    } else {
      if (conversation.admins.length === 0) {
        conversation.admins = [conversation.members[0]];
        conversation.markModified('admins');
      }
      const sysMsg = await createSystemMessage(
        conversation,
        myId,
        `${req.user.name} left`
      );
      const freshConvo = await Conversation.findById(conversation._id)
        .populate('members', 'name email avatar lastSeen')
        .populate({ path: 'lastMessage', populate: { path: 'sender', select: 'name' } });
      const convoObj = sanitizeConversationForBroadcast(freshConvo);

      const io = req.app.get('io');
      if (io) {
        const remainingIds = freshConvo.members.map((m) => m._id || m);
        emitToUsers(io, remainingIds, 'conversationUpdated', convoObj);
        emitToUsers(io, remainingIds, 'newMessage', sysMsg);
      }
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error leaving group:', error.message);
    return res.status(500).json({ message: 'Server error while leaving group' });
  }
};

// Rename a group (admin only)
export const renameGroup = async (req, res) => {
  try {
    const conversation = await getAdminGroup(req, res);
    if (!conversation) return;

    const { name } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) {
      return res.status(400).json({ message: 'Group name must be between 1 and 60 characters' });
    }

    conversation.name = name.trim();
    const sysMsg = await createSystemMessage(
      conversation,
      req.user._id,
      `${req.user.name} renamed the group to "${conversation.name}"`
    );
    await populateConversation(conversation);
    const convoObj = sanitizeConversationForBroadcast(conversation);

    const io = req.app.get('io');
    if (io) {
      const allIds = conversation.members.map((m) => m._id || m);
      emitToUsers(io, allIds, 'conversationUpdated', convoObj);
      emitToUsers(io, allIds, 'newMessage', sysMsg);
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error renaming group:', error.message);
    return res.status(500).json({ message: 'Server error while renaming group' });
  }
};

// Add new members to a group (admin only)
export const addMembers = async (req, res) => {
  try {
    const conversation = await getAdminGroup(req, res);
    if (!conversation) return;

    const { memberIds } = req.body;
    if (!Array.isArray(memberIds) || memberIds.length === 0) {
      return res.status(400).json({ message: 'At least one new member is required' });
    }

    const existingSet = new Set(conversation.members.map((id) => id.toString()));
    const oldMemberIds = [...existingSet];
    const candidateIds = Array.from(
      new Set(
        memberIds
          .map((id) => id?.toString())
          .filter((id) => id && mongoose.Types.ObjectId.isValid(id) && !existingSet.has(id))
      )
    );

    if (candidateIds.length === 0) {
      return res.status(400).json({ message: 'At least one new member is required' });
    }

    const newUsers = await User.find({ _id: { $in: candidateIds } }).select('name');
    if (newUsers.length === 0) {
      return res.status(400).json({ message: 'No valid new members found' });
    }

    const newIds = newUsers.map((u) => u._id);
    conversation.members.push(...newIds);

    // Mark existing messages as read and delivered for newly added members
    await Message.updateMany(
      { conversationId: conversation._id },
      { $addToSet: { readBy: { $each: newIds }, deliveredTo: { $each: newIds } } }
    );

    const addedNames = newUsers.map((u) => u.name).join(', ');
    const sysMsg = await createSystemMessage(
      conversation,
      req.user._id,
      `${req.user.name} added ${addedNames}`
    );
    await populateConversation(conversation);
    const convoObj = sanitizeConversationForBroadcast(conversation);

    const io = req.app.get('io');
    if (io) {
      emitToUsers(io, newIds, 'newConversation', {
        ...convoObj,
        unreadCount: 0,
        isPinned: false,
        isMuted: false,
        isArchived: false,
      });
      emitToUsers(io, oldMemberIds, 'conversationUpdated', convoObj);
      emitToUsers(io, oldMemberIds, 'newMessage', sysMsg);
      await syncPresenceForUsers(io, conversation.members);
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error adding members:', error.message);
    return res.status(500).json({ message: 'Server error while adding members' });
  }
};

// Remove a member from a group (admin only)
export const removeMember = async (req, res) => {
  try {
    const conversation = await getAdminGroup(req, res);
    if (!conversation) return;

    const targetUserId = req.params.userId;
    if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(404).json({ message: 'User is not a member of this group' });
    }
    if (targetUserId.toString() === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot remove yourself, leave the group instead' });
    }

    const isTargetMember = conversation.members.some(
      (id) => id.toString() === targetUserId.toString()
    );
    if (!isTargetMember) {
      return res.status(404).json({ message: 'User is not a member of this group' });
    }

    const targetUser = await User.findById(targetUserId).select('name');
    const targetName = targetUser?.name || 'Member';

    conversation.members = conversation.members.filter(
      (id) => id.toString() !== targetUserId.toString()
    );
    conversation.admins = (conversation.admins || []).filter(
      (id) => id.toString() !== targetUserId.toString()
    );
    conversation.pinnedBy = (conversation.pinnedBy || []).filter(
      (id) => id.toString() !== targetUserId.toString()
    );
    conversation.mutedBy = (conversation.mutedBy || []).filter(
      (id) => id.toString() !== targetUserId.toString()
    );
    conversation.archivedBy = (conversation.archivedBy || []).filter(
      (id) => id.toString() !== targetUserId.toString()
    );
    conversation.markModified?.('members');
    conversation.markModified?.('admins');
    conversation.markModified?.('pinnedBy');
    conversation.markModified?.('mutedBy');
    conversation.markModified?.('archivedBy');

    const sysMsg = await createSystemMessage(
      conversation,
      req.user._id,
      `${req.user.name} removed ${targetName}`
    );
    await populateConversation(conversation);
    const convoObj = sanitizeConversationForBroadcast(conversation);

    const io = req.app.get('io');
    if (io) {
      const remainingIds = conversation.members.map((m) => m._id || m);
      emitToUsers(io, remainingIds, 'conversationUpdated', convoObj);
      emitToUsers(io, remainingIds, 'newMessage', sysMsg);
      io.to(targetUserId.toString()).emit('removedFromGroup', {
        conversationId: conversation._id,
      });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error removing member:', error.message);
    return res.status(500).json({ message: 'Server error while removing member' });
  }
};

// Promote a group member to admin (admin only)
export const makeAdmin = async (req, res) => {
  try {
    const conversation = await getAdminGroup(req, res);
    if (!conversation) return;

    const targetUserId = req.params.userId;
    if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
      return res.status(404).json({ message: 'User is not a member of this group' });
    }
    const isTargetMember = conversation.members.some(
      (id) => id.toString() === targetUserId.toString()
    );
    if (!isTargetMember) {
      return res.status(404).json({ message: 'User is not a member of this group' });
    }

    const alreadyAdmin = (conversation.admins || []).some(
      (id) => id.toString() === targetUserId.toString()
    );
    if (alreadyAdmin) {
      return res.status(400).json({ message: 'User is already an admin' });
    }

    conversation.admins.push(targetUserId);
    const targetUser = await User.findById(targetUserId).select('name');
    const targetName = targetUser?.name || 'Member';

    const sysMsg = await createSystemMessage(
      conversation,
      req.user._id,
      `${req.user.name} made ${targetName} an admin`
    );
    await populateConversation(conversation);
    const convoObj = sanitizeConversationForBroadcast(conversation);

    const io = req.app.get('io');
    if (io) {
      const allIds = conversation.members.map((m) => m._id || m);
      emitToUsers(io, allIds, 'conversationUpdated', convoObj);
      emitToUsers(io, allIds, 'newMessage', sysMsg);
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error making admin:', error.message);
    return res.status(500).json({ message: 'Server error while updating admin' });
  }
};

// Pin or unpin a conversation for current user without updating timestamps
export const togglePin = async (req, res) => {
  try {
    const myId = req.user._id;
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }
    const conversation = await Conversation.findById(req.params.id);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isMember = conversation.members.some(
      (id) => id.toString() === myId.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'Access denied: You are not a member' });
    }

    const currentlyPinned = (conversation.pinnedBy || []).some(
      (id) => id.toString() === myId.toString()
    );

    if (currentlyPinned) {
      await Conversation.updateOne(
        { _id: conversation._id },
        { $pull: { pinnedBy: myId } },
        { timestamps: false }
      );
      return res.status(200).json({ success: true, isPinned: false });
    }

    const pinnedCount = await Conversation.countDocuments({ pinnedBy: myId });
    if (pinnedCount >= 3) {
      return res.status(400).json({ message: 'You can pin up to 3 chats' });
    }

    await Conversation.updateOne(
      { _id: conversation._id },
      { $addToSet: { pinnedBy: myId } },
      { timestamps: false }
    );
    return res.status(200).json({ success: true, isPinned: true });
  } catch (error) {
    console.error('Error toggling pin:', error.message);
    return res.status(500).json({ message: 'Server error while toggling pin' });
  }
};

// Mute or unmute a conversation for current user without updating timestamps
export const toggleMute = async (req, res) => {
  try {
    const myId = req.user._id;
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }
    const conversation = await Conversation.findById(req.params.id);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isMember = conversation.members.some(
      (id) => id.toString() === myId.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'Access denied: You are not a member' });
    }

    const currentlyMuted = (conversation.mutedBy || []).some(
      (id) => id.toString() === myId.toString()
    );

    if (currentlyMuted) {
      await Conversation.updateOne(
        { _id: conversation._id },
        { $pull: { mutedBy: myId } },
        { timestamps: false }
      );
      return res.status(200).json({ success: true, isMuted: false });
    }

    await Conversation.updateOne(
      { _id: conversation._id },
      { $addToSet: { mutedBy: myId } },
      { timestamps: false }
    );
    return res.status(200).json({ success: true, isMuted: true });
  } catch (error) {
    console.error('Error toggling mute:', error.message);
    return res.status(500).json({ message: 'Server error while toggling mute' });
  }
};

// Change or remove group avatar (admin only)
export const changeGroupAvatar = async (req, res) => {
  try {
    const conversation = await getAdminGroup(req, res);
    if (!conversation) return;

    const { avatar } = req.body || {};
    if (!isValidAvatar(avatar)) {
      return res.status(400).json({ message: 'Invalid image' });
    }

    conversation.avatar = avatar;
    const text =
      avatar === ''
        ? `${req.user.name} removed the group photo`
        : `${req.user.name} changed the group photo`;
    const sysMsg = await createSystemMessage(conversation, req.user._id, text);
    await populateConversation(conversation);
    const convoObj = sanitizeConversationForBroadcast(conversation);

    const io = req.app.get('io');
    if (io) {
      const allIds = conversation.members.map((m) => m._id || m);
      emitToUsers(io, allIds, 'conversationUpdated', convoObj);
      emitToUsers(io, allIds, 'newMessage', sysMsg);
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error changing group avatar:', error.message);
    return res.status(500).json({ message: 'Server error while updating group photo' });
  }
};

// Change group description (admin only)
export const changeGroupDescription = async (req, res) => {
  try {
    const conversation = await getAdminGroup(req, res);
    if (!conversation) return;

    const trimmed = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    if (trimmed.length > 200) {
      return res.status(400).json({ message: 'Group description must be 200 characters or less' });
    }

    const hadDesc = Boolean(conversation.description);
    if (!trimmed && !hadDesc) {
      return res.status(200).json({ success: true });
    }

    conversation.description = trimmed;
    const sysText = !trimmed
      ? `${req.user.name} removed the group description`
      : !hadDesc
        ? `${req.user.name} added a group description`
        : `${req.user.name} changed the group description`;
    const sysMsg = await createSystemMessage(conversation, req.user._id, sysText);
    await populateConversation(conversation);
    const convoObj = sanitizeConversationForBroadcast(conversation);

    const io = req.app.get('io');
    if (io) {
      const allIds = conversation.members.map((m) => m._id || m);
      emitToUsers(io, allIds, 'conversationUpdated', convoObj);
      emitToUsers(io, allIds, 'newMessage', sysMsg);
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error changing group description:', error.message);
    return res.status(500).json({ message: 'Server error while updating group description' });
  }
};

// Archive or unarchive a conversation for current user without updating timestamps
export const toggleArchive = async (req, res) => {
  try {
    const myId = req.user._id;
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }
    const conversation = await Conversation.findById(req.params.id);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isMember = conversation.members.some(
      (id) => id.toString() === myId.toString()
    );
    if (!isMember) {
      return res.status(403).json({ message: 'Access denied: You are not a member' });
    }

    const currentlyArchived = (conversation.archivedBy || []).some(
      (id) => id.toString() === myId.toString()
    );

    if (currentlyArchived) {
      await Conversation.updateOne(
        { _id: conversation._id },
        { $pull: { archivedBy: myId } },
        { timestamps: false }
      );
      return res.status(200).json({ success: true, isArchived: false });
    }

    await Conversation.updateOne(
      { _id: conversation._id },
      { $addToSet: { archivedBy: myId }, $pull: { pinnedBy: myId } },
      { timestamps: false }
    );
    return res.status(200).json({ success: true, isArchived: true });
  } catch (error) {
    console.error('Error toggling archive:', error.message);
    return res.status(500).json({ message: 'Server error while toggling archive' });
  }
};

// Fetch public keys for all current members of a conversation (requester must be a member)
export const getConversationPublicKeys = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const conversation = await Conversation.findById(id).select('members').lean();
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const myIdStr = req.user._id.toString();
    const isMember = (conversation.members || []).some(
      (memberId) => memberId.toString() === myIdStr
    );
    if (!isMember) {
      return res.status(403).json({ message: 'Access denied: You are not a member' });
    }

    const memberIds = (conversation.members || []).map((m) => m.toString());
    const users = await User.find({ _id: { $in: memberIds } })
      .select('publicKey keyUpdatedAt')
      .lean();

    const byId = new Map((users || []).map((u) => [u._id.toString(), u]));
    const keys = memberIds.map((uid) => {
      const user = byId.get(uid);
      return {
        userId: uid,
        publicKey: user?.publicKey ?? null,
        keyUpdatedAt: user?.keyUpdatedAt ?? null,
      };
    });

    return res.status(200).json(keys);
  } catch (error) {
    console.error('Error fetching conversation public keys:', error.message);
    return res.status(500).json({ message: 'Server error while fetching conversation public keys' });
  }
};
