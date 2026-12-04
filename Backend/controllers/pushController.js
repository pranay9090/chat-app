import net from 'net';
import PushSubscription from '../models/PushSubscription.js';
import { isPushEnabled, sendPushToUser } from '../utils/pushService.js';

export const ALLOWED_ENDPOINT_HOSTS = [
  'fcm.googleapis.com',
  '*.push.services.mozilla.com',
  '*.notify.windows.com',
  'web.push.apple.com',
  '*.push.apple.com',
];

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

const isAllowedEndpointHost = (hostname) => {
  return ALLOWED_ENDPOINT_HOSTS.some((pattern) => {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1);
      return hostname.endsWith(suffix) && hostname.length > suffix.length;
    }
    return hostname === pattern;
  });
};

const parseAndValidateEndpoint = (endpoint) => {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048) {
    return null;
  }

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') {
    return null;
  }

  const authority = endpoint.slice('https://'.length).split(/[/?#]/)[0];
  if (url.username || url.password || authority.includes('@')) {
    return null;
  }

  const hostname = url.hostname.toLowerCase();
  const bareHost = hostname.replace(/^\[|\]$/g, '');
  if (!bareHost || net.isIP(bareHost) !== 0) {
    return null;
  }

  if (bareHost === 'localhost' || bareHost.endsWith('.localhost')) {
    return null;
  }

  if (!isAllowedEndpointHost(bareHost)) {
    return null;
  }

  return { endpoint, hostname: bareHost };
};

const validateSubscriptionBody = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }

  const parsedEndpoint = parseAndValidateEndpoint(body.endpoint);
  if (!parsedEndpoint) {
    return null;
  }

  const { keys } = body;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    return null;
  }

  const { p256dh, auth } = keys;
  if (
    typeof p256dh !== 'string' ||
    p256dh.length < 16 ||
    p256dh.length > 256 ||
    !BASE64URL_RE.test(p256dh)
  ) {
    return null;
  }

  if (
    typeof auth !== 'string' ||
    auth.length < 8 ||
    auth.length > 128 ||
    !BASE64URL_RE.test(auth)
  ) {
    return null;
  }

  return {
    endpoint: parsedEndpoint.endpoint,
    hostname: parsedEndpoint.hostname,
    keys: { p256dh, auth },
  };
};

export const getVapidPublicKey = async (req, res) => {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  if (!publicKey) {
    return res.status(500).json({ message: 'Push notifications are not configured' });
  }
  return res.status(200).json({ publicKey });
};

export const subscribePush = async (req, res) => {
  try {
    const validated = validateSubscriptionBody(req.body);
    if (!validated) {
      return res.status(400).json({ message: 'Invalid push subscription' });
    }

    const userAgent =
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].slice(0, 512)
        : '';

    await PushSubscription.findOneAndUpdate(
      { endpoint: validated.endpoint },
      {
        $set: {
          user: req.user._id,
          keys: validated.keys,
          userAgent,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    console.log('[Push] subscribed', req.user._id.toString(), validated.hostname);
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('[Push] subscribe failed:', error.name);
    return res.status(500).json({ message: 'Failed to save push subscription' });
  }
};

export const unsubscribePush = async (req, res) => {
  try {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048) {
      return res.status(400).json({ message: 'Invalid push endpoint' });
    }

    await PushSubscription.deleteOne({ endpoint, user: req.user._id });
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('[Push] unsubscribe failed:', error.name);
    return res.status(500).json({ message: 'Failed to remove push subscription' });
  }
};

const TEST_PUSH_PAYLOAD = {
  title: 'Echō Chat',
  body: 'Test notification',
};

export const clampDelaySeconds = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(30, Math.trunc(value)));
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Math.max(0, Math.min(30, Math.trunc(Number(value))));
  }
  return 0;
};

export const sendTestPush = async (req, res) => {
  try {
    if (process.env.NODE_ENV === 'production') {
      return res.status(404).json({ message: 'API route not found' });
    }
    if (!isPushEnabled()) {
      return res.status(503).json({ message: 'Push notifications are disabled' });
    }

    const delaySeconds = clampDelaySeconds(req.body?.delaySeconds);

    if (delaySeconds > 0) {
      const subscriptions = await PushSubscription.find({ user: req.user._id });
      if (!Array.isArray(subscriptions) || subscriptions.length === 0) {
        return res.status(404).json({ message: 'No push subscriptions found' });
      }

      const userId = req.user._id;
      const timer = setTimeout(() => {
        sendPushToUser(userId, TEST_PUSH_PAYLOAD).catch(() => {});
      }, delaySeconds * 1000);
      timer.unref?.();

      return res.status(200).json({ scheduled: true });
    }

    const results = await sendPushToUser(req.user._id, TEST_PUSH_PAYLOAD);
    if (results.length === 0) {
      return res.status(404).json({ message: 'No push subscriptions found' });
    }

    return res.status(200).json({ results });
  } catch (error) {
    console.error('[Push] test send failed:', error.name);
    return res.status(500).json({ message: 'Failed to send test push notification' });
  }
};
