import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-lua";
import Parser from "tree-sitter";

test("Node.js parses a long string and exposes function captures and chunk metadata", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);
  const source = "function sample(s) return s:match [=[(%d+)]=] end";
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "chunk");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.ok(
    language.nodeTypeInfo.some((node) => node.named && node.type === "chunk"),
  );
  const captures = new Parser.Query(
    language,
    language.HIGHLIGHTS_QUERY,
  ).captures(root);
  assert.deepEqual(
    captures.filter((c) => c.name === "function").map((c) => c.node.text),
    ["sample"],
  );
  assert.deepEqual(
    captures.filter((c) => c.name === "string").map((c) => c.node.text),
    ["(%d+)"],
  );
});
