const STATUS = { VALIDATION: 400, BAD_JSON: 400, NOT_FOUND: 404, ORDER_NOT_FOUND: 404, TOO_LARGE: 413 };

export class AppError extends Error {
  constructor(code, message = code, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code] ?? 409;
    if (details !== undefined) this.details = details;
  }
}
