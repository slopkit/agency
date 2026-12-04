import { describe, expect, it, vi } from "vitest";
import { HUMAN, KIT, STATUS } from "./labels.ts";
import {
  clearLiveWorkLabelsAfterMerge,
  type MergedMrLabels,
} from "./merged-labels.ts";

function door(read: MergedMrLabels["read"]) {
  const write = vi.fn<MergedMrLabels["write"]>(async () => {});
  return { mr: { read, write }, write };
}

describe("clearLiveWorkLabelsAfterMerge", () => {
  it("strips status and an open question, keeping the rest", async () => {
    const { mr, write } = door(async () => [
      KIT.refactor,
      STATUS.deployApproved,
      HUMAN.question,
      "area::relay",
    ]);

    const clear = await clearLiveWorkLabelsAfterMerge(mr);

    expect(clear).toEqual({});
    expect(write).toHaveBeenCalledWith([KIT.refactor, "area::relay"]);
  });

  it("does not write when there is nothing to remove", async () => {
    const { mr, write } = door(async () => [KIT.refactor, "area::relay"]);

    const clear = await clearLiveWorkLabelsAfterMerge(mr);

    expect(clear).toEqual({});
    expect(write).not.toHaveBeenCalled();
  });

  it("treats an unreadable MR as nothing to clear", async () => {
    const { mr, write } = door(async () => null);

    const clear = await clearLiveWorkLabelsAfterMerge(mr);

    expect(clear).toEqual({});
    expect(write).not.toHaveBeenCalled();
  });
});

describe("clearLiveWorkLabelsAfterMerge failures", () => {
  it("reports a failed read and leaves the labels alone without a fallback", async () => {
    const { mr, write } = door(async () => {
      throw new Error("gone");
    });

    const clear = await clearLiveWorkLabelsAfterMerge(mr);

    expect(clear.readError).toBeInstanceOf(Error);
    expect(clear.writeError).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  });

  it("clears the fallback list after a failed read and still reports the read", async () => {
    const { mr, write } = door(async () => {
      throw new Error("gone");
    });

    const clear = await clearLiveWorkLabelsAfterMerge(mr, [
      KIT.refactor,
      STATUS.deployApproved,
    ]);

    expect(clear.readError).toBeInstanceOf(Error);
    expect(write).toHaveBeenCalledWith([KIT.refactor]);
  });

  it("reports a failed write and does not throw", async () => {
    const { mr, write } = door(async () => [KIT.refactor, STATUS.deployApproved]);
    write.mockRejectedValueOnce(new Error("refused"));

    const clear = await clearLiveWorkLabelsAfterMerge(mr);

    expect(clear.writeError).toBeInstanceOf(Error);
    expect(clear.readError).toBeUndefined();
  });
});
