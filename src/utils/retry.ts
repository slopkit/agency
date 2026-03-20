export interface RetryOptions {
  maxRetries: number;
  retryDelayMs: number;
  shouldRetry?: (error: unknown) => boolean;
  onRetry?: (attempt: number, maxRetries: number, error: unknown) => void;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const { maxRetries, retryDelayMs, shouldRetry, onRetry } = options;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      const shouldRetryThis = shouldRetry ? shouldRetry(error) : true;
      const isLastAttempt = attempt === maxRetries;

      if (shouldRetryThis && !isLastAttempt) {
        if (onRetry) {
          onRetry(attempt, maxRetries, error);
        }
        await new Promise((r) => setTimeout(r, retryDelayMs));
        continue;
      }

      throw error;
    }
  }

  throw lastError;
}

export function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message;
  return msg.includes('Timeout') ||
    msg.includes('Failed to start server') ||
    msg.includes('Server exited with code');
}
