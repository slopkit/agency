import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { duplicateClaims } from "./ownership.ts";
import { collectPushItems } from "./push.ts";

describe("the mirror tree has one owner per merge request", () => {
  const root = resolve(".");

  it("no merge request iid is claimed by more than one mirror file", async () => {
    const { items } = await collectPushItems(root);
    expect(duplicateClaims(items)).toEqual([]);
  });
});
