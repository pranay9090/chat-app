import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidAvatar } from '../utils/avatarCheck.js';
import { escapeRegex } from '../utils/regexHelpers.js';

test('isValidAvatar accepts empty string and raster data URLs under limit', () => {
  assert.equal(isValidAvatar(''), true);
  assert.equal(isValidAvatar('data:image/jpeg;base64,abc123'), true);
  assert.equal(isValidAvatar('data:image/png;base64,abc123'), true);
  assert.equal(isValidAvatar('data:image/webp;base64,abc123'), true);
});

test('isValidAvatar rejects SVGs, non-strings, and oversized strings', () => {
  assert.equal(isValidAvatar('data:image/svg+xml;base64,abc123'), false);
  assert.equal(isValidAvatar('https://example.com/photo.png'), false);
  assert.equal(isValidAvatar(null), false);
  assert.equal(isValidAvatar(`data:image/jpeg;base64,${'a'.repeat(100000)}`), false);
});

test('escapeRegex escapes special regex characters safely', () => {
  assert.equal(escapeRegex('hello (world)? [1]+.*$'), 'hello \\(world\\)\\? \\[1\\]\\+\\.\\*\\$');
  const matcher = new RegExp(escapeRegex('a+b(c)'), 'i');
  assert.equal(matcher.test('test A+B(C) match'), true);
});
