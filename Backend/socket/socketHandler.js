import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Message from '../models/Message.js';
import Conversation from '../models/Conversation.js';
import User from '../models/User.js';
import { getRelatedUserIds, emitScopedOnlineUsers } from '../utils/presenceHelpers.js';
import { getCloudinary } from '../config/cloudinary.js';
import { validateSendMessagePayload } from '../utils/messageValidation.js';
import { sendMessagePushNotifications } from '../utils/pushService.js';

// userId -> number of open tabs
const onlineUsers = {};

// allow only "limit" calls of an event per "seconds" for one socket
const isRateLimited = (socket, eventName, limit, seconds) => {
  const now = Date.now();
  if (!socket.rateData) socket.rateData = {};
  const recent = (socket.rateData[eventName] || []).filter((time) => now - time < seconds * 1000);
  recent.push(now);
  socket.rateData[eventName] = recent;
  return recent.length > limit;
};

// Verify message exists and user is a member of its conversation
const getMessageAndConversation = async (messageId, userId) => {
  if (!messageId || !mongoose.Types.ObjectId.isValid(messageId)) {
    return { error: 'Invalid message ID' };
  }
  const message = await Message.findById(messageId);
  if (!message) {
    return { error: 'Message not found' };
  }
  const conversation = await Conversation.findById(message.conversationId)
    .select('members isGroup')
    .lean();
  if (!conversation) {
    return { error: 'Conversation not found' };
  }
  const isMember = conversation.members.some((id) => id.toString() === userId);
  if (!isMember) {
    return { error: 'You are not a member' };
  }
  return { message, conversation };
};

// return error text if a 1-to-1 chat is blocked in either direction, otherwise empty string
const getBlockError = async (userId, conversation) => {
  if (conversation.isGroup) return '';
  const otherId = conversation.members.find((id) => id.toString() !== userId);
  if (!otherId) return '';
  const me = await User.findById(userId).select('blockedUsers');
  const other = await User.findById(otherId).select('blockedUsers');
  if (me && me.blockedUsers.some((id) => id.toString() === otherId.toString())) {
    return 'You blocked this user. Unblock to send messages.';
  }
  if (other && other.blockedUsers.some((id) => id.toString() === userId)) {
    return 'You have been blocked by this user.';
  }
  return '';
};

// Broadcast current scoped onlineUsers and lastSeen for newly linked conversation peers
export const syncPresenceForUsers = async (io, membersOrIds) => {
  if (!io || !Array.isArray(membersOrIds) || membersOrIds.length === 0) return;
  try {
    const memberIds = Array.from(
      new Set(membersOrIds.map((m) => (m?._id || m)?.toString()).filter(Boolean))
    );
    if (memberIds.length === 0) return;

    await emitScopedOnlineUsers(io, memberIds, onlineUsers);

    const onlineTargets = memberIds.filter((id) => Boolean(onlineUsers[id]));
    if (onlineTargets.length === 0) return;

    membersOrIds.forEach((member) => {
      const peerId = (member?._id || member)?.toString();
      if (!peerId || onlineUsers[peerId] || !member?.lastSeen) return;
      onlineTargets.forEach((targetId) => {
        if (targetId !== peerId) {
          io.to(targetId).emit('userLastSeen', { userId: peerId, lastSeen: member.lastSeen });
        }
      });
    });
  } catch (error) {
    console.log('syncPresenceForUsers error:', error.message);
  }
};

// save a message, update lastMessage/archives, and deliver to other members
export const createAndDeliverMessage = async (io, userId, conversation, data) => {
  const isEncrypted = Boolean(data.isEncrypted);
  const newMessage = await Message.create({
    conversationId: conversation._id,
    sender: userId,
    text: isEncrypted ? '' : data.text || '',
    ciphertext: isEncrypted ? data.ciphertext : null,
    iv: isEncrypted ? data.iv : null,
    isEncrypted,
    wrappedKeys: isEncrypted && Array.isArray(data.wrappedKeys) ? data.wrappedKeys : [],
    attachment: data.attachment || null,
    replyTo: data.replyTo || null,
    clientId: data.clientId || null,
    forwarded: Boolean(data.forwarded),
    readBy: [userId],
    deliveredTo: [userId],
  });

  // unarchive chat for other members unless they muted it
  const mutedSet = new Set((conversation.mutedBy || []).map((id) => id.toString()));
  const unarchiveIds = (conversation.archivedBy || []).filter(
    (id) => id.toString() !== userId && !mutedSet.has(id.toString())
  );
  const updateOps = { $set: { lastMessage: newMessage._id } };
  if (unarchiveIds.length > 0) {
    updateOps.$pull = { archivedBy: { $in: unarchiveIds } };
  }
  await Conversation.updateOne({ _id: conversation._id }, updateOps);

  const populatedMessage = await Message.findById(newMessage._id)
    .populate('sender', 'name')
    .populate({
      path: 'replyTo',
      select: 'text sender isDeleted attachment ciphertext iv isEncrypted wrappedKeys',
      populate: { path: 'sender', select: 'name' },
    })
    .lean();

  if (populatedMessage) {
    delete populatedMessage.starredBy;
    populatedMessage.isStarred = false;
  }

  for (const memberId of conversation.members) {
    const memberIdString = memberId.toString();
    if (memberIdString === userId) continue;

    io.to(memberIdString)
      .timeout(5000)
      .emit('newMessage', populatedMessage, async (_err, responses) => {
        if (Array.isArray(responses) && responses.length > 0) {
          await Message.updateOne(
            { _id: newMessage._id },
            { $addToSet: { deliveredTo: memberIdString } }
          );
          io.to(userId).emit('messageDelivered', {
            messageId: newMessage._id,
            conversationId: conversation._id,
            userId: memberIdString,
          });
        }
      });
  }

  if (!data?.isSystem && !populatedMessage?.isSystem) {
    void sendMessagePushNotifications({
      senderId: userId,
      conversation,
      senderName: populatedMessage?.sender?.name,
    }).catch(() => {});
  }

  return populatedMessage;
};

const initSocket = (io) => {
  // verify JWT token and ensure user still exists when connecting
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) {
        return next(new Error('No token provided'));
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id).select('name tokenVersion');
      if (!user || (decoded.tv ?? 0) !== (user.tokenVersion ?? 0)) {
        return next(new Error('Invalid token'));
      }
      socket.userId = user._id.toString();
      socket.userName = user.name;
      next();
    } catch (error) {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', async (socket) => {
    const userId = socket.userId;
    console.log('User Connected', userId);

    // private room for this user
    socket.join(userId);

    const isFirstConnection = !onlineUsers[userId];
    onlineUsers[userId] = (onlineUsers[userId] || 0) + 1;

    try {
      const targets = isFirstConnection ? await getRelatedUserIds(userId) : [userId];
      await emitScopedOnlineUsers(io, targets, onlineUsers);
    } catch (error) {
      console.log('presence broadcast error:', error.message);
    }

    // delivered catch-up for offline messages in one batched updateMany
    const markPendingAsDelivered = async () => {
      try {
        const myConversations = await Conversation.find({ members: userId })
          .select('_id')
          .lean();
        const conversationIds = myConversations.map((c) => c._id);
        if (conversationIds.length === 0) return;

        const pending = await Message.find({
          conversationId: { $in: conversationIds },
          sender: { $ne: userId },
          deliveredTo: { $ne: userId },
        })
          .select('_id conversationId sender')
          .lean();

        if (pending.length === 0) return;

        await Message.updateMany(
          { _id: { $in: pending.map((m) => m._id) } },
          { $addToSet: { deliveredTo: userId } }
        );

        for (const message of pending) {
          io.to(message.sender.toString()).emit('messageDelivered', {
            messageId: message._id,
            conversationId: message.conversationId,
            userId,
          });
        }
      } catch (error) {
        console.log('delivered catch-up error:', error.message);
      }
    };
    markPendingAsDelivered();

    // send a message (works for 1-to-1 and groups)
    socket.on('sendMessage', async (data, callback) => {
      try {
        if (isRateLimited(socket, 'sendMessage', 10, 10)) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: 'You are sending messages too fast' });
          }
          return;
        }

        const {
          conversationId,
          text,
          replyTo,
          attachment,
          clientId,
          ciphertext,
          iv,
          isEncrypted,
          wrappedKeys,
        } = data || {};
        const cleanClientId =
          typeof clientId === 'string' && clientId.trim()
            ? clientId.trim().slice(0, 60)
            : null;

        // Validate optional uploaded attachment metadata strictly
        let cleanAttachment = null;
        if (attachment !== undefined && attachment !== null) {
          const cloudPrefix = `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/`;
          const rawName = typeof attachment.name === 'string' ? attachment.name.trim() : '';
          const isAllowedKind =
            attachment.kind === 'image' ||
            attachment.kind === 'file' ||
            attachment.kind === 'audio';
          const isValidAudio =
            attachment.kind !== 'audio' ||
            (typeof attachment.duration === 'number' &&
              Number.isFinite(attachment.duration) &&
              attachment.duration >= 1 &&
              attachment.duration <= 300 &&
              Array.isArray(attachment.waveform) &&
              attachment.waveform.length <= 60 &&
              attachment.waveform.every(
                (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
              ));

          const isValid =
            typeof attachment === 'object' &&
            typeof attachment.url === 'string' &&
            attachment.url.startsWith(cloudPrefix) &&
            isAllowedKind &&
            isValidAudio &&
            typeof attachment.publicId === 'string' &&
            attachment.publicId.trim().length > 0 &&
            rawName.length > 0 &&
            rawName.length <= 120 &&
            typeof attachment.size === 'number' &&
            Number.isFinite(attachment.size) &&
            attachment.size >= 0 &&
            attachment.size <= 10 * 1024 * 1024;

          if (!isValid) {
            if (typeof callback === 'function') {
              return callback({ success: false, message: 'Invalid attachment' });
            }
            return;
          }

          cleanAttachment = {
            url: attachment.url,
            publicId: attachment.publicId.trim(),
            resourceType:
              typeof attachment.resourceType === 'string' && attachment.resourceType
                ? attachment.resourceType
                : attachment.kind === 'image'
                  ? 'image'
                  : attachment.kind === 'audio'
                    ? 'video'
                    : 'raw',
            kind: attachment.kind,
            name: rawName,
            size: attachment.size,
            mimeType: typeof attachment.mimeType === 'string' ? attachment.mimeType : '',
            width: Number(attachment.width) || 0,
            height: Number(attachment.height) || 0,
            duration: attachment.kind === 'audio' ? attachment.duration : 0,
            waveform: attachment.kind === 'audio' ? [...attachment.waveform] : [],
          };
        }

        if (!conversationId) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: 'Message cannot be empty' });
          }
          return;
        }
        if (!mongoose.Types.ObjectId.isValid(conversationId)) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: 'Conversation not found' });
          }
          return;
        }

        const conversation = await Conversation.findById(conversationId)
          .select('members isGroup name archivedBy mutedBy')
          .lean();
        if (!conversation) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: 'Conversation not found' });
          }
          return;
        }
        const isMember = conversation.members.some((id) => id.toString() === userId);
        if (!isMember) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: 'You are not a member' });
          }
          return;
        }

        const payloadCheck = validateSendMessagePayload({
          text,
          hasAttachment: Boolean(cleanAttachment),
          ciphertext,
          iv,
          isEncrypted: isEncrypted === true,
          wrappedKeys,
          isGroup: Boolean(conversation.isGroup),
          memberIds: conversation.members,
        });
        if (!payloadCheck.valid) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: payloadCheck.message });
          }
          return;
        }

        const blockError = await getBlockError(userId, conversation);
        if (blockError) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: blockError });
          }
          return;
        }

        // Return existing message on retry when clientId already succeeded
        if (cleanClientId) {
          const existingMessage = await Message.findOne({
            sender: userId,
            clientId: cleanClientId,
          })
            .populate('sender', 'name')
            .populate({
              path: 'replyTo',
              select: 'text sender isDeleted attachment ciphertext iv isEncrypted wrappedKeys',
              populate: { path: 'sender', select: 'name' },
            })
            .lean();
          if (existingMessage) {
            delete existingMessage.starredBy;
            existingMessage.isStarred = false;
            if (typeof callback === 'function') {
              callback({ success: true, message: existingMessage });
            }
            return;
          }
        }

        // Validate optional replyTo belongs to this conversation
        let validReplyTo = null;
        if (replyTo && mongoose.Types.ObjectId.isValid(replyTo)) {
          const repliedMsg = await Message.findById(replyTo).select('conversationId').lean();
          if (repliedMsg && repliedMsg.conversationId.toString() === conversationId.toString()) {
            validReplyTo = repliedMsg._id;
          }
        }

        const populatedMessage = await createAndDeliverMessage(io, userId, conversation, {
          text: payloadCheck.text,
          ciphertext: payloadCheck.ciphertext,
          iv: payloadCheck.iv,
          isEncrypted: payloadCheck.isEncrypted,
          wrappedKeys: payloadCheck.wrappedKeys,
          attachment: cleanAttachment,
          replyTo: validReplyTo,
          clientId: cleanClientId,
          forwarded: false,
        });

        if (typeof callback === 'function') {
          callback({ success: true, message: populatedMessage });
        }
      } catch (error) {
        console.log('sendMessage error:', error.message);
        if (typeof callback === 'function') {
          callback({ success: false, message: 'Server error' });
        }
      }
    });

    // forward an existing message to 1-5 chats (supports per-target E2EE payloads)
    socket.on('forwardMessage', async (data, callback) => {
      try {
        if (isRateLimited(socket, 'forwardMessage', 5, 10)) {
          return callback?.({ success: false, message: 'You are forwarding too fast' });
        }
        const { messageId } = data || {};
        const rawTargets = Array.isArray(data?.targets)
          ? data.targets
          : Array.isArray(data?.conversationIds)
            ? data.conversationIds.map((id) => ({ conversationId: id }))
            : null;

        if (!rawTargets || rawTargets.length < 1 || rawTargets.length > 5) {
          return callback?.({ success: false, message: 'Choose 1 to 5 chats' });
        }

        const seenIds = new Set();
        const targetEntries = [];
        for (const item of rawTargets) {
          if (!item || typeof item !== 'object') {
            return callback?.({ success: false, message: 'Choose 1 to 5 chats' });
          }
          const cid = item.conversationId?.toString?.().trim() || '';
          if (!cid || !mongoose.Types.ObjectId.isValid(cid) || seenIds.has(cid)) {
            return callback?.({ success: false, message: 'Choose 1 to 5 chats' });
          }
          seenIds.add(cid);
          targetEntries.push({
            conversationId: cid,
            text: item.text,
            ciphertext: item.ciphertext,
            iv: item.iv,
            isEncrypted: item.isEncrypted === true,
            wrappedKeys: item.wrappedKeys,
          });
        }

        if (!messageId || !mongoose.Types.ObjectId.isValid(messageId)) {
          return callback?.({ success: false, message: "You can't forward this message" });
        }
        const original = await Message.findById(messageId).lean();
        if (!original || original.isDeleted || original.isSystem) {
          return callback?.({ success: false, message: "You can't forward this message" });
        }
        const sourceConvo = await Conversation.findById(original.conversationId)
          .select('members')
          .lean();
        if (!sourceConvo || !sourceConvo.members.some((id) => id.toString() === userId)) {
          return callback?.({ success: false, message: "You can't forward this message" });
        }

        const hasAttachment = Boolean(original.attachment);
        const results = [];
        for (const entry of targetEntries) {
          const targetId = entry.conversationId;
          try {
            const targetConvo = await Conversation.findById(targetId)
              .select('members isGroup name archivedBy mutedBy')
              .lean();
            if (!targetConvo || !targetConvo.members.some((id) => id.toString() === userId)) {
              results.push({ conversationId: targetId, success: false, message: 'Not a member of this chat' });
              continue;
            }
            const blockError = await getBlockError(userId, targetConvo);
            if (blockError) {
              results.push({ conversationId: targetId, success: false, message: blockError });
              continue;
            }

            let payloadCheck;
            if (original.isEncrypted && !hasAttachment) {
              payloadCheck = validateSendMessagePayload({
                text: entry.text,
                hasAttachment: false,
                ciphertext: entry.ciphertext,
                iv: entry.iv,
                isEncrypted: entry.isEncrypted,
                wrappedKeys: entry.wrappedKeys,
                isGroup: Boolean(targetConvo.isGroup),
                memberIds: targetConvo.members,
              });
            } else if (!hasAttachment && entry.isEncrypted) {
              payloadCheck = validateSendMessagePayload({
                text: entry.text,
                hasAttachment: false,
                ciphertext: entry.ciphertext,
                iv: entry.iv,
                isEncrypted: true,
                wrappedKeys: entry.wrappedKeys,
                isGroup: Boolean(targetConvo.isGroup),
                memberIds: targetConvo.members,
              });
            } else {
              payloadCheck = validateSendMessagePayload({
                text: original.text || '',
                hasAttachment,
                isEncrypted: false,
                isGroup: Boolean(targetConvo.isGroup),
                memberIds: targetConvo.members,
              });
            }

            if (!payloadCheck.valid) {
              results.push({
                conversationId: targetId,
                success: false,
                message: payloadCheck.message,
              });
              continue;
            }

            const forwardedMessage = await createAndDeliverMessage(io, userId, targetConvo, {
              text: payloadCheck.text,
              ciphertext: payloadCheck.ciphertext,
              iv: payloadCheck.iv,
              isEncrypted: payloadCheck.isEncrypted,
              wrappedKeys: payloadCheck.wrappedKeys,
              attachment: original.attachment || null,
              forwarded: true,
            });
            results.push({ conversationId: targetId, success: true, message: forwardedMessage });
          } catch (err) {
            results.push({ conversationId: targetId, success: false, message: err.message || 'Forward failed' });
          }
        }

        callback?.({ success: true, results });
      } catch (error) {
        console.log('forwardMessage error:', error.message);
        callback?.({ success: false, message: 'Server error' });
      }
    });

    // typing indicator
    socket.on('typing', async (data) => {
      try {
        if (isRateLimited(socket, 'typing', 20, 10)) return;
        const { conversationId } = data || {};
        if (!conversationId || !mongoose.Types.ObjectId.isValid(conversationId)) return;
        const conversation = await Conversation.findById(conversationId)
          .select('members isGroup')
          .lean();
        if (!conversation) return;
        const isMember = conversation.members.some((id) => id.toString() === userId);
        if (!isMember) return;
        const blockError = await getBlockError(userId, conversation);
        if (blockError) return;
        conversation.members.forEach((memberId) => {
          if (memberId.toString() !== userId) {
            io.to(memberId.toString()).emit('typing', {
              conversationId,
              name: socket.userName || 'Someone',
            });
          }
        });
      } catch (error) {
        console.log('typing error:', error.message);
      }
    });

    // stop typing indicator
    socket.on('stopTyping', async (data) => {
      try {
        if (isRateLimited(socket, 'stopTyping', 20, 10)) return;
        const { conversationId } = data || {};
        if (!conversationId || !mongoose.Types.ObjectId.isValid(conversationId)) return;
        const conversation = await Conversation.findById(conversationId)
          .select('members isGroup')
          .lean();
        if (!conversation) return;
        const isMember = conversation.members.some((id) => id.toString() === userId);
        if (!isMember) return;
        const blockError = await getBlockError(userId, conversation);
        if (blockError) return;
        conversation.members.forEach((memberId) => {
          if (memberId.toString() !== userId) {
            io.to(memberId.toString()).emit('stopTyping', { conversationId });
          }
        });
      } catch (error) {
        console.log('stopTyping error:', error.message);
      }
    });

    // read receipts
    socket.on('markAsRead', async (data) => {
      try {
        if (isRateLimited(socket, 'markAsRead', 20, 10)) return;
        const { conversationId } = data || {};
        if (!conversationId || !mongoose.Types.ObjectId.isValid(conversationId)) return;
        const conversation = await Conversation.findById(conversationId)
          .select('members')
          .lean();
        if (!conversation) return;
        const isMember = conversation.members.some((id) => id.toString() === userId);
        if (!isMember) return;

        const result = await Message.updateMany(
          { conversationId, readBy: { $ne: userId } },
          { $addToSet: { readBy: userId } }
        );

        if (result.modifiedCount > 0) {
          conversation.members.forEach((memberId) => {
            if (memberId.toString() !== userId) {
              io.to(memberId.toString()).emit('messagesRead', {
                conversationId,
                userId,
              });
            }
          });
        }
      } catch (error) {
        console.log('markAsRead error:', error.message);
      }
    });

    // edit a message within 15 minutes
    socket.on('editMessage', async (data, callback) => {
      try {
        if (isRateLimited(socket, 'editMessage', 20, 10)) {
          return callback?.({ success: false, message: 'You are editing messages too fast' });
        }
        const { messageId, text } = data || {};
        const { message, conversation, error } = await getMessageAndConversation(messageId, userId);
        if (error) {
          return callback?.({ success: false, message: error });
        }

        if (message.isSystem) {
          return callback?.({ success: false, message: 'Not allowed' });
        }

        if (message.sender.toString() !== userId) {
          return callback?.({ success: false, message: 'Only the sender can edit this message' });
        }

        if (message.isDeleted) {
          return callback?.({ success: false, message: 'Deleted messages cannot be edited' });
        }

        if (message.attachment) {
          return callback?.({ success: false, message: 'Messages with files cannot be edited' });
        }

        if (message.isEncrypted) {
          return callback?.({ success: false, message: 'Encrypted messages cannot be edited' });
        }

        if (Date.now() - new Date(message.createdAt).getTime() > 15 * 60 * 1000) {
          return callback?.({ success: false, message: 'You can only edit within 15 minutes' });
        }

        if (typeof text !== 'string' || !text.trim()) {
          return callback?.({ success: false, message: 'Message cannot be empty' });
        }
        if (text.trim().length > 4000) {
          return callback?.({ success: false, message: 'Message cannot exceed 4000 characters' });
        }

        message.text = text.trim();
        message.edited = true;
        await message.save();

        conversation.members.forEach((memberId) => {
          io.to(memberId.toString()).emit('messageEdited', {
            messageId: message._id,
            conversationId: message.conversationId,
            text: message.text,
          });
        });

        callback?.({ success: true });
      } catch (error) {
        console.log('editMessage error:', error.message);
        callback?.({ success: false, message: 'Server error' });
      }
    });

    // delete a message for everyone
    socket.on('deleteMessage', async (data, callback) => {
      try {
        if (isRateLimited(socket, 'deleteMessage', 20, 10)) {
          return callback?.({ success: false, message: 'You are deleting messages too fast' });
        }
        const { messageId } = data || {};
        const { message, conversation, error } = await getMessageAndConversation(messageId, userId);
        if (error) {
          return callback?.({ success: false, message: error });
        }

        if (message.isSystem) {
          return callback?.({ success: false, message: 'Not allowed' });
        }

        if (message.sender.toString() !== userId) {
          return callback?.({ success: false, message: 'Only the sender can delete this message' });
        }

        const attachment = message.attachment;
        message.isDeleted = true;
        message.text = '';
        message.ciphertext = null;
        message.iv = null;
        message.isEncrypted = false;
        message.wrappedKeys = [];
        message.reactions = [];
        message.starredBy = [];
        message.attachment = null;
        await message.save();

        conversation.members.forEach((memberId) => {
          io.to(memberId.toString()).emit('messageDeleted', {
            messageId: message._id,
            conversationId: message.conversationId,
          });
        });

        if (attachment?.publicId) {
          try {
            // only delete from Cloudinary when no forwarded copy still references this asset
            const remainingCount = await Message.countDocuments({
              'attachment.publicId': attachment.publicId,
            });
            if (remainingCount === 0) {
              await getCloudinary().uploader.destroy(attachment.publicId, {
                resource_type: attachment.resourceType || (attachment.kind === 'image' ? 'image' : 'raw'),
              });
            }
          } catch (error) {
            console.log('cloudinary delete error:', error.message);
          }
        }

        callback?.({ success: true });
      } catch (error) {
        console.log('deleteMessage error:', error.message);
        callback?.({ success: false, message: 'Server error' });
      }
    });

    // toggle or replace emoji reaction on a message
    socket.on('reactToMessage', async (data, callback) => {
      try {
        if (isRateLimited(socket, 'reactToMessage', 20, 10)) {
          return callback?.({ success: false, message: 'You are reacting too fast' });
        }
        const { messageId, emoji } = data || {};
        const { message, conversation, error } = await getMessageAndConversation(messageId, userId);
        if (error) {
          return callback?.({ success: false, message: error });
        }

        const blockError = await getBlockError(userId, conversation);
        if (blockError) {
          return callback?.({ success: false, message: blockError });
        }

        if (message.isSystem) {
          return callback?.({ success: false, message: 'Not allowed' });
        }

        if (message.isDeleted) {
          return callback?.({ success: false, message: 'Cannot react to a deleted message' });
        }

        if (typeof emoji !== 'string' || !emoji.trim() || emoji.length > 16) {
          return callback?.({ success: false, message: 'Invalid emoji' });
        }

        const existingIndex = message.reactions.findIndex(
          (r) => r.user.toString() === userId
        );

        if (existingIndex !== -1) {
          if (message.reactions[existingIndex].emoji === emoji) {
            message.reactions.splice(existingIndex, 1);
          } else {
            message.reactions[existingIndex].emoji = emoji;
          }
        } else {
          message.reactions.push({ user: userId, emoji });
        }

        await message.save();

        conversation.members.forEach((memberId) => {
          io.to(memberId.toString()).emit('messageReacted', {
            messageId: message._id,
            conversationId: message.conversationId,
            reactions: message.reactions,
          });
        });

        callback?.({ success: true });
      } catch (error) {
        console.log('reactToMessage error:', error.message);
        callback?.({ success: false, message: 'Server error' });
      }
    });

    // toggle private star on a message for the current user
    socket.on('starMessage', async (data, callback) => {
      try {
        if (isRateLimited(socket, 'starMessage', 20, 10)) {
          return callback?.({ success: false, message: 'Too many requests' });
        }
        const { messageId } = data || {};
        if (!messageId || !mongoose.Types.ObjectId.isValid(messageId)) {
          return callback?.({ success: false, message: 'Message not found' });
        }
        const { message, error } = await getMessageAndConversation(messageId, userId);
        if (error) {
          return callback?.({ success: false, message: error });
        }
        if (message.isDeleted || message.isSystem) {
          return callback?.({ success: false, message: 'Cannot star this message' });
        }

        const alreadyStarred = (message.starredBy || []).some((id) => id.toString() === userId);
        if (alreadyStarred) {
          await Message.updateOne({ _id: message._id }, { $pull: { starredBy: userId } });
        } else {
          await Message.updateOne({ _id: message._id }, { $addToSet: { starredBy: userId } });
        }
        const isStarred = !alreadyStarred;

        // emit only to this user's tabs
        io.to(userId).emit('messageStarred', {
          messageId: message._id,
          conversationId: message.conversationId,
          isStarred,
        });

        callback?.({ success: true, isStarred });
      } catch (error) {
        console.log('starMessage error:', error.message);
        callback?.({ success: false, message: 'Server error' });
      }
    });

    // handle disconnect
    socket.on('disconnect', async () => {
      console.log('User Disconnected', userId);

      onlineUsers[userId] = Math.max((onlineUsers[userId] || 1) - 1, 0);
      try {
        const relatedIds = await getRelatedUserIds(userId);
        if (onlineUsers[userId] === 0) {
          delete onlineUsers[userId];
          const lastSeen = new Date();
          await User.findByIdAndUpdate(userId, { lastSeen });
          relatedIds.forEach((id) => {
            if (id !== userId) {
              io.to(id).emit('userLastSeen', { userId, lastSeen });
            }
          });
        }
        await emitScopedOnlineUsers(io, relatedIds, onlineUsers);
      } catch (error) {
        console.log('disconnect presence error:', error.message);
      }
    });
  });
};

export default initSocket;
