/**
 * The shape an injected `fetch` takes. Every reader that accepts one takes
 * this type so a fake in a test and the real `fetch` stay interchangeable.
 */
export type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
