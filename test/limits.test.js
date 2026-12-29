import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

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
