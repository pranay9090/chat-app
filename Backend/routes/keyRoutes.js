import express from 'express';
import { saveKeyBackup, getKeyBackup } from '../controllers/userController.js';
import { protect } from '../middleware/authMiddleware.js';
import { keyBackupLimiter } from '../middleware/rateLimiters.js';

const router = express.Router();

// Authenticated endpoints for password-derived encrypted private key backup
router.put('/backup', protect, keyBackupLimiter, saveKeyBackup);
router.get('/backup', protect, getKeyBackup);

export default router;
