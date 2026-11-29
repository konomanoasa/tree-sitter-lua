import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assertMetadata,
  checkMetadata,
  configuration,
  root,
  run,
} from "./support/build.js";

test("the npm package and grammar configuration identify the same Lua language and query", {
  skip: !checkMetadata,
}, () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.name, "@konomanoasa/tree-sitter-lua");
  assertMetadata(
    pkg.version,
    pkg.description,
    pkg.license,
    pkg.repository.replace(/^git[+]/, "").replace(/[.]git$/, ""),
  );
  assert.deepEqual(
    configuration.grammars.map(({ name, scope, highlights }) => [
      name,
      scope,
      highlights,
    ]),
    [["lua", "source.lua", "queries/highlights.scm"]],
  );
});

test("regenerating with the pinned CLI reproduces the shipped parser, metadata, and headers", {
  skip: !checkMetadata,
}, () => {
  run(process.execPath, ["scripts/check-generated.js"]);
});

test("the fuzz command fails when a corpus tree differs from its expectation", () => {
  const directory = mkdtempSync(join(tmpdir(), "lua-fuzz-"));
  try {
    cpSync(join(root, "src"), join(directory, "src"), { recursive: true });
    copyFileSync(
      join(root, "tree-sitter.json"),
      join(directory, "tree-sitter.json"),
    );
    const corpus = join(directory, "test", "corpus");
    mkdirSync(corpus, { recursive: true });
    writeFileSync(
      join(corpus, "semicolon.txt"),
      "========\nSemicolon\n========\n\n;\n\n---\n\n(chunk)\n",
    );
    const result = spawnSync(
      process.execPath,
      [
        join(root, "scripts", "tree-sitter.js"),
        "fuzz",
        "--grammar-path",
        ".",
        "--iterations",
        "0",
      ],
      { cwd: directory, encoding: "utf8" },
    );
    assert.ifError(result.error);
    assert.match(result.stderr, /1 lua corpus tests failed fuzzing/);
    assert.equal(result.status, 1, result.stdout + result.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
