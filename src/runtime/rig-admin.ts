/**
 * The Rig supervisor's admin REST calls: minting, listing and revoking tokens,
 * setting a token's secrets, and uploading a file into a session.
 *
 * The relay mints operator and tenant tokens (`rig-mint.ts`), and the ops
 * scripts bulk-mint child tokens, read the token/session lists and revoke
 * tokens when a hosted tenant moves. All of them speak the same Bearer
 * protocol, so the base URL, headers, body encoding, parsing and failure line
 * live here instead of in a client per script.
 */

import type { FetchImpl } from "../util/fetch.ts";

/** What `POST /v1/tokens` takes (the fields the relay uses). */
export type MintRequest = {
  label: string;
  scopes: string[];
  agents?: string[];
  /** Tenants whose sessions the token manages (administrative minter only). */
  manages?: string[];
  ttlMs?: number;
  copyBag?: boolean;
  /** A token this one replaces (administrative minter only): its sessions move over. */
  replaces?: string;
};

export type MintedToken = { id: string; token: string };

/** One row of `GET /v1/tokens`. */
export type RigTokenView = {
  id: string;
  label: string;
  revoked?: boolean;
  parent?: string | null;
  agents?: string[];
  secrets?: string[];
};

/** A Rig runtime base URL, an admin bearer and a fetch. */
export type RigAdminCall = {
  baseUrl: string;
  bearer: string;
  fetchFn?: FetchImpl;
};

export type RigAdminFetchOptions =
  /** A JSON body, encoded with `content-type: application/json`. */
  | { jsonBody: unknown }
  /** A raw body, sent as given; pair it with `contentType` when the runtime needs one. */
  | { body?: RequestInit["body"]; contentType?: string };

/** One admin request as `fetch` sees it: trimmed base URL and Bearer header. */
export async function rigAdminFetch(
  call: RigAdminCall,
  method: string,
  path: string,
  opts: RigAdminFetchOptions = {},
): Promise<Response> {
  const fetchFn: FetchImpl = call.fetchFn ?? fetch;
  const body = "jsonBody" in opts ? JSON.stringify(opts.jsonBody) : opts.body;
  const contentType = "jsonBody" in opts ? "application/json" : opts.contentType;
  return await fetchFn(`${call.baseUrl.replace(/\/+$/, "")}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${call.bearer}`,
      ...(contentType ? { "content-type": contentType } : {}),
    },
    ...(body === undefined ? {} : { body }),
  });
}

function failure(method: string, path: string, status: number, text: string): Error {
  const detail = text.slice(0, 200).trim();
  return new Error(
    `${method} ${path}: ${status}${detail ? ` ${detail}` : ""}`,
  );
}

/** One admin request returning its JSON body, or null when the answer is empty. */
export async function rigAdminJson(
  call: RigAdminCall,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const res = await rigAdminFetch(
    call,
    method,
    path,
    body === undefined ? {} : { jsonBody: body },
  );
  const text = await res.text();
  if (!res.ok) throw failure(method, path, res.status, text);
  return text ? JSON.parse(text) : null;
}

/** `POST <baseUrl>/v1/tokens` as `bearer`; throws with the runtime's answer. */
export async function mintRigToken(
  baseUrl: string,
  bearer: string,
  body: MintRequest,
  fetchFn: FetchImpl = fetch,
): Promise<MintedToken> {
  const res = await rigAdminFetch(
    { baseUrl, bearer, fetchFn },
    "POST",
    "/v1/tokens",
    { jsonBody: body },
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`mint ${body.label}: ${res.status} ${text.slice(0, 200)}`);
  const minted = JSON.parse(text) as Partial<MintedToken>;
  if (!minted.token || !minted.id) throw new Error(`mint ${body.label}: no token in the answer`);
  return { id: minted.id, token: minted.token };
}

export async function listRigTokens(call: RigAdminCall): Promise<RigTokenView[]> {
  const body = await rigAdminJson(call, "GET", "/v1/tokens") as
    | { tokens?: RigTokenView[] }
    | null;
  return body?.tokens ?? [];
}

/** Set one secret in a token's bag (`PUT /v1/tokens/:id/secrets/:name`). */
export async function setRigTokenSecret(
  call: RigAdminCall,
  tokenId: string,
  name: string,
  value: string,
): Promise<void> {
  await rigAdminJson(
    call,
    "PUT",
    `/v1/tokens/${encodeURIComponent(tokenId)}/secrets/${encodeURIComponent(name)}`,
    { value },
  );
}

/**
 * Revoke a token by id. `allowMissing` treats a 404 as already revoked, for
 * sweepers that run again after a partial pass.
 */
export async function deleteRigToken(
  call: RigAdminCall,
  tokenId: string,
  opts: { allowMissing?: boolean } = {},
): Promise<void> {
  const path = `/v1/tokens/${encodeURIComponent(tokenId)}`;
  const res = await rigAdminFetch(call, "DELETE", path);
  const text = await res.text();
  if (res.ok) return;
  if (opts.allowMissing && res.status === 404) return;
  throw failure("DELETE", path, res.status, text);
}
