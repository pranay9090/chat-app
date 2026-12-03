// ============================================================================
// User Controller
// Handles fetching user lists for chatting
// ============================================================================

import mongoose from 'mongoose';
import User from '../models/User.js';
import Conversation from '../models/Conversation.js';
import { isValidAvatar } from '../utils/avatarCheck.js';
import { getRelatedUserIds } from '../utils/presenceHelpers.js';
import { escapeRegex } from '../utils/regexHelpers.js';
import { validatePublicJwk } from '../utils/keyValidation.js';

// --- Get All Users ---
// Route: GET /api/users
// Returns all users EXCEPT the currently logged-in user, newest first.
// If ?search=text is provided, filters by name or email (case-insensitive).
export const getAllUsers = async (req, res) => {
  try {
    const { search } = req.query;

    // Filter to exclude current logged-in user (from protect middleware)
    const query = {
      _id: { $ne: req.user._id },
    };

    // If search term is present, perform case-insensitive regex search
    if (typeof search === 'string' && search.trim() !== '') {
      const searchRegex = new RegExp(escapeRegex(search.trim()), "i");
      query.$or = [
        { name: searchRegex },
        { email: searchRegex },
      ];
    }

    // Fetch public directory fields only (no password, phone, or lastSeen)
    const users = await User.find(query)
      .select('name email avatar')
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();

    return res.status(200).json(users);
  } catch (error) {
    console.error('Error fetching users:', error.message);
    return res.status(500).json({
      message: 'Server error while fetching users',
    });
  }
};

// Get a contact's profile by id (restricted to self or shared conversation members)
export const getUserById = async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(targetId)) {
      return res.status(404).json({ message: 'User not found' });
    }

    const isSelf = targetId.toString() === req.user._id.toString();
    if (!isSelf) {
      const sharedConversation = await Conversation.exists({
        members: { $all: [req.user._id, targetId] },
      });
      if (!sharedConversation) {
        return res.status(403).json({ message: 'Access denied' });
      }
    }

    const user = await User.findById(targetId)
      .select('name email phone avatar lastSeen about')
      .lean();
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    return res.status(200).json(user);
  } catch (error) {
    console.error('Error fetching user:', error.message);
    return res.status(500).json({ message: 'Server error while fetching user' });
  }
};

// Update logged-in user's display name
export const updateMyName = async (req, res) => {
  try {
    const trimmed = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!trimmed || trimmed.length > 40) {
      return res.status(400).json({ message: 'Name must be between 1 and 40 characters' });
    }

    req.user.name = trimmed;
    await req.user.save();

    const io = req.app.get('io');
    if (io) {
      const sockets = await io.in(req.user._id.toString()).fetchSockets();
      sockets.forEach((s) => {
        s.userName = req.user.name;
      });
      const relatedIds = await getRelatedUserIds(req.user._id);
      const payload = {
        userId: req.user._id,
        name: req.user.name,
        avatar: req.user.avatar,
      };
      relatedIds.forEach((id) => io.to(id).emit('userUpdated', payload));
    }

    return res.status(200).json(req.user);
  } catch (error) {
    console.error('Error updating name:', error.message);
    return res.status(500).json({ message: 'Server error while updating name' });
  }
};

// Update logged-in user's avatar photo
export const updateMyAvatar = async (req, res) => {
  try {
    const { avatar } = req.body || {};
    if (!isValidAvatar(avatar)) {
      return res.status(400).json({ message: 'Invalid image' });
    }

    req.user.avatar = avatar;
    await req.user.save();

    const io = req.app.get('io');
    if (io) {
      const sockets = await io.in(req.user._id.toString()).fetchSockets();
      sockets.forEach((s) => {
        s.userName = req.user.name;
      });
      const relatedIds = await getRelatedUserIds(req.user._id);
      const payload = {
        userId: req.user._id,
        name: req.user.name,
        avatar: req.user.avatar,
      };
      relatedIds.forEach((id) => io.to(id).emit('userUpdated', payload));
    }

    return res.status(200).json(req.user);
  } catch (error) {
    console.error('Error updating avatar:', error.message);
    return res.status(500).json({ message: 'Server error while updating avatar' });
  }
};

// Update logged-in user's about bio
export const updateMyAbout = async (req, res) => {
  try {
    const trimmed = typeof req.body?.about === 'string' ? req.body.about.trim() : '';
    if (trimmed.length > 140) {
      return res.status(400).json({ message: 'About is too long' });
    }

    req.user.about = trimmed || 'Hey there! I am using Chat App';
    await req.user.save();

    return res.status(200).json(req.user);
  } catch (error) {
    console.error('Error updating about:', error.message);
    return res.status(500).json({ message: 'Server error while updating about' });
  }
};

// Block another user in 1-to-1 chats
export const blockUser = async (req, res) => {
  try {
    const targetId = req.params.id;
    const myId = req.user._id;

    if (!mongoose.Types.ObjectId.isValid(targetId)) {
      return res.status(404).json({ message: 'User not found' });
    }
    if (targetId.toString() === myId.toString()) {
      return res.status(400).json({ message: 'Cannot block yourself' });
    }

    const targetUser = await User.findById(targetId).select('_id').lean();
    if (!targetUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    await User.updateOne({ _id: myId }, { $addToSet: { blockedUsers: targetId } });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error blocking user:', error.message);
    return res.status(500).json({ message: 'Server error while blocking user' });
  }
};

// Unblock a user
export const unblockUser = async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(targetId)) {
      return res.status(404).json({ message: 'User not found' });
    }

    await User.updateOne({ _id: req.user._id }, { $pull: { blockedUsers: targetId } });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error unblocking user:', error.message);
    return res.status(500).json({ message: 'Server error while unblocking user' });
  }
};

// List users blocked by the current user
export const getBlockedUsers = async (req, res) => {
  try {
    const me = await User.findById(req.user._id)
      .populate('blockedUsers', 'name email avatar')
      .lean();
    return res.status(200).json(me?.blockedUsers || []);
  } catch (error) {
    console.error('Error fetching blocked users:', error.message);
    return res.status(500).json({ message: 'Server error while fetching blocked users' });
  }
};

// Save or update the authenticated user's E2EE public key
export const updateMyPublicKey = async (req, res) => {
  try {
    const validation = validatePublicJwk(req.body?.publicKey);
    if (!validation.valid) {
      return res.status(400).json({ message: validation.message });
    }

    req.user.publicKey = validation.sanitized;
    req.user.keyUpdatedAt = new Date();
    await req.user.save();

    return res.status(200).json({
      userId: req.user._id,
      publicKey: req.user.publicKey,
      keyUpdatedAt: req.user.keyUpdatedAt,
    });
  } catch (error) {
    console.error('Error updating public key:', error.message);
    return res.status(500).json({ message: 'Server error while updating public key' });
  }
};

// Fetch another user's E2EE public key by userId
export const getUserPublicKey = async (req, res) => {
  try {
    const targetId = req.params.userId;
    if (!mongoose.Types.ObjectId.isValid(targetId)) {
      return res.status(404).json({ message: 'User not found' });
    }

    const user = await User.findById(targetId)
      .select('publicKey keyUpdatedAt')
      .lean();
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.status(200).json({
      userId: user._id,
      publicKey: user.publicKey ?? null,
      keyUpdatedAt: user.keyUpdatedAt ?? null,
    });
  } catch (error) {
    console.error('Error fetching user public key:', error.message);
    return res.status(500).json({ message: 'Server error while fetching public key' });
  }
};

// Save the authenticated user's password-derived (PBKDF2 + HKDF + AES-GCM) encrypted private key backup
export const saveKeyBackup = async (req, res) => {
  try {
    const { encryptedPrivateKey, keySalt, keyIv } = req.body || {};

    if (
      typeof encryptedPrivateKey !== 'string' ||
      !encryptedPrivateKey.trim() ||
      typeof keySalt !== 'string' ||
      !keySalt.trim() ||
      typeof keyIv !== 'string' ||
      !keyIv.trim()
    ) {
      return res.status(400).json({
        message: 'encryptedPrivateKey, keySalt, and keyIv are required',
      });
    }

    req.user.encryptedPrivateKey = encryptedPrivateKey.trim();
    req.user.keySalt = keySalt.trim();
    req.user.keyIv = keyIv.trim();
    await req.user.save();

    return res.status(200).json({
      message: 'Key backup saved successfully',
    });
  } catch (error) {
    console.error('Error saving key backup:', error.message);
    return res.status(500).json({ message: 'Server error while saving key backup' });
  }
};

// Fetch the authenticated user's password-derived encrypted private key backup
export const getKeyBackup = async (req, res) => {
  try {
    const { encryptedPrivateKey, keySalt, keyIv } = req.user;

    if (!encryptedPrivateKey || !keySalt || !keyIv) {
      return res.status(404).json({ message: 'Key backup not found' });
    }

    return res.status(200).json({
      encryptedPrivateKey,
      keySalt,
      keyIv,
    });
  } catch (error) {
    console.error('Error fetching key backup:', error.message);
    return res.status(500).json({ message: 'Server error while fetching key backup' });
  }
};
