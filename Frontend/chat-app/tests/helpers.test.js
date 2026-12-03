import test from 'node:test';
import assert from 'node:assert/strict';
import { getAvatarTone } from '../src/utils/avatarHelpers.js';
import { getDraft, setDraft, clearDrafts } from '../src/utils/draftStore.js';
import {
  getOtherMember,
  getChatName,
  isAdmin,
  isDifferentDay,
  searchDecryptedMessages,
  getMessageDeliveryState,
} from '../src/utils/chatHelpers.js';
import { hasValidToken } from '../src/utils/authHelpers.js';
import { EMOJI_CATEGORIES } from '../src/utils/emojiList.js';
import { resolveTheme } from '../src/utils/themeHelpers.js';
import {
  validateFile,
  formatFileSize,
  getFileLabel,
  getAttachmentPreview,
  MAX_SIZE,
} from '../src/utils/fileHelpers.js';

// Minimal in-memory localStorage mock for Node tests
const createStorageMock = () => {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
};

const makeJwt = (payloadObj) => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${header}.${payload}.signature`;
};

test('getAvatarTone returns consistent token pairs for a given seed', () => {
  const toneA = getAvatarTone('user-123');
  const toneB = getAvatarTone('user-123');
  assert.deepEqual(toneA, toneB);
  assert.match(toneA.bg, /^var\(--avatar-.*-bg\)$/);
  assert.match(toneA.fg, /^var\(--avatar-.*-fg\)$/);
});

test('draftStore saves, deletes when empty, and clears all drafts', () => {
  clearDrafts();
  setDraft('c1', 'hello');
  assert.equal(getDraft('c1'), 'hello');
  setDraft('c1', '');
  assert.equal(getDraft('c1'), '');
  setDraft('c2', 'draft two');
  clearDrafts();
  assert.equal(getDraft('c2'), '');
});

test('chatHelpers resolve names, other member, admins, and calendar days', () => {
  const direct = {
    isGroup: false,
    members: [
      { _id: 'u1', name: 'Alice' },
      { _id: 'u2', name: 'Bob' },
    ],
  };
  assert.equal(getOtherMember(direct, 'u1')?.name, 'Bob');
  assert.equal(getChatName(direct, 'u1'), 'Bob');

  const group = {
    isGroup: true,
    name: 'Team',
    members: [{ _id: 'u1' }, { _id: 'u2' }],
    admins: ['u1'],
  };
  assert.equal(getChatName(group, 'u2'), 'Team');
  assert.equal(isAdmin(group, 'u1'), true);
  assert.equal(isAdmin(group, 'u2'), false);
  assert.equal(isDifferentDay('2026-11-25T10:00:00Z', '2026-11-26T10:00:00Z'), true);
});

test('hasValidToken validates JWT expiration and clears invalid tokens', () => {
  globalThis.localStorage = createStorageMock();

  const futureToken = makeJwt({ id: 'u1', exp: Math.floor(Date.now() / 1000) + 3600 });
  localStorage.setItem('token', futureToken);
  assert.equal(hasValidToken(), true);

  const expiredToken = makeJwt({ id: 'u1', exp: Math.floor(Date.now() / 1000) - 60 });
  localStorage.setItem('token', expiredToken);
  localStorage.setItem('user', '{"name":"Alice"}');
  assert.equal(hasValidToken(), false);
  assert.equal(localStorage.getItem('token'), null);
  assert.equal(localStorage.getItem('user'), null);

  localStorage.setItem('token', 'not-a-jwt');
  assert.equal(hasValidToken(), false);
  assert.equal(localStorage.getItem('token'), null);
});

test('EMOJI_CATEGORIES provides searchable categories and resolveTheme resolves dark/light', () => {
  assert.equal(EMOJI_CATEGORIES.length >= 4, true);
  assert.equal(resolveTheme('light'), 'light');
  assert.equal(resolveTheme('dark'), 'dark');
  assert.equal(resolveTheme('system'), 'dark');
});

test('fileHelpers validate type/size, format size, label extensions, and build previews', () => {
  assert.equal(validateFile({ type: 'image/png', size: 1024 }), '');
  assert.equal(validateFile({ type: 'IMAGE/PNG; charset=utf-8', size: 1024 }), '');
  assert.equal(validateFile({ type: 'audio/webm;codecs=opus', size: 2048 }), '');
  assert.equal(validateFile({ type: 'audio/ogg;codecs=opus', size: 2048 }), '');
  assert.equal(validateFile({ type: 'application/x-msdownload', size: 100 }), 'File type not supported');
  assert.equal(validateFile({ type: 'application/pdf', size: MAX_SIZE + 1 }), 'File is too large (max 10 MB)');

  assert.equal(formatFileSize(532 * 1024), '532 KB');
  assert.equal(formatFileSize(Math.round(2.4 * 1024 * 1024)), '2.4 MB');

  assert.deepEqual(getFileLabel('report.pdf'), { label: 'PDF', color: '#A8605F' });
  assert.deepEqual(getFileLabel('slides.pptx'), { label: 'PPTX', color: '#A8785F' });

  assert.equal(getAttachmentPreview({ attachment: { kind: 'image' }, text: '' }), '📷 Photo');
  assert.equal(getAttachmentPreview({ attachment: { kind: 'image' }, text: 'Look!' }), '📷 Look!');
  assert.equal(
    getAttachmentPreview({ attachment: { kind: 'file', name: 'notes.pdf' }, text: 'Here' }),
    '📄 notes.pdf'
  );
  assert.equal(getAttachmentPreview({ isEncrypted: true, text: '' }), '🔒 Encrypted message');
});

test('searchDecryptedMessages searches case-insensitively newest-first and skips empty/failed entries', () => {
  const list = [
    { _id: '1', text: 'First secret note', isEncrypted: true },
    { _id: '2', text: '', isEncrypted: true },
    { _id: '3', text: 'Unable to decrypt secret', decryptionFailed: true },
    { _id: '4', text: 'Second SECRET message', isEncrypted: true },
  ];
  const results = searchDecryptedMessages(list, 'secret');
  assert.deepEqual(
    results.map((m) => m._id),
    ['4', '1']
  );
  assert.deepEqual(searchDecryptedMessages(list, 's'), []);
});

test('getMessageDeliveryState ignores former/removed members in group readBy and deliveredTo ticks', () => {
  const groupConvo = {
    _id: 'grp-1',
    isGroup: true,
    members: [{ _id: 'alice' }, { _id: 'bob' }, { _id: 'carol' }],
  };

  // Carol hasn't read/received yet, even though removed member "dave" is still in readBy/deliveredTo
  const partialMsg = {
    readBy: ['alice', 'bob', 'dave'],
    deliveredTo: ['alice', 'bob', 'dave'],
  };
  assert.deepEqual(getMessageDeliveryState(partialMsg, groupConvo), {
    isReadByAll: false,
    isDeliveredToAll: false,
  });

  // Once all current members (alice, bob, carol) are present, ticks become true
  const completeMsg = {
    readBy: ['alice', 'bob', 'carol', 'dave'],
    deliveredTo: ['alice', 'bob', 'carol', 'dave'],
  };
  assert.deepEqual(getMessageDeliveryState(completeMsg, groupConvo), {
    isReadByAll: true,
    isDeliveredToAll: true,
  });
});
