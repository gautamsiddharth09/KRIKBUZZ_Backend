/** Consistent application error carrying an HTTP status and machine-readable code. */
export class AppError extends Error {
  constructor(status, message, code = 'APP_ERROR', details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace?.(this, AppError);
  }

  static badRequest(message = 'Bad request', details = null) {
    return new AppError(400, message, 'BAD_REQUEST', details);
  }

  static unauthorized(message = 'Authentication required') {
    return new AppError(401, message, 'UNAUTHORIZED');
  }

  static forbidden(message = 'You do not have permission to do that') {
    return new AppError(403, message, 'FORBIDDEN');
  }

  static notFound(message = 'Resource not found') {
    return new AppError(404, message, 'NOT_FOUND');
  }

  static conflict(message = 'Conflict', details = null) {
    return new AppError(409, message, 'CONFLICT', details);
  }

  static unprocessable(message = 'Unprocessable request', details = null) {
    return new AppError(422, message, 'UNPROCESSABLE', details);
  }

  static tooMany(message = 'Too many requests') {
    return new AppError(429, message, 'RATE_LIMITED');
  }
}
