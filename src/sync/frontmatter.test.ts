import { describe, expect, it } from "vitest";
import {
  addFrontmatterKey,
  parseFrontmatter,
  removeFrontmatterKey,
  serializeFrontmatter,
} from "./frontmatter.ts";
import { plansRoot, slopkitRoot, specsRoot } from "./paths.ts";

describe("paths", () => {
  it("nests plans and specs under .slopkit", () => {
    expect(slopkitRoot("/repo")).toBe("/repo/.slopkit");
    expect(plansRoot("/repo")).toBe("/repo/.slopkit/plans");
    expect(specsRoot("/repo")).toBe("/repo/.slopkit/specs");
  });
});

describe("frontmatter", () => {
  it("round-trips flat fields", () => {
    const md = serializeFrontmatter(
      { title: "Hello", mr_iid: 12, status: "status::draft" },
      "Body text\n",
    );
    const { frontmatter, body } = parseFrontmatter(md);
    expect(frontmatter.title).toBe("Hello");
    expect(frontmatter.mr_iid).toBe(12);
    expect(frontmatter.status).toBe("status::draft");
    expect(body).toBe("Body text\n");
  });

  it("reads back a title that had to be quoted", () => {
    for (const title of [
      'Fix: the "x" path',
      "Fix: C:\\new\\table",
      "Two lines:\nand a # sign",
    ]) {
      const md = serializeFrontmatter({ title }, "Body\n");
      const read = parseFrontmatter(md);
      expect(read.frontmatter.title).toBe(title);
      expect(serializeFrontmatter(read.frontmatter, read.body)).toBe(md);
    }
  });

  it("keeps a hand-written quoted value that is not a JSON string", () => {
    expect(parseFrontmatter('---\ntitle: "Match \\d: digits"\n---\n').frontmatter.title)
      .toBe("Match \\d: digits");
    expect(parseFrontmatter("---\ntitle: 'a \\n b'\n---\n").frontmatter.title)
      .toBe("a \\n b");
  });

  it("returns empty frontmatter when missing", () => {
    const { frontmatter, body } = parseFrontmatter("# just a title\n");
    expect(frontmatter).toEqual({});
    expect(body).toBe("# just a title\n");
  });
});

describe("addFrontmatterKey", () => {
  it("adds the line and leaves the rest of the block byte for byte", () => {
    const md = "---\ntitle: Hello\nstatus: status::draft\n---\n\nBody\n";
    expect(addFrontmatterKey(md, "mr_iid", 55)).toBe(
      "---\ntitle: Hello\nstatus: status::draft\nmr_iid: 55\n---\n\nBody\n",
    );
  });

  it("opens a block when the document has none", () => {
    const md = "# A title\n\nBody\n";
    expect(addFrontmatterKey(md, "mr_iid", 9)).toBe(
      "---\nmr_iid: 9\n---\n\n# A title\n\nBody\n",
    );
    expect(parseFrontmatter(addFrontmatterKey(md, "mr_iid", 9)).frontmatter.mr_iid)
      .toBe(9);
  });

  it("does nothing when the key is already there", () => {
    const md = "---\nmr_iid: 12\n---\nBody\n";
    expect(addFrontmatterKey(md, "mr_iid", 55)).toBe(md);
  });

  it("keeps CRLF line endings", () => {
    const md = "---\r\ntitle: Hello\r\n---\r\nBody\r\n";
    expect(addFrontmatterKey(md, "mr_iid", 3)).toBe(
      "---\r\ntitle: Hello\r\nmr_iid: 3\r\n---\r\nBody\r\n",
    );
  });
});

describe("removeFrontmatterKey", () => {
  it("removes one key and leaves the rest of the block byte for byte", () => {
    const md = "---\ntitle: Demo\nkind: spec\nmr_iid: 3\n---\n# Demo\n";
    expect(removeFrontmatterKey(md, "mr_iid")).toBe(
      "---\ntitle: Demo\nkind: spec\n---\n# Demo\n",
    );
  });

  it("drops a block left with no keys", () => {
    expect(removeFrontmatterKey("---\nmr_iid: 3\n---\n# Demo\n", "mr_iid"))
      .toBe("# Demo\n");
  });

  it("does nothing when the key is absent", () => {
    const md = "---\ntitle: Demo\n---\nBody\n";
    expect(removeFrontmatterKey(md, "mr_iid")).toBe(md);
  });
});
