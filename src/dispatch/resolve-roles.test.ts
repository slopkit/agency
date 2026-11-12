import { describe, expect, it } from "vitest";
import { KIT, STATUS } from "../gitlab/labels.ts";
import { resolveDispatchRoles } from "./resolve-roles.ts";

describe("resolveDispatchRoles", () => {
  it("returns state-derived role alone when no mention or previous", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.draft],
      }),
    ).toEqual(["planner"]);
  });

  it("adds a mentioned role after state when different", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.draft],
        noteBody: "please @kit-developer take this",
      }),
    ).toEqual(["planner", "developer"]);
  });

  it("does not duplicate mention that matches state", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.draft],
        noteBody: "@kit-planner thoughts?",
      }),
    ).toEqual(["planner"]);
  });

  it("adds previous-agent after state and mention when new", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.ready],
        noteBody: "follow up @kit-tester",
        previousNoteAuthor: "kit-planner",
      }),
    ).toEqual(["developer", "tester", "planner"]);
  });

  it("skips previous-agent when it matches state or mention", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.ready],
        noteBody: "ping @kit-developer",
        previousNoteAuthor: "kit-developer",
      }),
    ).toEqual(["developer"]);
  });

  it("uses mention and previous when labels yield no state role", () => {
    expect(
      resolveDispatchRoles({
        labels: ["unrelated"],
        noteBody: "@kit-reviewer check this",
        previousNoteAuthor: "kit-tester",
      }),
    ).toEqual(["reviewer", "tester"]);
  });

  it("returns empty when nothing resolves", () => {
    expect(
      resolveDispatchRoles({
        labels: [],
        noteBody: "hello",
        previousNoteAuthor: "alice",
      }),
    ).toEqual([]);
  });

  it("ignores next:: for state derivation", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.spec, STATUS.draft, "next::developer"],
      }),
    ).toEqual(["scaffolder"]);
  });

  it("dispatches developer on deploy-approved", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.deployApproved],
      }),
    ).toEqual(["developer"]);
  });

  it("ignores leftover kit/status on merged MRs", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.deployApproved],
        noteBody: "@kit-documenter revert",
        ignoreStateRole: true,
      }),
    ).toEqual(["documenter"]);
  });

  it("maps kit::docs approved without preview to documenter", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.docs, STATUS.approved],
      }),
    ).toEqual(["documenter"]);
  });

  it("dispatches the steward on @kit-steward mention", () => {
    expect(
      resolveDispatchRoles({
        labels: [],
        noteBody: "@kit-steward sweep the board",
      }),
    ).toEqual(["steward"]);
  });

  it("dispatches the steward as a previous note author", () => {
    expect(
      resolveDispatchRoles({
        labels: [],
        previousNoteAuthor: "kit-steward",
      }),
    ).toEqual(["steward"]);
  });

  it("dispatches the operator on @kit-operator mention", () => {
    expect(
      resolveDispatchRoles({
        labels: [],
        noteBody: "@kit-operator look at this",
      }),
    ).toEqual(["operator"]);
  });

  it("never derives the operator from labels", () => {
    const labelSets = [
      [KIT.task, STATUS.draft],
      [KIT.task, STATUS.ready],
      [KIT.task, STATUS.inProgress],
      [KIT.task, STATUS.readyForReview],
      [KIT.task, STATUS.testing],
      [KIT.task, STATUS.approved],
      [KIT.task, STATUS.deployApproved],
      [KIT.docs, STATUS.approved],
      [KIT.spec, STATUS.draft],
      [KIT.protector, STATUS.approved],
      ["next::operator"],
      [],
    ];
    for (const labels of labelSets) {
      expect(resolveDispatchRoles({ labels })).not.toContain("operator");
    }
  });

  it("reads mentions only when the operator asked", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.ready],
        noteBody: "@kit-reviewer look again",
        previousNoteAuthor: "kit-developer",
        mentionsOnly: true,
      }),
    ).toEqual(["reviewer"]);
  });

  it("dispatches nothing from an operator note with no mention", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.ready],
        noteBody: "thanks",
        previousNoteAuthor: "kit-developer",
        mentionsOnly: true,
      }),
    ).toEqual([]);
  });

  it("takes pre-parsed mentions instead of re-reading the body", () => {
    expect(
      resolveDispatchRoles({
        labels: [KIT.task, STATUS.ready],
        noteBody: "@kit-planner something else",
        mentions: ["reviewer"],
        mentionsOnly: true,
      }),
    ).toEqual(["reviewer"]);
  });
});
