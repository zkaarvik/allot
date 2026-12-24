/**
 * A refusal the person can act on: bad input, something missing, or a conflict.
 * The API returns it in the standard error shape (technical design §8). Messages follow product plan §3.2.
 */
export class ServiceError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    readonly code: string,
    message: string,
    /** Anything the client needs to act on the refusal, such as counts. */
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export const notFound = (code: string, message: string) => new ServiceError(404, code, message);
export const invalid = (code: string, message: string, details?: unknown) =>
  new ServiceError(422, code, message, details);
export const conflict = (code: string, message: string, details?: unknown) =>
  new ServiceError(409, code, message, details);
