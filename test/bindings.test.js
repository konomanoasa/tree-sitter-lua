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

test("the packaged language exposes the missing end at the do statement's EOF", () => {
  const parser = new Parser();
  parser.setLanguage(lua);
  const issue = parser
    .parse("do x=1")
    .rootNode.namedChild(0)
    ?.childForFieldName("issue");
  assert.ok(issue);
  assert.deepEqual(
    [
      issue.type,
      issue.namedChild(0)?.type,
      issue.namedChild(0)?.namedChild(0)?.type,
      issue.startIndex,
      issue.endIndex,
    ],
    ["syntax_issue", "incomplete_syntax", "missing_end", 6, 6],
  );
  assert.ok(
    lua.nodeTypeInfo.some((node) => node.type === "syntax_issue" && node.named),
  );
});

test("published node types distinguish singular expression fields, repeated names and issues", () => {
  const fields = new Map();
  for (const node of lua.nodeTypeInfo) {
    if (!("fields" in node)) continue;
    for (const [name, field] of Object.entries(node.fields)) {
      const path = `${node.type}.${name}`;
      assert.equal(
        field.types.some((child) => child.type === "syntax_issue"),
        name === "issue",
        path,
      );
      fields.set(path, field);
    }
  }
  for (const [path, required, multiple, child] of [
    ["binary_expression.left", false, false, "identifier"],
    ["binary_expression.right", false, false, "binary_expression"],
    ["function_call.function", true, false, "field_expression"],
    ["function_name.table", false, true, "identifier"],
    ["binary_expression.issue", false, true, "syntax_issue"],
  ]) {
    const field = fields.get(path);
    assert.ok(field);
    assert.equal(field.required, required);
    assert.equal(field.multiple, multiple);
    assert.ok(field.types.some((type) => type.named && type.type === child));
  }
});
