import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import Parser from "tree-sitter";
import { createTreeSitter, root } from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";

const query = new Parser.Query(lua, lua.HIGHLIGHTS_QUERY);

test("final captures distinguish block keywords, method roles, computed keys, strings, and comments", () => {
  const parts = [
    ["#", "comment"],
    ["!/usr/bin/env lua", "comment"],
    ["\n"],
    ["repeat", "keyword.repeat"],
    [" "],
    ["break", "keyword"],
    [" "],
    ["until", "keyword.repeat"],
    [" "],
    ["x", "variable"],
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
    ["\\", "string.escape"],
    ["065", "string.escape"],
    ["\\x", "string.escape"],
    ["41", "string.escape"],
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
    ["end", "keyword.function"],
    [";", "punctuation.delimiter"],
    ["\n"],
    ["if", "keyword.conditional"],
    [" "],
    ["x", "variable"],
    [" "],
    ["then", "keyword.conditional"],
    [" "],
    ["do", "keyword"],
    [" "],
    ["end", "keyword"],
    [" "],
    ["elseif", "keyword.conditional"],
    [" "],
    ["x", "variable"],
    [" "],
    ["then", "keyword.conditional"],
    [" "],
    ["else", "keyword.conditional"],
    [" "],
    ["end", "keyword.conditional"],
    ["\n"],
    ["while", "keyword.repeat"],
    [" "],
    ["x", "variable"],
    [" "],
    ["do", "keyword.repeat"],
    [" "],
    ["end", "keyword.repeat"],
    ["\n"],
    ["for", "keyword.repeat"],
    [" "],
    ["x", "variable"],
    ["=", "operator"],
    ["1", "number"],
    [",", "punctuation.delimiter"],
    ["2", "number"],
    [" "],
    ["do", "keyword.repeat"],
    [" "],
    ["end", "keyword.repeat"],
    ["\n"],
    ["for", "keyword.repeat"],
    [" "],
    ["x", "variable"],
    [" "],
    ["in", "keyword.repeat"],
    [" "],
    ["x", "variable"],
    [" "],
    ["do", "keyword.repeat"],
    [" "],
    ["end", "keyword.repeat"],
    ["\n"],
    ["t", "variable"],
    [":", "punctuation.delimiter"],
    ["match", "function.method.call"],
    ["(", "punctuation.bracket"],
    ["'", "punctuation.delimiter"],
    ["(%d+)", "string"],
    ["\\n", "string.escape"],
    ["'", "punctuation.delimiter"],
    [")", "punctuation.bracket"],
    [" "],
    ["--", "comment"],
    [" tail", "comment"],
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

test("adjacent comments and a long string keep distinct delimiter leaves", () => {
  const source = "-- a\n--[==[]==]return [[]]";
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    query.captures(root).map(({ name, node }) => [name, node.type, node.text]),
    [
      ["comment", "comment_marker", "--"],
      ["comment", "comment_content", " a"],
      ["comment", "--", "--"],
      ["comment", "[", "["],
      ["comment", "bracket_level", "=="],
      ["comment", "[", "["],
      ["comment", "]", "]"],
      ["comment", "bracket_level", "=="],
      ["comment", "]", "]"],
      ["keyword.return", "return", "return"],
      ["punctuation.delimiter", "[", "["],
      ["punctuation.delimiter", "[", "["],
      ["punctuation.delimiter", "]", "]"],
      ["punctuation.delimiter", "]", "]"],
    ],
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
    ["goto break", "break", "keyword"],
    ["while x do f()", "do", "keyword.repeat"],
    ["end", "end", "keyword"],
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

test("the CLI accepts every highlight capture in the Lua query", () => {
  using runner = createTreeSitter();
  const config = JSON.parse(
    readFileSync(join(root, ".tsqueryrc.json"), "utf8"),
  );
  const captures = join(runner.directory, "captures.txt");
  writeFileSync(
    captures,
    `${Object.keys(config.valid_captures.highlights).join("\n")}\n`,
  );
  const source = join(runner.directory, "sample.lua");
  writeFileSync(source, "return 1\n");
  const result = runner.run([
    "highlight",
    "--check",
    "--captures-path",
    captures,
    "--scope",
    "source.lua",
    "--config-path",
    runner.configPath,
    "--quiet",
    source,
  ]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
