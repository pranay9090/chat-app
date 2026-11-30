// Message routes
import express from 'express';
import {
  getMessages,
  searchMessages,
  getMedia,
  getStarredMessages,
} from '../controllers/messageController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

// Starred messages across all user conversations (before /:conversationId)
router.get('/starred', protect, getStarredMessages);

// Search and shared media routes inside a conversation
router.get('/:conversationId/search', protect, searchMessages);
router.get('/:conversationId/media', protect, getMedia);

// GET /api/messages/:conversationId
router.get('/:conversationId', protect, getMessages);

export default router;
