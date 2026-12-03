// ============================================================================
// User Model
// Defines schema and structure for users in the database
// ============================================================================

import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    // Full name of the user
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
    },

    // User email (must be unique and converted to lowercase)
    email: {  
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
    },

    // User phone number (must be unique)
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      unique: true,
      trim: true,
    },

    // Hashed password
    password: {
      type: String,
      required: [true, 'Password is required'],
    },

    // Avatar image URL (default is empty string)
    avatar: {
      type: String,
      default: '',
    },

    // Short user bio shown on profile
    about: {
      type: String,
      default: 'Hey there! I am using Chat App',
      maxlength: 140,
    },

    // Users blocked by this account in 1-to-1 chats
    blockedUsers: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],

    // Last time user went offline
    lastSeen: {
      type: Date,
      default: null,
    },

    // E2EE public key (ECDH P-256 JWK, nullable for legacy accounts)
    publicKey: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    // Timestamp when E2EE public key was last updated
    keyUpdatedAt: {
      type: Date,
      default: null,
    },

    // Password-derived (PBKDF2 + HKDF + AES-GCM) encrypted private key backup fields
    // Server never sees the raw password, derived encKey, or plaintext private key
    encryptedPrivateKey: {
      type: String,
      default: null,
    },

    keySalt: {
      type: String,
      default: null,
    },

    keyIv: {
      type: String,
      default: null,
    },

    // Incremented on password change to invalidate older JWTs across devices
    tokenVersion: {
      type: Number,
      default: 0,
    },
  },
  {
    // Automatically creates and manages createdAt and updatedAt fields
    timestamps: true,
  }
);

const User = mongoose.model('User', userSchema);

export default User;
