/**
 * Shared failure wording for schema description (`describeSchema`). The worker
 * service that produces these failures and the transport classifier that
 * inspects them both import this module, so the exact wording cannot drift.
 */

/**
 * A worker responded to a `describe-schema` request without a schema and
 * without a usable error message (for example, an empty joined error list).
 * This is a real conversion failure, not a worker transport failure on its own.
 */
export const GENERIC_DESCRIBE_FAILURE = 'Failed to convert Cedar schema';

/**
 * A `describe-schema` request produced no result: its fail-open timeout fired,
 * the worker was unavailable, or the service was disposed. The transport
 * classifier matches this exact wording, so it is always classified as a
 * transport failure and is never cached as a real Cedar failure.
 */
export const DESCRIBE_NO_RESULT_ERROR = 'Cedar worker did not return a describe result';

/** Shape of the describe response needed to choose a failure message. */
export interface DescribeFailureResponse {
  error?: string;
}

/**
 * Chooses the message for a failed `describe-schema` request. A worker-provided
 * error keeps its wording (and its transport classification); a response with
 * no schema and empty/missing error text falls back to the descriptive generic
 * failure. If the worker is no longer ready, the failure is classified as the
 * shared transport no-result error so it is retried rather than cached.
 */
export function describeFailureMessage(
  response: DescribeFailureResponse | null,
  workerReady: boolean,
): string {
  if (!response) return DESCRIBE_NO_RESULT_ERROR;
  const message = typeof response.error === 'string' ? response.error.trim() : '';
  if (message) return message;
  return workerReady ? GENERIC_DESCRIBE_FAILURE : DESCRIBE_NO_RESULT_ERROR;
}
