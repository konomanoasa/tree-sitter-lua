import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

test("call names, argument positions and find options preserve the same string content", () => {
  const parser = createParser();
  for (const source of [
    'f("%d+")',
    'string.match(s, "%d+")',
    'obj:match("%d+")',
    'string.gmatch(s, "%d+")',
    'obj:gsub("%d+", replacement)',
    'string.find(s, ("%d+"), 1, false)',
    'string.find(s, ("%d+"), 1, true)',
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [literal] = root.descendantsOfType("short_string");
    assert.deepEqual(
      literal.namedChildren.map((node) => [node.type, node.text]),
      [["string_content", "%d+"]],
      source,
    );
  }
});

for (const line of ["f(a, )", "f { x = }"]) {
  test(`thousands of lines of ${line} parse on a small stack`, () => {
    const worker = `
    import { writeSync } from "node:fs";
    import { createParser } from "${import.meta.resolve("./support/parser.js")}";
    const source = ${JSON.stringify(`${line}\n`)}.repeat(20_000);
    const { endIndex, hasError } = createParser().parse(source).rootNode;
    writeSync(1, JSON.stringify({ hasError, all: endIndex === source.length }));`;
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { Worker } from "node:worker_threads";
      new Worker(${JSON.stringify(worker)}, {
        eval: true,
        resourceLimits: { stackSizeMb: 1 },
      });`,
      ],
      { encoding: "utf8" },
    );
    assert.ifError(result.error);
    assert.equal(result.signal, null, result.stderr);
    assert.equal(result.stdout, '{"hasError":true,"all":true}', result.stderr);
  });
}
