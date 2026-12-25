import { verifyToken } from '../utils/token.js';
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../utils/constants.js';

function readToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  if (req.query?.token && typeof req.query.token === 'string') return req.query.token;
  return null;
}

/** Attach the authenticated user. Role comes only from the signed JWT. */
export function protect(req, _res, next) {
  const token = readToken(req);
  if (!token) return next(AppError.unauthorized('Please sign in to continue'));
  try {
    const payload = verifyToken(token);
    req.user = { ...payload, id: payload.sub };
    return next();
  } catch (error) {
    return next(error);
  }
}

/** Attach a user when a token is present, but never reject anonymous requests. */
export function optionalAuth(req, _res, next) {
  const token = readToken(req);
  if (token) {
    try {
      const payload = verifyToken(token);
      req.user = { ...payload, id: payload.sub };
    } catch {
      // Guests are allowed on public routes; ignore invalid tokens here.
    }
  }
  return next();
}

export function authorize(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(AppError.unauthorized());
    if (!roles.includes(req.user.role)) return next(AppError.forbidden());
    return next();
  };
}

/** Used by socket connections where an invalid token simply means "guest". */
export function socketUser(token) {
  try {
    const payload = verifyToken(token);
    return { id: payload.sub, role: payload.role };
  } catch {
    return null;
  }
}

export const isAdmin = (user) => user?.role === ROLES.ADMIN;
