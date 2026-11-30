// ============================================================================
// Auth Controller
// Handles user registration, login, and profile fetching
// ============================================================================

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';

// --- Helper Function ---
// Generates a JSON Web Token (JWT) valid for 7 days
const generateToken = (userId) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is missing from your .env file');
  }
  return jwt.sign({ id: userId }, process.env.JWT_SECRET, {
    expiresIn: '7d',
  });
};

// --- Register Controller ---
// Route: POST /api/auth/register
export const register = async (req, res) => {
  try {
    const { name, email, phone, password } = req.body || {};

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

    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({
        message: 'Password must be between 6 and 128 characters',
      });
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

    // 5. Create and save the new user
    const newUser = await User.create({
      name: trimmedName,
      email: formattedEmail,
      phone: formattedPhone,
      password: hashedPassword,
    });

    // 6. Generate authentication token
    const token = generateToken(newUser._id);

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
    const { email, password } = req.body || {};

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
    const isPasswordMatch = await bcrypt.compare(password, user.password);
    if (!isPasswordMatch) {
      return res.status(401).json({
        message: 'Invalid email or password',
      });
    }

    // 4. Generate authentication token
    const token = generateToken(user._id);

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

// Change password for logged-in user
export const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};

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

    if (newPassword.length < 6) {
      return res.status(400).json({
        message: 'New password must be at least 6 characters',
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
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
    await user.save();

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Change password error:', error.message);
    return res.status(500).json({
      message: 'Server error while changing password',
    });
  }
};
