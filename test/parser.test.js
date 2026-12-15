import assert from "node:assert/strict";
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
