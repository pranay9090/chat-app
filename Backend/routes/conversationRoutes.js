// ============================================================================
// Conversation Routes
// Endpoints for starting 1-to-1 chats, group chats, and listing conversations
// ============================================================================

import express from 'express';
import {
  createOrGetConversation,
  createGroup,
  getMyConversations,
  clearConversation,
  deleteConversation,
  leaveGroup,
  renameGroup,
  addMembers,
  removeMember,
  makeAdmin,
  togglePin,
  toggleMute,
  toggleArchive,
  changeGroupAvatar,
  changeGroupDescription,
  getConversationPublicKeys,
} from '../controllers/conversationController.js';
import { protect } from '../middleware/authMiddleware.js';
import { createGroupLimiter } from '../middleware/rateLimiters.js';

const router = express.Router();

// Protected route to create a group chat (placed before root POST, rate-limited)
router.post('/group', protect, createGroupLimiter, createGroup);

// Protected routes for 1-to-1 conversations and fetching user conversations
router.post('/', protect, createOrGetConversation);
router.get('/', protect, getMyConversations);

// Group admin, public-key, and user pin/mute routes (placed before generic /:id routes)
router.get('/:id/public-keys', protect, getConversationPublicKeys);
router.put('/:id/pin', protect, togglePin);
router.put('/:id/mute', protect, toggleMute);
router.put('/:id/archive', protect, toggleArchive);
router.put('/:id/avatar', protect, changeGroupAvatar);
router.put('/:id/description', protect, changeGroupDescription);
router.put('/:id/rename', protect, renameGroup);
router.put('/:id/members', protect, addMembers);
router.delete('/:id/members/:userId', protect, removeMember);
router.put('/:id/admins/:userId', protect, makeAdmin);

// Protected routes to clear, soft-delete a chat for current user, or leave a group
router.put('/:id/clear', protect, clearConversation);
router.put('/:id/delete', protect, deleteConversation);
router.put('/:id/leave', protect, leaveGroup);

export default router;
