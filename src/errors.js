/** Отказ книги: `code` для программы, `message` для человека. */
export class BookError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'BookError';
    this.code = code;
  }
}
