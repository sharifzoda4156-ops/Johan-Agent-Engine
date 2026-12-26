/** Отказ книги: `code` для программы, `message` для человека. */
export class BookError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'BookError';
    this.code = code;
  }
}

export class CellError {
  constructor(code) {
    this.code = code;
  }
}

export const isError = (v) => v instanceof CellError;

/** Прерывает вычисление формулы ошибкой. */
export class Fail extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
