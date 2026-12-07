import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import Parser from "tree-sitter";
import { root, runTreeSitter } from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";

const query = new Parser.Query(lua, lua.HIGHLIGHTS_QUERY);

test("final captures distinguish method roles, computed keys, strings, and comments", () => {
  const parts = [
    ["#!/usr/bin/env lua", "comment"],
    ["\n"],
    ["function", "keyword.function"],
    [" "],
    ["t", "variable"],
    [":", "punctuation.delimiter"],
    ["m", "function.method"],
    ["(", "punctuation.bracket"],
    ["x", "variable.parameter"],
    [",", "punctuation.delimiter"],
    ["...", "punctuation.special"],
    ["args", "variable.parameter"],
    [")", "punctuation.bracket"],
    [" "],
    ["return", "keyword.return"],
    [" "],
    ["{", "punctuation.bracket"],
    ["x", "property"],
    ["=", "operator"],
    ['"', "punctuation.delimiter"],
    ["--", "string"],
    ["\\n", "string.escape"],
    ["\\u", "string.escape"],
    ["{", "string.escape"],
    ["0041", "string.escape"],
    ["}", "string.escape"],
    ['"', "punctuation.delimiter"],
    [",", "punctuation.delimiter"],
    ["[", "punctuation.bracket"],
    ["x", "variable"],
    ["]", "punctuation.bracket"],
    ["=", "operator"],
    ["0X", "number"],
    ["1a", "number"],
    [".", "number"],
    ["f", "number"],
    ["P", "number"],
    ["+", "number"],
    ["02", "number"],
    ["-", "operator"],
    [".", "number"],
    ["5", "number"],
    ["E", "number"],
    ["-", "number"],
    ["3", "number"],
    ["}", "punctuation.bracket"],
    [" "],
    ["end", "keyword"],
    [";", "punctuation.delimiter"],
    [" "],
    ["t", "variable"],
    [":", "punctuation.delimiter"],
    ["m", "function.method.call"],
    ["(", "punctuation.bracket"],
    [")", "punctuation.bracket"],
    [" "],
    ["-- tail", "comment"],
    ["\n"],
    ["--[=[", "comment"],
    ["body", "comment"],
    ["]=]", "comment"],
    [" "],
    ["t", "variable"],
    [".", "punctuation.delimiter"],
    ["f", "function.call"],
    ["[=[", "punctuation.delimiter"],
    ["body", "string"],
    ["]=]", "punctuation.delimiter"],
  ];
  const source = parts.map(([text]) => text).join("");
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const actual = Array(source.length).fill("");
  for (const { name, node } of query.captures(root)) {
    assert.equal(node.childCount, 0);
    actual.fill(name, node.startIndex, node.endIndex);
  }
  assert.deepEqual(
    actual,
    parts.flatMap(([text, name = ""]) => Array(text.length).fill(name)),
  );
});

test("incomplete syntax highlights only leaves present in the source", () => {
  const parser = createParser();
  for (const [source, text, expectedName] of [
    ['return "x\\n', "\\n", "string.escape"],
    ['return "\\u{0041}', "0041", "string.escape"],
    ["return [=[x", "x", "string"],
    ["--[=[x", "x", "comment"],
    ["return (1", "(", "punctuation.bracket"],
    ["return (0x1p+2", "+", "number"],
    ["local <const x = 1", "<", "punctuation.bracket"],
    ["do f()", "f", "function.call"],
    ["function () end", "function", "keyword.function"],
    ["::target", "target", "label"],
    ["t:()", "(", "punctuation.bracket"],
    ["goto break", "break", "keyword.repeat"],
  ]) {
    const root = parser.parse(source).rootNode;
    assert.ok(root.hasError, source);
    const captures = query.captures(root);
    assert.ok(
      captures.some(
        ({ name, node }) => name === expectedName && node.text === text,
      ),
      source,
    );
    for (const { name, node } of captures) {
      assert.ok(
        node.endIndex > node.startIndex,
        `${source} produced an empty @${name}`,
      );
      assert.equal(node.childCount, 0);
      assert.equal(node.text, source.slice(node.startIndex, node.endIndex));
    }
  }
});

test("pattern leaves and ordinary string bodies get their contextual captures", () => {
  const source = String.raw`s:match('^a(%d+)%.\x25s?$'); s:find('%d+', 1, true)`;
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const colors = Array(source.length).fill("");
  for (const { name, node } of query.captures(root)) {
    assert.equal(node.childCount, 0);
    colors.fill(name, node.startIndex, node.endIndex);
  }
  const first = source.indexOf("'") + 1;
  const last = source.indexOf("'", first);
  assert.deepEqual(colors.slice(first, last), [
    "operator",
    "string.regexp",
    "punctuation.bracket",
    "character.special",
    "character.special",
    "operator",
    "punctuation.bracket",
    "string.escape",
    "string.escape",
    ...Array(4).fill("string.escape"),
    "character.special",
    "operator",
    "operator",
  ]);
  const plain = source.lastIndexOf("%d+");
  assert.deepEqual(colors.slice(plain, plain + 3), [
    "string",
    "string",
    "string",
  ]);
});

test("the CLI accepts every highlight capture in the Lua query", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "lua-highlight-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = JSON.parse(
    readFileSync(join(root, ".tsqueryrc.json"), "utf8"),
  );
  const captures = join(directory, "captures.txt");
  writeFileSync(
    captures,
    `${Object.keys(config.valid_captures.highlights).join("\n")}\n`,
  );
  const source = join(directory, "sample.lua");
  writeFileSync(source, "return 1\n");
  const result = runTreeSitter([
    "highlight",
    "--check",
    "--captures-path",
    captures,
    "--grammar-path",
    root,
    "--quiet",
    source,
  ]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
