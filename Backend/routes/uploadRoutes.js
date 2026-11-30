import express from 'express';
import { uploadFile } from '../controllers/uploadController.js';
import { protect } from '../middleware/authMiddleware.js';
import { uploadLimiter } from '../middleware/rateLimiters.js';
import { handleUpload } from '../middleware/uploadMiddleware.js';

const router = express.Router();

// POST /api/upload
router.post('/', protect, uploadLimiter, handleUpload, uploadFile);

export default router;
