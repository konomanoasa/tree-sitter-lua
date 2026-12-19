import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  configuration,
  execute,
  referencePlatform,
  root,
  run,
  unpackNpmArchive,
} from "./support/build.js";

test("npm metadata matches the grammar and license", {
  skip: !referencePlatform,
}, () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(
    readFileSync(join(root, "package-lock.json"), "utf8"),
  );
  const { metadata } = configuration;
  assert.equal(pkg.name, "@konomanoasa/tree-sitter-lua");
  for (const key of ["version", "description", "license"])
    assert.equal(pkg[key], metadata[key], key);
  assert.equal(pkg.repository, `git+${metadata.links.repository}.git`);
  assert.equal(lock.packages[""].name, pkg.name);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.ok(
    readFileSync(join(root, "LICENSE"), "utf8").startsWith(
      `${pkg.license} License`,
    ),
  );
  assert.equal(configuration.grammars[0].highlights, "queries/highlights.scm");
});

test("Grammar names, scopes, paths and file types match the supported languages", () => {
  assert.deepEqual(
    configuration.grammars.map(
      ({ name, scope, path, "file-types": fileTypes }) => [
        name,
        scope,
        path,
        fileTypes,
      ],
    ),
    [["lua", "source.lua", ".", ["lua"]]],
  );
});

function checkGenerated(directory, expectedStatus) {
  return execute(
    process.execPath,
    ["scripts/check-generated.js"],
    directory,
    expectedStatus,
  ).stderr;
}

test("generation reports stale and missing files without rewriting them", {
  skip: !referencePlatform,
}, () => {
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(join(cache, "generated-check-"));
  try {
    const paths = new Set(["package.json", "scripts", "tree-sitter.json"]);
    for (const { path, "external-files": files } of configuration.grammars) {
      paths.add(join(path, "grammar.js"));
      paths.add(join(path, "src"));
      for (const file of files ?? []) paths.add(file);
    }
    for (const path of paths)
      cpSync(join(root, path), join(directory, path), { recursive: true });

    checkGenerated(directory, 0);
    const staleFiles = configuration.grammars.map(({ path }) =>
      join(path, "src", "node-types.json"),
    );
    const missingFiles = configuration.grammars.map(({ path }) =>
      join(path, "src", "parser.c"),
    );
    for (const file of staleFiles) appendFileSync(join(directory, file), "\n");
    for (const file of missingFiles) rmSync(join(directory, file));

    const diagnostic = checkGenerated(directory, 1);
    for (const file of staleFiles) {
      assert.ok(diagnostic.includes(file), diagnostic);
      assert.equal(
        readFileSync(join(directory, file), "utf8"),
        `${readFileSync(join(root, file), "utf8")}\n`,
      );
    }
    for (const file of missingFiles) {
      assert.ok(diagnostic.includes(file), diagnostic);
      assert.equal(existsSync(join(directory, file)), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("fuzz-all fails when a corpus tree differs from its expectation", () => {
  const directory = mkdtempSync(join(tmpdir(), "lua-fuzz-"));
  try {
    cpSync(join(root, "src"), join(directory, "src"), { recursive: true });
    copyFileSync(
      join(root, "tree-sitter.json"),
      join(directory, "tree-sitter.json"),
    );
    copyFileSync(join(root, "package.json"), join(directory, "package.json"));
    mkdirSync(join(directory, "scripts"));
    const script = join(directory, "scripts", "tree-sitter.js");
    copyFileSync(join(root, "scripts", "tree-sitter.js"), script);
    symlinkSync(
      join(root, "node_modules"),
      join(directory, "node_modules"),
      "junction",
    );
    const corpus = join(directory, "test", "corpus");
    mkdirSync(corpus, { recursive: true });
    writeFileSync(
      join(corpus, "semicolon.txt"),
      "==================\nA semicolon forms an empty statement\n==================\n\n;\n\n---\n\n(chunk)\n",
    );
    const result = spawnSync(
      process.execPath,
      [script, "fuzz-all", "--iterations", "0"],
      { cwd: directory, encoding: "utf8" },
    );
    assert.ifError(result.error);
    assert.match(result.stderr, /1 lua corpus tests failed fuzzing/);
    assert.equal(result.status, 1, result.stdout + result.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function assertArchiveGrammars(source, directory) {
  const generated = join(directory, "generated");
  const cliPackage = dirname(
    fileURLToPath(import.meta.resolve("tree-sitter-cli/package.json")),
  );
  const modules = join(directory, "node_modules");
  mkdirSync(modules);
  symlinkSync(cliPackage, join(modules, "tree-sitter-cli"), "junction");
  run(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      "import { generateParser } from './scripts/tree-sitter.js'; generateParser(process.argv[1]);",
      generated,
    ],
    source,
  );
  for (const { path } of configuration.grammars) {
    for (const file of ["grammar.json", "node-types.json", "parser.c"]) {
      const relative = join(path, "src", file);
      assert.ok(
        readFileSync(join(generated, relative)).equals(
          readFileSync(join(source, relative)),
        ),
        `npm archive differs after generation: ${relative}`,
      );
    }
  }
}

test("npm archives contain reproducible grammars for every language", () => {
  const directory = mkdtempSync(join(tmpdir(), "grammar-dist-"));
  try {
    const source = unpackNpmArchive(directory);
    assertArchiveGrammars(source, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
