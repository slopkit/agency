import { describe, expect, it } from "vitest";
import { generateQuestions } from "./questions.ts";

function sourceFixture(): Map<string, string> {
  return new Map([
    [
      "src/alpha.ts",
      [
        "export interface AlphaStore {",
        "export function alphaThing() {}",
        "export const alphaValue = 1;",
      ].join("\n"),
    ],
    [
      "src/beta.ts",
      'import { alphaThing } from "./alpha";\nexport function betaThing() { return alphaThing(); }\n',
    ],
    ["src/tests/ignored.test.ts", "alphaThing(); alphaValue; BetaThing;\n"],
    ["README.md", "# nothing to see\n"],
  ]);
}

describe("generateQuestions", () => {
  it("derives a definition question whose answer is the declaring file", () => {
    const questions = generateQuestions({
      files: sourceFixture(),
      manifest: { main: "./src/index.ts", scripts: { test: "vitest" } },
    });
    const definition = questions.find((question) => question.kind === "definition");
    expect(definition?.answer).toBe("src/alpha.ts");
    expect(definition?.question).toContain("`");
  });

  it("derives a reference question that excludes the declaring file", () => {
    const questions = generateQuestions({ files: sourceFixture() });
    const reference = questions.find((question) => question.kind === "reference");
    expect(reference?.answer).toBe("src/beta.ts");
    expect(reference?.alsoAccept).toEqual([]);
  });

  it("asks for the owning directory without naming the map", () => {
    const questions = generateQuestions({ files: sourceFixture() });
    const moduleQuestion = questions.find((question) => question.kind === "module");
    expect(moduleQuestion?.answer).toBe("src");
  });

  it("takes config and entry questions from the manifest", () => {
    const questions = generateQuestions({
      files: sourceFixture(),
      manifest: { main: "./src/index.ts", scripts: { test: "vitest" } },
    });
    expect(questions.find((question) => question.kind === "config")?.answer).toBe(
      "package.json",
    );
    expect(questions.find((question) => question.kind === "entry")?.answer).toBe(
      "src/index.ts",
    );
  });

  it("skips test files so the answer cannot be a test", () => {
    const questions = generateQuestions({ files: sourceFixture() });
    expect(questions.every((question) => !question.answer.includes(".test."))).toBe(true);
  });

  it("returns nothing rather than inventing questions for an empty tree", () => {
    expect(generateQuestions({ files: new Map() })).toEqual([]);
  });

  it("caps the set at the requested count", () => {
    const questions = generateQuestions({ files: sourceFixture(), count: 3 });
    expect(questions).toHaveLength(3);
  });
});
