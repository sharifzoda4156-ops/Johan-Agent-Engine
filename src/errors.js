const STATUS = {
  VALIDATION: 400,
  BAD_JSON: 400,
  NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  LOT_NOT_FOUND: 404,
  HISTORY_GONE: 410,
  TOO_LARGE: 413,
  WRITE_FAILED: 500,
  JOURNAL_CORRUPT: 500,
  UPGRADE_FAILED: 500,
};

export class AppError extends Error {
  constructor(code, message = code, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code] ?? 409;
    if (details !== undefined) this.details = details;
  }
}

export const isAppError = (e) => e instanceof AppError;
