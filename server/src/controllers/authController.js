import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User, { getRandomCursorColor, sanitizeUser } from '../models/User.js';
import AppError from '../utils/AppError.js';

const BCRYPT_ROUNDS = 12;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Precomputed 12-round bcrypt hash used so login spends constant CPU time when an email is unknown.
const DUMMY_PASSWORD_HASH = '$2b$12$gO7ie/DCcUG8pbmN/rfVOuC3gt0QooicZiNsoS4bhaO5Ik05b6x6W';

function signAuthToken(user) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new AppError('JWT_SECRET is not configured', 500);
  }

  return jwt.sign({ sub: String(user._id) }, secret, {
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
  });
}

/**
 * POST /api/auth/register
 */
export async function register(req, res) {
  const { name, email, password } = req.body ?? {};

  if (typeof name !== 'string' || !name.trim()) {
    throw new AppError('Name is required', 400);
  }
  const trimmedName = name.trim();
  if (trimmedName.length > 60) {
    throw new AppError('Name cannot exceed 60 characters', 400);
  }

  if (typeof email !== 'string' || !email.trim()) {
    throw new AppError('Email is required', 400);
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalizedEmail)) {
    throw new AppError('Please provide a valid email address', 400);
  }

  if (typeof password !== 'string' || password.length < 8) {
    throw new AppError('Password must be at least 8 characters long', 400);
  }
  if (password.length > 128) {
    throw new AppError('Password cannot exceed 128 characters', 400);
  }

  const existingUser = await User.findOne({ email: normalizedEmail }).select('_id');
  if (existingUser) {
    throw new AppError('An account with this email already exists', 409);
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const cursorColor = getRandomCursorColor();

  const user = await User.create({
    name: trimmedName,
    email: normalizedEmail,
    passwordHash,
    cursorColor,
  });

  const token = signAuthToken(user);

  res.status(201).json({
    token,
    user: sanitizeUser(user),
  });
}

/**
 * POST /api/auth/login
 */
export async function login(req, res) {
  const { email, password } = req.body ?? {};

  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
    throw new AppError('Email and password are required', 400);
  }

  const normalizedEmail = email.trim().toLowerCase();
  const user = await User.findOne({ email: normalizedEmail }).select('+passwordHash');

  // Always perform bcrypt comparison to prevent timing-based account enumeration.
  const passwordMatches = await bcrypt.compare(
    password,
    user?.passwordHash || DUMMY_PASSWORD_HASH
  );

  if (!user || !passwordMatches) {
    throw new AppError('Invalid email or password', 401);
  }

  const token = signAuthToken(user);

  res.status(200).json({
    token,
    user: sanitizeUser(user),
  });
}

/**
 * GET /api/auth/me
 */
export async function me(req, res) {
  res.status(200).json({
    user: sanitizeUser(req.user),
  });
}

/**
 * POST /api/auth/logout
 */
export async function logout(_req, res) {
  res.status(200).json({ ok: true });
}
