import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser, snapshot } from "./support/parser.js";

test("a file header preserves NUL and lone CR, and ends before CRLF or at EOF", () => {
  const parser = createParser();
  const header = "#雪\0a\rb";
  const source = `\uFEFF${header}\r\nreturn 1`;
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  const [line, statement] = root.namedChildren;
  assert.deepEqual(
    [line.type, line.text, line.startIndex, line.endIndex],
    ["hash_line", header, 1, 1 + header.length],
  );
  assert.equal(statement.type, "return_statement");
  assert.equal(statement.startIndex, source.indexOf("return"));
  assert.deepEqual(statement.startPosition, { row: 1, column: 0 });

  const only = parser.parse(`${header}\r`).rootNode;
  assert.equal(only.hasError, false);
  assert.deepEqual(
    only.namedChildren.map((node) => [node.type, node.text]),
    [["hash_line", `${header}\r`]],
  );
});

test("fresh parses reproduce missing and erroneous structure with the same ranges", () => {
  for (const source of ["return 'x", "return [==[x]=]", "do return 1"]) {
    const first = createParser().parse(source).rootNode;
    const second = createParser().parse(source).rootNode;
    assert.ok(first.hasError, source);
    assert.deepEqual(snapshot(first), snapshot(second), source);
  }
});

test("spaces and comments cannot separate parts of a numeral or Unicode escape", () => {
  const parser = createParser();
  for (const source of [
    "return 0x 1",
    "return .--[[gap]]5",
    "return 1 .2",
    "return 1 e+2",
    "return 0x1p +2",
    "return 1E+--[[gap]]2",
    "return '\\u {41}'",
    "return '\\u{--[[gap]]41}'",
    "return '\\u{41 }'",
  ]) {
    assert.ok(parser.parse(source).rootNode.hasError, source);
  }
});

test("NUL and noninitial BOM remain in string and comment leaves at their original positions", () => {
  for (const [source, type, text] of [
    ["return 'a\0b'", "string_content", "a\0b"],
    ["return [=[\uFEFF\0]=]", "string_content", "\uFEFF\0"],
    ["--[=[a\0b]=]\nreturn 1", "comment_content", "a\0b"],
    ["--a\0b\nreturn 1", "short_comment", "--a\0b"],
  ]) {
    const root = createParser().parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [leaf] = root.descendantsOfType(type);
    assert.equal(leaf.text, text);
    assert.equal(leaf.startIndex, source.indexOf(text));
    assert.equal(leaf.endIndex, leaf.startIndex + text.length);
  }
  for (const source of ["return\0 1", "return 1;\0", "return \uFEFF1"]) {
    assert.ok(createParser().parse(source).rootNode.hasError, source);
  }
});
