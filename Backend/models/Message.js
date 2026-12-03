// Message model
import mongoose from 'mongoose';

// Optional uploaded image or document metadata
const attachmentSchema = new mongoose.Schema(
  {
    url: String,
    publicId: String,
    resourceType: String,
    kind: { type: String, enum: ['image', 'file', 'audio'] },
    name: String,
    size: Number,
    mimeType: String,
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    duration: { type: Number, default: 0 },
    waveform: [Number],
  },
  { _id: false }
);

// Per-recipient wrapped AES-GCM message key for encrypted group messages
const wrappedKeySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    wrappedKey: {
      type: String,
      required: true,
      maxlength: [256, 'Wrapped key is too large'],
    },
    iv: {
      type: String,
      required: true,
      maxlength: [128, 'Invalid wrapped key initialization vector'],
    },
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    // Conversation reference
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
    },

    // Message sender
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    // Message text (empty when message is end-to-end encrypted)
    text: {
      type: String,
      default: '',
      trim: true,
      maxlength: [4000, 'Message cannot exceed 4000 characters'],
    },

    // End-to-end encrypted payload (Base64 AES-GCM ciphertext and 12-byte IV)
    ciphertext: {
      type: String,
      default: null,
      maxlength: [24000, 'Encrypted message is too large'],
    },

    iv: {
      type: String,
      default: null,
      maxlength: [128, 'Invalid initialization vector'],
    },

    isEncrypted: {
      type: Boolean,
      default: false,
    },

    // Per-member wrapped message keys (for encrypted group text messages)
    wrappedKeys: {
      type: [wrappedKeySchema],
      default: [],
    },

    // Optional image or file attachment
    attachment: {
      type: attachmentSchema,
      default: null,
    },

    // Optional reference to the message being replied to
    replyTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },

    // Whether the message has been edited
    edited: {
      type: Boolean,
      default: false,
    },

    // Whether the message has been deleted for everyone
    isDeleted: {
      type: Boolean,
      default: false,
    },

    // Emoji reactions on this message
    reactions: [
      {
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        emoji: String,
      },
    ],

    // Whether the message was forwarded from another chat
    forwarded: {
      type: Boolean,
      default: false,
    },

    // Users who starred this message privately
    starredBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],

    // Whether the message is a system event message
    isSystem: {
      type: Boolean,
      default: false,
    },

    // Users who have read this message
    readBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],

    // Optional client-generated id for duplicate-safe retries
    clientId: {
      type: String,
      default: null,
    },

    // Users who have received this message
    deliveredTo: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
  },
  {
    // Automatically manages createdAt and updatedAt
    timestamps: true,
  }
);

// Indexes for conversation history, unread counts, delivery catch-up, and search
messageSchema.index({ conversationId: 1, createdAt: 1 });
messageSchema.index({ conversationId: 1, readBy: 1, createdAt: -1 });
messageSchema.index({ conversationId: 1, deliveredTo: 1, sender: 1 });
messageSchema.index({ conversationId: 1, isDeleted: 1, isSystem: 1, createdAt: -1 });
messageSchema.index({ conversationId: 1, 'attachment.kind': 1, isDeleted: 1, createdAt: -1 });
messageSchema.index({ sender: 1, clientId: 1 });
messageSchema.index({ starredBy: 1 });
messageSchema.index({ text: 'text' });

const Message = mongoose.model('Message', messageSchema);

export default Message;
