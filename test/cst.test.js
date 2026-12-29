import assert from "node:assert/strict";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import { snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

test("published metadata describes expression fields and ordinary string literals", () => {
  const fields = new Map();
  for (const node of lua.nodeTypeInfo) {
    if (!("fields" in node)) continue;
    for (const [name, field] of Object.entries(node.fields))
      fields.set(`${node.type}.${name}`, field);
  }
  for (const [path, required, multiple, child] of [
    ["binary_expression.left", true, false, "identifier"],
    ["binary_expression.right", true, false, "binary_expression"],
    ["function_call.function", true, false, "field_expression"],
    ["function_name.table", false, true, "identifier"],
  ]) {
    const field = fields.get(path);
    assert.ok(field, String(path));
    assert.deepEqual([field.required, field.multiple], [required, multiple]);
    assert.ok(
      field.types.some((type) => type.type === child),
      String(path),
    );
  }
  for (const type of ["short_string", "long_string"])
    assert.equal(fields.has(`${type}.pattern`), false);
  assert.equal(
    lua.nodeTypeInfo.some(
      ({ type }) => type === "pattern" || type.startsWith("pattern_"),
    ),
    false,
  );
});

test("declaration field lookups return only direct children", () => {
  const parser = createParser();
  for (const { source, type, field, expected } of [
    {
      source: "global <const> x",
      type: "global_declaration",
      field: "attribute",
      expected: null,
    },
    {
      source: "global <const> *",
      type: "global_declaration",
      field: "attribute",
      expected: "<const>",
    },
    {
      source: "global <const> *",
      type: "global_declaration",
      field: "name",
      expected: null,
    },
    {
      source: "global <const> x",
      type: "attribute_name_list",
      field: "attribute",
      expected: "<const>",
    },
    {
      source: "global x <const>",
      type: "attribute_name_list",
      field: "attribute",
      expected: null,
    },
    {
      source: "global x <const>",
      type: "attribute_name_list",
      field: "name",
      expected: null,
    },
    {
      source: "local <close> x",
      type: "attribute_name_list",
      field: "name",
      expected: null,
    },
    {
      source: "local x <close>",
      type: "attribute_name_list",
      field: "attribute",
      expected: null,
    },
    {
      source: "local x <close>",
      type: "attributed_name",
      field: "attribute",
      expected: "<close>",
    },
  ]) {
    const [node] = parser.parse(source).rootNode.descendantsOfType(type);
    assert.equal(
      node.childForFieldName(field)?.text ?? null,
      expected,
      `${source}: ${type}.${field}`,
    );
  }
});

test("fresh parses reproduce missing and erroneous structure with the same ranges", () => {
  for (const source of ["return 'x", "return [==[x]=]", "do return 1"]) {
    const first = createParser().parse(source).rootNode;
    const second = createParser().parse(source).rootNode;
    assert.ok(first.hasError, source);
    assert.deepEqual(snapshot(first), snapshot(second), source);
  }
});
