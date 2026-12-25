import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AppError } from './AppError.js';

export function signToken(user) {
  // Name/avatar are denormalized for chat display and leaderboard writes.
  // The role remains the only authorization claim and is never read from input.
  return jwt.sign(
    { sub: user._id.toString(), role: user.role, name: user.name, avatar: user.avatar || null },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN },
  );
}

/** Verify a bearer token. Role information is read from the signed token, never from the request body. */
export function verifyToken(token) {
  try {
    return jwt.verify(token, env.JWT_SECRET);
  } catch (error) {
    throw AppError.unauthorized('Invalid or expired session');
  }
}

export function publicUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    avatar: user.avatar,
    createdAt: user.createdAt,
  };
}
