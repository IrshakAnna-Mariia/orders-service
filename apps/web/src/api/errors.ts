import { ApiError } from './client';

/** The one place where API error codes become human messages (frontend conventions). Add codes per feature. */
const MESSAGES: Record<string, string> = {
  CUSTOMER_NOT_FOUND: "We couldn't find a customer with this email",
  VALIDATION_ERROR: 'Please check your input and try again',
  NETWORK_ERROR: 'Cannot reach the server. Is the API running?',
  SERVICE_BUSY: 'We are busy right now, please try again in a moment',
  NOT_FOUND: 'This page or resource does not exist',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return MESSAGES[error.code] ?? error.message ?? MESSAGES.INTERNAL_ERROR!;
  return MESSAGES.INTERNAL_ERROR!;
}
