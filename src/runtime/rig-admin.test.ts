import { describe, expect, it, vi } from "vitest";
import type { FetchImpl } from "../util/fetch.ts";
import {
  deleteRigToken,
  listRigTokens,
  rigAdminJson,
  setRigTokenSecret,
} from "./rig-admin.ts";

function runtime(handler: (method: string, path: string, init?: RequestInit) => Response) {
  const calls: Array<{ method: string; path: string; init?: RequestInit }> = [];
  const fetchFn: FetchImpl = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://rig.test", "");
    const method = init?.method ?? "GET";
    calls.push({ method, path, ...(init ? { init } : {}) });
    return Promise.resolve(handler(method, path, init));
  });
  return { calls, fetchFn };
}

describe("Rig admin calls", () => {
  it("lists tokens and sets a secret with the admin bearer", async () => {
    const { calls, fetchFn } = runtime((method) =>
      method === "GET"
        ? Response.json({ tokens: [{ id: "j1", label: "agency/developer" }] })
        : Response.json({ ok: true })
    );
    const call = { baseUrl: "https://rig.test/", bearer: "admin", fetchFn };
    expect(await listRigTokens(call)).toEqual([{ id: "j1", label: "agency/developer" }]);
    await setRigTokenSecret(call, "j1", "GITLAB_TOKEN", "pat");
    expect(calls[0]).toMatchObject({ method: "GET", path: "/v1/tokens" });
    expect(calls[1]).toMatchObject({
      method: "PUT",
      path: "/v1/tokens/j1/secrets/GITLAB_TOKEN",
    });
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer admin");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ value: "pat" });
  });

  it("returns null for an empty JSON answer", async () => {
    const { fetchFn } = runtime(() => new Response(null, { status: 204 }));
    expect(await rigAdminJson({ baseUrl: "https://rig.test", bearer: "t", fetchFn }, "DELETE", "/v1/tokens/j1"))
      .toBeNull();
  });

  it("treats a missing token as revoked only when the caller allows it", async () => {
    const { fetchFn } = runtime(() => new Response("not found", { status: 404 }));
    const call = { baseUrl: "https://rig.test", bearer: "t", fetchFn };
    await expect(deleteRigToken(call, "j1", { allowMissing: true })).resolves.toBeUndefined();
    await expect(deleteRigToken(call, "j1")).rejects.toThrow(/DELETE \/v1\/tokens\/j1: 404/);
  });
});
