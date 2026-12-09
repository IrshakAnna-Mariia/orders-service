/** Domain/application error mapped to an HTTP response by the error middleware in app.ts. */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** A lock wait ran out (another transaction holds the row): nothing was written, safe to retry. */
export const serviceBusy = () =>
  new AppError('SERVICE_BUSY', 503, 'We are busy processing other requests for this order, please try again');
