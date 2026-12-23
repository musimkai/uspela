/** Ошибка, текст которой можно показать человеку. */
export class UserError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.statusCode = status;
    this.extra = extra;
  }
}
export const fail = (message, status, extra) => { throw new UserError(message, status, extra); };
