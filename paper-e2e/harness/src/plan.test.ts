import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePlan, planProblems } from "./plan.ts";

describe("parsePlan", () => {
  it("reads headings and a Covers line on one line", () => {
    const plan = parsePlan(
      ["### OP-001: Join (notes)", "", "text", "", "**Covers:** CB-002, DP-001", ""].join("\n"),
    );
    assert.deepEqual(plan.get("OP-001"), {
      id: "OP-001",
      title: "Join (notes)",
      line: 1,
      covers: ["CB-002", "DP-001"],
    });
  });

  it("reads a Covers list below the line", () => {
    const plan = parsePlan(
      [
        "### BT-001: Hug",
        "Covers:",
        "- CB-001",
        "- DP-003",
        "",
        "Typical duration:",
        "- 1 minute",
      ].join("\n"),
    );
    assert.deepEqual(plan.get("BT-001")?.covers, ["CB-001", "DP-003"]);
  });

  it("keeps the items apart and ignores other headings", () => {
    const plan = parsePlan(
      [
        "## Core",
        "### CB-001: A",
        "Covers: ZZ-999",
        "## Next",
        "Covers: ZZ-998",
        "### CB-002: B",
        "no covers",
      ].join("\n"),
    );
    assert.deepEqual([...plan.keys()], ["CB-001", "CB-002"]);
    assert.deepEqual(plan.get("CB-001")?.covers, ["ZZ-999"]);
    assert.deepEqual(plan.get("CB-002")?.covers, []);
  });

  it("does not take a heading without an ID for an item", () => {
    assert.equal(parsePlan("### Notes\nCovers: CB-001").size, 0);
  });
});

describe("planProblems", () => {
  const plan = parsePlan("### BT-001: A\n### OP-002: B\n### CB-001: C\n### CT-001: D");

  it("asks for a scenario for every automated item", () => {
    const problems = planProblems(
      plan,
      new Map([["BT-001", ["bt-001.scenario.ts"]]]),
      ["BT", "OP"],
      "T.md",
    );
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /OP-002 \(T\.md:2\) has no scenario/);
  });

  it("reports an id that two files define", () => {
    const owners = new Map([
      ["BT-001", ["a.scenario.ts", "b.scenario.ts"]],
      ["OP-002", ["c.scenario.ts"]],
    ]);
    assert.match(
      planProblems(plan, owners, ["BT", "OP"], "T.md").join("\n"),
      /BT-001 is defined 2 times/,
    );
  });

  it("is quiet when everything has its scenario", () => {
    const owners = new Map([
      ["BT-001", ["a"]],
      ["OP-002", ["b"]],
    ]);
    assert.deepEqual(planProblems(plan, owners, ["BT", "OP"], "T.md"), []);
  });
});
