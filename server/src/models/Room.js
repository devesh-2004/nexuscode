import crypto from 'node:crypto';
import mongoose from 'mongoose';

export const ALLOWED_LANGUAGES = [
  'javascript',
  'python',
  'cpp',
  'java',
  'html',
  'css',
  'json',
  'markdown',
];

/**
 * Generates a URL-safe cryptographically random share token.
 * @returns {string}
 */
export function generateShareToken() {
  return crypto.randomBytes(16).toString('base64url');
}

const memberSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    role: {
      type: String,
      enum: ['owner', 'editor'],
      default: 'editor',
    },
    joinedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const roomSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Room title is required'],
      trim: true,
      maxlength: [80, 'Title cannot exceed 80 characters'],
    },
    fileName: {
      type: String,
      required: [true, 'File name is required'],
      trim: true,
      default: 'main.js',
      maxlength: [120, 'File name cannot exceed 120 characters'],
    },
    language: {
      type: String,
      enum: {
        values: ALLOWED_LANGUAGES,
        message: 'Unsupported language',
      },
      default: 'javascript',
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    members: {
      type: [memberSchema],
      default: [],
    },
    shareToken: {
      type: String,
      required: true,
      unique: true,
      default: generateShareToken,
    },
    content: {
      type: String,
      default: '',
    },
    yjsState: {
      type: Buffer,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        delete ret.yjsState;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Speeds up room dashboard queries filtered by membership and sorted by recent activity.
roomSchema.index({ 'members.user': 1, updatedAt: -1 });

const Room = mongoose.model('Room', roomSchema);

export default Room;
