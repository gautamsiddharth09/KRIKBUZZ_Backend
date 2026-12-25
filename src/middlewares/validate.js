import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';

/**
 * Validate and replace req.body/req.query with parsed values so controllers
 * never receive untrusted raw input. Unknown fields are rejected.
 */
export function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      const errors = result.error instanceof ZodError
        ? result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }))
        : [{ message: 'Invalid input' }];
      return next(AppError.badRequest('Validation failed', errors));
    }
    req[source] = result.data;
    return next();
  };
}
