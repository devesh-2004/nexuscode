import jwt from 'jsonwebtoken';
import User from '../models/User.js';

/**
 * Verifies Bearer JWT authorization headers and attaches the authenticated user to req.user.
 */
export async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    return res.status(500).json({ error: 'Authentication service is misconfigured' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  }

  const userId = decoded?.sub;
  if (!userId) {
    return res.status(401).json({ error: 'Invalid authentication token payload' });
  }

  const user = await User.findById(userId);
  if (!user) {
    return res.status(401).json({ error: 'User account not found' });
  }

  req.user = user;
  return next();
}

export default requireAuth;
