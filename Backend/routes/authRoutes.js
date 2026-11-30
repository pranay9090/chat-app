// ============================================================================
// Auth Routes
// Endpoints for authentication and user profile
// ============================================================================

import express from 'express';
import { register, login, getMe, changePassword } from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';
import { loginLimiter, registerLimiter, passwordLimiter } from '../middleware/rateLimiters.js';

const router = express.Router();

// Public routes: user registration and login (rate-limited)
router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);

// Protected route: get current logged in user details and update password
router.get('/me', protect, getMe);
router.put('/password', protect, passwordLimiter, changePassword);

export default router;
