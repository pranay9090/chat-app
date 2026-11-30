import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Message from '../models/Message.js';
import Conversation from '../models/Conversation.js';
import User from '../models/User.js';
import { getRelatedUserIds, emitScopedOnlineUsers } from '../utils/presenceHelpers.js';
import { getCloudinary } from '../config/cloudinary.js';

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
    .select('members')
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

const initSocket = (io) => {
  // verify JWT token and ensure user still exists when connecting
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) {
        return next(new Error('No token provided'));
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id).select('name');
      if (!user) {
        return next(new Error('User not found'));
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

        const { conversationId, text, replyTo, attachment, clientId } = data || {};
        const cleanText = typeof text === 'string' ? text.trim() : '';
        const cleanClientId =
          typeof clientId === 'string' && clientId.trim()
            ? clientId.trim().slice(0, 60)
            : null;

        // Validate optional uploaded attachment metadata strictly
        let cleanAttachment = null;
        if (attachment !== undefined && attachment !== null) {
          const cloudPrefix = `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/`;
          const rawName = typeof attachment.name === 'string' ? attachment.name.trim() : '';
          const isValid =
            typeof attachment === 'object' &&
            typeof attachment.url === 'string' &&
            attachment.url.startsWith(cloudPrefix) &&
            (attachment.kind === 'image' || attachment.kind === 'file') &&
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
                  : 'raw',
            kind: attachment.kind,
            name: rawName,
            size: attachment.size,
            mimeType: typeof attachment.mimeType === 'string' ? attachment.mimeType : '',
            width: Number(attachment.width) || 0,
            height: Number(attachment.height) || 0,
          };
        }

        if (!conversationId || (!cleanText && !cleanAttachment)) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: 'Message cannot be empty' });
          }
          return;
        }
        if (cleanText.length > 4000) {
          if (typeof callback === 'function') {
            return callback({ success: false, message: 'Message is too long (max 4000 characters)' });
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
          .select('members isGroup')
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

        // Block check for 1-to-1 chats
        if (!conversation.isGroup) {
          const otherId = conversation.members.find((id) => id.toString() !== userId);
          if (otherId) {
            const me = await User.findById(userId).select('blockedUsers');
            const other = await User.findById(otherId).select('blockedUsers');
            if (me && me.blockedUsers.some((id) => id.toString() === otherId.toString())) {
              if (typeof callback === 'function') {
                return callback({ success: false, message: 'You blocked this user. Unblock to send messages.' });
              }
              return;
            }
            if (other && other.blockedUsers.some((id) => id.toString() === userId)) {
              if (typeof callback === 'function') {
                return callback({ success: false, message: "You can't send messages to this user." });
              }
              return;
            }
          }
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
              select: 'text sender isDeleted attachment',
              populate: { path: 'sender', select: 'name' },
            })
            .lean();
          if (existingMessage) {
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

        // save the message (sender has read and delivered it to themselves)
        const newMessage = await Message.create({
          conversationId,
          sender: userId,
          text: cleanText,
          attachment: cleanAttachment,
          replyTo: validReplyTo,
          clientId: cleanClientId,
          readBy: [userId],
          deliveredTo: [userId],
        });

        await Conversation.updateOne(
          { _id: conversationId },
          { $set: { lastMessage: newMessage._id } }
        );

        const populatedMessage = await Message.findById(newMessage._id)
          .populate('sender', 'name')
          .populate({
            path: 'replyTo',
            select: 'text sender isDeleted attachment',
            populate: { path: 'sender', select: 'name' },
          })
          .lean();

        // send to other members; only add to deliveredTo when recipient confirms
        for (const memberId of conversation.members) {
          const memberIdString = memberId.toString();
          if (memberIdString === userId) continue;

          io.to(memberIdString)
            .timeout(5000)
            .emit('newMessage', populatedMessage, async (err) => {
              if (!err) {
                await Message.updateOne(
                  { _id: newMessage._id },
                  { $addToSet: { deliveredTo: memberIdString } }
                );
                io.to(userId).emit('messageDelivered', {
                  messageId: newMessage._id,
                  conversationId,
                  userId: memberIdString,
                });
              }
            });
        }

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

    // typing indicator
    socket.on('typing', async (data) => {
      try {
        if (isRateLimited(socket, 'typing', 20, 10)) return;
        const { conversationId } = data || {};
        if (!conversationId || !mongoose.Types.ObjectId.isValid(conversationId)) return;
        const conversation = await Conversation.findById(conversationId)
          .select('members')
          .lean();
        if (!conversation) return;
        const isMember = conversation.members.some((id) => id.toString() === userId);
        if (!isMember) return;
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
          .select('members')
          .lean();
        if (!conversation) return;
        const isMember = conversation.members.some((id) => id.toString() === userId);
        if (!isMember) return;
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
        message.reactions = [];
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
            await getCloudinary().uploader.destroy(attachment.publicId, {
              resource_type: attachment.resourceType || (attachment.kind === 'image' ? 'image' : 'raw'),
            });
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
