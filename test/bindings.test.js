import assert from "node:assert/strict";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import Parser from "tree-sitter";

test("the Node binding parses a long string and exposes function captures and chunk metadata", () => {
  const parser = new Parser();
  parser.setLanguage(lua);
  const source = "function sample() return [=[text]=] end";
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "chunk");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.ok(
    lua.nodeTypeInfo.some((node) => node.named && node.type === "chunk"),
  );
  const captures = new Parser.Query(lua, lua.HIGHLIGHTS_QUERY).captures(root);
  assert.deepEqual(
    captures.filter((c) => c.name === "function").map((c) => c.node.text),
    ["sample"],
  );
});
