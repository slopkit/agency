/** Stable message text for a caught value (errors, strings, anything). */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}
