// Message routes
import express from 'express';
import { getMessages, searchMessages, getMedia } from '../controllers/messageController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

// Search and shared media routes inside a conversation
router.get('/:conversationId/search', protect, searchMessages);
router.get('/:conversationId/media', protect, getMedia);

// GET /api/messages/:conversationId
router.get('/:conversationId', protect, getMessages);

export default router;
