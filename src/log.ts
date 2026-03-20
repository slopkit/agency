export function log(step: string, message: string, data?: unknown) {
  const timestamp = new Date().toISOString();
  if (data !== undefined) {
    console.log(`[${timestamp}] [${step}] ${message}`, JSON.stringify(data, null, 2));
  } else {
    console.log(`[${timestamp}] [${step}] ${message}`);
  }
}

export function logError(step: string, message: string, error: unknown) {
  const timestamp = new Date().toISOString();
  const errorDetails = error instanceof Error
    ? {
      name: error.name,
      message: error.message,
      stack: error.stack,
      cause: error.cause,
    }
    : { error: String(error) };
  console.error(
    `[${timestamp}] [${step}] ERROR: ${message}`,
    JSON.stringify(errorDetails, null, 2),
  );
}
