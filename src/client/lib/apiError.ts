/** An error response from the API, in its one standard shape. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** What the API sent with the error, such as counts. */
    readonly details?: unknown,
  ) {
    super(message);
  }
}
