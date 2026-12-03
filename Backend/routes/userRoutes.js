// ============================================================================
// User Routes
// Endpoints for discovering and listing registered users
// ============================================================================

import express from 'express';
import {
  getAllUsers,
  getUserById,
  updateMyName,
  updateMyAvatar,
  updateMyAbout,
  updateMyPublicKey,
  getUserPublicKey,
  blockUser,
  unblockUser,
  getBlockedUsers,
} from '../controllers/userController.js';
import { protect } from '../middleware/authMiddleware.js';
import { publicKeyLimiter, userSearchLimiter } from '../middleware/rateLimiters.js';

const router = express.Router();

// GET /api/users (Protected with JWT middleware, rate-limited)
router.get('/', protect, userSearchLimiter, getAllUsers);

// Profile update, E2EE public key, block list, and lookup routes
router.put('/me', protect, updateMyName);
router.put('/me/avatar', protect, updateMyAvatar);
router.put('/me/about', protect, updateMyAbout);
router.put('/public-key', protect, publicKeyLimiter, updateMyPublicKey);
router.get('/blocked', protect, getBlockedUsers);
router.get('/:userId/public-key', protect, getUserPublicKey);
router.post('/:id/block', protect, blockUser);
router.delete('/:id/block', protect, unblockUser);
router.get('/:id', protect, getUserById);

export default router;
