import { setVapidDetails, sendNotification as defaultSendNotification } from 'web-push';
import PushSubscription from '../models/PushSubscription.js';
import User from '../models/User.js';

let pushEnabled = false;
let sendNotificationFn = defaultSendNotification;

export const setPushSender = (fn) => {
  sendNotificationFn = typeof fn === 'function' ? fn : defaultSendNotification;
};

export const initPushService = ({ silent = false } = {}) => {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;

  if (!publicKey || !privateKey || !subject) {
    pushEnabled = false;
    if (!silent) {
      console.warn('[Push] Missing VAPID environment variables');
      console.log('Web Push DISABLED');
    }
    return false;
  }

  try {
    setVapidDetails(subject, publicKey, privateKey);
    pushEnabled = true;
    if (!silent) {
      console.log('Web Push ENABLED');
    }
    return true;
  } catch {
    pushEnabled = false;
    if (!silent) {
      console.warn('[Push] Invalid VAPID configuration');
      console.log('Web Push DISABLED');
    }
    return false;
  }
};

initPushService();

export const isPushEnabled = () => pushEnabled;

const getEndpointHost = (endpoint) => {
  try {
    return new URL(endpoint).hostname.toLowerCase();
  } catch {
    return 'unknown';
  }
};

export const sendPushToSubscription = async (subscriptionDoc, payload) => {
  try {
    if (!pushEnabled) {
      return { ok: false, statusCode: 503 };
    }

    const subscription = {
      endpoint: subscriptionDoc?.endpoint,
      keys: {
        p256dh: subscriptionDoc?.keys?.p256dh,
        auth: subscriptionDoc?.keys?.auth,
      },
    };

    const response = await sendNotificationFn(
      subscription,
      JSON.stringify(payload),
      {
        TTL: 3600,
        urgency: 'high',
      }
    );

    return {
      ok: true,
      statusCode: typeof response?.statusCode === 'number' ? response.statusCode : 201,
    };
  } catch (error) {
    const statusCode = typeof error?.statusCode === 'number' ? error.statusCode : 0;

    if (statusCode === 404 || statusCode === 410) {
      try {
        if (subscriptionDoc?._id) {
          await PushSubscription.deleteOne({ _id: subscriptionDoc._id });
        } else if (subscriptionDoc?.endpoint) {
          await PushSubscription.deleteOne({ endpoint: subscriptionDoc.endpoint });
        }
      } catch {
        // Ignore cleanup errors so this helper never throws
      }
    }

    return { ok: false, statusCode };
  }
};

export const sendPushToUser = async (userId, payload) => {
  if (!pushEnabled) {
    return [];
  }

  const subscriptions = await PushSubscription.find({ user: userId });
  if (!Array.isArray(subscriptions) || subscriptions.length === 0) {
    return [];
  }

  const settled = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      const result = await sendPushToSubscription(sub, payload);
      return {
        host: getEndpointHost(sub.endpoint),
        ok: result.ok,
        statusCode: result.statusCode,
      };
    })
  );

  return settled.map((entry, idx) =>
    entry.status === 'fulfilled'
      ? entry.value
      : {
          host: getEndpointHost(subscriptions[idx]?.endpoint),
          ok: false,
          statusCode: 0,
        }
  );
};

const selectUserBlockedList = async (id) => {
  const query = User.findById(id);
  const userDoc = query && typeof query.select === 'function'
    ? await query.select('blockedUsers')
    : await query;
  return new Set(
    (userDoc?.blockedUsers || []).map((entry) => entry?.toString()).filter(Boolean)
  );
};

export const sendMessagePushNotifications = async ({ senderId, conversation, senderName }) => {
  try {
    if (!pushEnabled || !conversation?._id) {
      return { recipients: 0, sent: 0, failed: 0 };
    }

    const senderIdStr = senderId?.toString();
    const mutedSet = new Set(
      (conversation.mutedBy || []).map((id) => id?.toString()).filter(Boolean)
    );

    let recipients = (conversation.members || [])
      .map((member) => (member?._id || member)?.toString())
      .filter((id) => id && id !== senderIdStr && !mutedSet.has(id));

    if (!conversation.isGroup && recipients.length > 0) {
      const senderBlocked = await selectUserBlockedList(senderIdStr);
      const allowed = [];
      for (const recipientId of recipients) {
        if (senderBlocked.has(recipientId)) continue;
        const recipientBlocked = await selectUserBlockedList(recipientId);
        if (recipientBlocked.has(senderIdStr)) continue;
        allowed.push(recipientId);
      }
      recipients = allowed;
    }

    if (recipients.length === 0) {
      return { recipients: 0, sent: 0, failed: 0 };
    }

    const conversationId = conversation._id.toString();
    const title = conversation.isGroup
      ? conversation.name || 'Group'
      : senderName || 'Echō Chat';

    const payload = {
      title,
      body: 'New message',
      conversationId,
      tag: `chat-${conversationId}`,
    };

    const settled = await Promise.allSettled(
      recipients.map((recipientId) => sendPushToUser(recipientId, payload))
    );

    let sent = 0;
    let failed = 0;
    for (const entry of settled) {
      if (entry.status === 'fulfilled' && Array.isArray(entry.value)) {
        for (const item of entry.value) {
          if (item?.ok) {
            sent += 1;
          } else {
            failed += 1;
          }
        }
      } else {
        failed += 1;
      }
    }

    console.log(`push: recipients=${recipients.length}, sent=${sent}, failed=${failed}`);
    return { recipients: recipients.length, sent, failed };
  } catch {
    return { recipients: 0, sent: 0, failed: 0 };
  }
};
