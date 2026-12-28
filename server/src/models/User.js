import crypto from 'node:crypto';
import mongoose from 'mongoose';

/**
 * High-contrast accessible palette for collaborative editor cursor & selection badges.
 */
export const CURSOR_COLORS = [
  '#2563EB',
  '#DC2626',
  '#059669',
  '#D97706',
  '#7C3AED',
  '#DB2777',
  '#0891B2',
  '#EA580C',
  '#4F46E5',
  '#0D9488',
  '#E11D48',
  '#65A30D',
];

/**
 * Picks a random cursor color from the accessible palette.
 * @returns {string} Hex color string
 */
export function getRandomCursorColor() {
  return CURSOR_COLORS[crypto.randomInt(CURSOR_COLORS.length)];
}

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [60, 'Name cannot exceed 60 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email address'],
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    cursorColor: {
      type: String,
      required: true,
      default: getRandomCursorColor,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        delete ret.passwordHash;
        delete ret.__v;
        return ret;
      },
    },
  }
);

/**
 * Formats a User document into a safe public response object.
 * @param {object} user
 * @returns {object|null}
 */
export function sanitizeUser(user) {
  if (!user) return null;
  return {
    _id: user._id,
    id: String(user._id),
    name: user.name,
    email: user.email,
    cursorColor: user.cursorColor,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

const User = mongoose.model('User', userSchema);

export default User;
