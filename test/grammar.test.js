import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

test("spaces and comments cannot separate parts of a numeral, Unicode escape or short string", () => {
  const parser = createParser();
  for (const source of [
    "return 0x 1",
    "return 0x .5",
    "return .--[[gap]]5",
    "return 1 .2",
    "return 1 e+2",
    "return 0x1p +2",
    "return 1E+--[[gap]]2",
    "return '\\u {41}'",
    "return '\\u{--[[gap]]41}'",
    "return '\\u{41 }'",
    "return 'a\n'",
    "return 'a\n--[[gap]]'",
    "return '\\x41\n'",
  ]) {
    assert.ok(parser.parse(source).rootNode.hasError, source);
  }
});

test("a name, keyword or operator touching a numeral leaves a visible error", () => {
  const isVisible = (node) =>
    node.isError || node.isMissing || node.children.some(isVisible);
  const parser = createParser();
  for (const source of [
    "x = 1y = 2",
    "x = 1break",
    "x = 1.y = 2",
    "x = .5f()",
    "x = .5..y",
    "x = 1e=2",
    "x = 0x=2",
    "x = 0x1p'a'",
  ]) {
    assert.ok(isVisible(parser.parse(source).rootNode), source);
  }
});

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
