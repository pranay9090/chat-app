import express from 'express';
import {
  getVapidPublicKey,
  subscribePush,
  unsubscribePush,
  sendTestPush,
} from '../controllers/pushController.js';
import { protect } from '../middleware/authMiddleware.js';
import { pushLimiter } from '../middleware/rateLimiters.js';

const router = express.Router();

router.use(protect, pushLimiter);

router.get('/vapid-public-key', getVapidPublicKey);
router.post('/subscribe', subscribePush);
router.delete('/unsubscribe', unsubscribePush);

if (process.env.NODE_ENV !== 'production') {
  router.post('/test', sendTestPush);
}

export default router;
