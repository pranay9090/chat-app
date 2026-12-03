// ============================================================================
// Auth Controller
// Handles user registration, login, and profile fetching
// ============================================================================

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { validatePublicJwk } from '../utils/keyValidation.js';

const MAX_ENCRYPTED_KEY_LENGTH = 4096;
const MAX_KEY_SALT_LENGTH = 512;
const MAX_KEY_IV_LENGTH = 256;
const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;

const isNonEmptyString = (val) => typeof val === 'string' && val.trim().length > 0;
const isValidPasswordLength = (val) =>
  typeof val === 'string' && val.length >= MIN_PASSWORD_LENGTH && val.length <= MAX_PASSWORD_LENGTH;

// Validate optional key backup triplet (all three required together when any is supplied)
const parseKeyBackupInput = ({ encryptedPrivateKey, keySalt, keyIv } = {}) => {
  const hasAny =
    encryptedPrivateKey !== undefined || keySalt !== undefined || keyIv !== undefined;
  if (!hasAny) {
    return { provided: false, valid: true, data: null };
  }

  if (
    !isNonEmptyString(encryptedPrivateKey) ||
    !isNonEmptyString(keySalt) ||
    !isNonEmptyString(keyIv)
  ) {
    return {
      provided: true,
      valid: false,
      message: 'encryptedPrivateKey, keySalt, and keyIv are required together',
    };
  }

  const cleanCipher = encryptedPrivateKey.trim();
  const cleanSalt = keySalt.trim();
  const cleanIv = keyIv.trim();

  if (
    cleanCipher.length > MAX_ENCRYPTED_KEY_LENGTH ||
    cleanSalt.length > MAX_KEY_SALT_LENGTH ||
    cleanIv.length > MAX_KEY_IV_LENGTH
  ) {
    return {
      provided: true,
      valid: false,
      message: 'Key backup fields exceed maximum allowed length',
    };
  }

  return {
    provided: true,
    valid: true,
    data: {
      encryptedPrivateKey: cleanCipher,
      keySalt: cleanSalt,
      keyIv: cleanIv,
    },
  };
};

// --- Helper Function ---
// Generates a JSON Web Token (JWT) valid for 7 days bound to user's tokenVersion
const generateToken = (userId, tokenVersion = 0) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is missing from your .env file');
  }
  return jwt.sign({ id: userId, tv: tokenVersion ?? 0 }, process.env.JWT_SECRET, {
    expiresIn: '7d',
  });
};

// --- Register Controller ---
// Route: POST /api/auth/register
export const register = async (req, res) => {
  let createdUserId = null;
  try {
    const {
      name,
      email,
      phone,
      password,
      publicKey,
      encryptedPrivateKey,
      keySalt,
      keyIv,
    } = req.body || {};

    // 1. Validate required field types and format
    if (
      typeof name !== 'string' ||
      typeof email !== 'string' ||
      typeof phone !== 'string' ||
      typeof password !== 'string'
    ) {
      return res.status(400).json({
        message: 'Please provide all fields: name, email, phone, and password',
      });
    }

    const trimmedName = name.trim();
    const formattedEmail = email.toLowerCase().trim();
    const formattedPhone = phone.trim();

    if (!trimmedName || trimmedName.length > 40) {
      return res.status(400).json({
        message: 'Name must be between 1 and 40 characters',
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formattedEmail) || formattedEmail.length > 120) {
      return res.status(400).json({
        message: 'Please enter a valid email address',
      });
    }

    if (!/^\d{10}$/.test(formattedPhone)) {
      return res.status(400).json({
        message: 'Phone number must be exactly 10 digits',
      });
    }

    if (!isValidPasswordLength(password)) {
      return res.status(400).json({
        message: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
      });
    }

    // Validate optional atomic E2EE public key and backup fields before creating user
    let sanitizedPublicKey = null;
    if (publicKey !== undefined && publicKey !== null) {
      const keyCheck = validatePublicJwk(publicKey);
      if (!keyCheck.valid) {
        return res.status(400).json({ message: keyCheck.message });
      }
      sanitizedPublicKey = keyCheck.sanitized;
    }

    const backupCheck = parseKeyBackupInput({ encryptedPrivateKey, keySalt, keyIv });
    if (!backupCheck.valid) {
      return res.status(400).json({ message: backupCheck.message });
    }

    // 2. Check if email is already registered
    const existingEmailUser = await User.findOne({ email: formattedEmail });
    if (existingEmailUser) {
      return res.status(409).json({
        message: 'A user with this email already exists',
      });
    }

    // 3. Check if phone is already registered
    const existingPhoneUser = await User.findOne({ phone: formattedPhone });
    if (existingPhoneUser) {
      return res.status(409).json({
        message: 'A user with this phone number already exists',
      });
    }

    // 4. Hash the password before saving
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // 5. Create and save the new user atomically with optional E2EE public key & backup
    const newUser = await User.create({
      name: trimmedName,
      email: formattedEmail,
      phone: formattedPhone,
      password: hashedPassword,
      ...(sanitizedPublicKey
        ? { publicKey: sanitizedPublicKey, keyUpdatedAt: new Date() }
        : {}),
      ...(backupCheck.data ? backupCheck.data : {}),
    });
    createdUserId = newUser._id;

    // 6. Generate authentication token
    const token = generateToken(newUser._id, newUser.tokenVersion ?? 0);

    // 7. Return user data (WITHOUT password) and the token
    return res.status(201).json({
      message: 'User registered successfully',
      user: {
        _id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        phone: newUser.phone,
        avatar: newUser.avatar,
        about: newUser.about,
        createdAt: newUser.createdAt,
      },
      token: token,
    });
  } catch (error) {
    if (createdUserId) {
      await User.findByIdAndDelete(createdUserId).catch(() => {});
    }
    console.error('Registration error:', error.message);
    return res.status(500).json({
      message: 'Server error occurred during registration',
    });
  }
};

// --- Login Controller ---
// Route: POST /api/auth/login
export const login = async (req, res) => {
  try {
    const { email, password, legacyPassword } = req.body || {};

    // 1. Check if email and password are valid strings
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({
        message: 'Please provide both email and password',
      });
    }

    const formattedEmail = email.toLowerCase().trim();

    // 2. Find user by email
    const user = await User.findOne({ email: formattedEmail });
    if (!user) {
      return res.status(401).json({
        message: 'Invalid email or password',
      });
    }

    // 3. Compare submitted password with hashed password in database
    let isPasswordMatch = await bcrypt.compare(password, user.password);

    // Fallback for pre-keyBackup legacy accounts whose password was bcrypt(rawPassword)
    if (
      !isPasswordMatch &&
      !user.encryptedPrivateKey &&
      typeof legacyPassword === 'string' &&
      legacyPassword.length > 0 &&
      isValidPasswordLength(password)
    ) {
      const legacyMatch = await bcrypt.compare(legacyPassword, user.password);
      if (legacyMatch) {
        const salt = await bcrypt.genSalt(10);
        user.password = await bcrypt.hash(password, salt);
        await user.save();
        isPasswordMatch = true;
      }
    }

    if (!isPasswordMatch) {
      return res.status(401).json({
        message: 'Invalid email or password',
      });
    }

    // 4. Generate authentication token
    const token = generateToken(user._id, user.tokenVersion ?? 0);

    // 5. Return user data (WITHOUT password) and the token
    return res.status(200).json({
      message: 'Login successful',
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        avatar: user.avatar,
        about: user.about,
        createdAt: user.createdAt,
      },
      token: token,
    });
  } catch (error) {
    console.error('Login error:', error.message);
    return res.status(500).json({
      message: 'Server error occurred during login',
    });
  }
};

// --- Get Me Controller ---
// Route: GET /api/auth/me (Protected)
export const getMe = async (req, res) => {
  try {
    // req.user is set by the authMiddleware protect function
    return res.status(200).json({
      user: req.user,
    });
  } catch (error) {
    console.error('Get profile error:', error.message);
    return res.status(500).json({
      message: 'Server error fetching user profile',
    });
  }
};

// Change password (and optionally re-wrapped key backup) atomically for logged-in user
export const changePassword = async (req, res) => {
  try {
    const {
      currentPassword,
      newPassword,
      encryptedPrivateKey,
      keySalt,
      keyIv,
    } = req.body || {};

    if (
      typeof currentPassword !== 'string' ||
      typeof newPassword !== 'string' ||
      !currentPassword ||
      !newPassword
    ) {
      return res.status(400).json({
        message: 'Current password and new password are required',
      });
    }

    if (!isValidPasswordLength(newPassword)) {
      return res.status(400).json({
        message: `New password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
      });
    }

    const backupCheck = parseKeyBackupInput({ encryptedPrivateKey, keySalt, keyIv });
    if (!backupCheck.valid) {
      return res.status(400).json({ message: backupCheck.message });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const userHasBackup = Boolean(user.encryptedPrivateKey && user.keySalt && user.keyIv);
    if (userHasBackup && !backupCheck.provided) {
      return res.status(400).json({
        message: 'Re-encrypted key backup is required when changing password',
      });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }

    if (newPassword === currentPassword) {
      return res.status(400).json({ message: 'New password must be different' });
    }

    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(newPassword, salt);
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;

    if (backupCheck.data) {
      user.encryptedPrivateKey = backupCheck.data.encryptedPrivateKey;
      user.keySalt = backupCheck.data.keySalt;
      user.keyIv = backupCheck.data.keyIv;
    }

    await user.save();

    const token = generateToken(user._id, user.tokenVersion);

    return res.status(200).json({
      success: true,
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        avatar: user.avatar,
        about: user.about,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    console.error('Change password error:', error.message);
    return res.status(500).json({
      message: 'Server error while changing password',
    });
  }
};
