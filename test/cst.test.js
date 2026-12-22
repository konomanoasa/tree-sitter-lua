import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import { buildParser, createTreeSitter } from "../scripts/tree-sitter.js";
import { snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

test("isolated UTF-16 surrogates trigger recovery and split pairs stay intact", () => {
  const parser = createParser();
  for (const [before, after] of [
    ["#x", "\nreturn 1"],
    ["--a", "b\n"],
    ["--[[a", "b]]"],
    ["return [[a", "b]]"],
    ["return 'a", "b'"],
  ]) {
    for (const unit of ["\uD800", "\uDC00"]) {
      assert.equal(
        parser.parse(`${before}${unit}${after}`).rootNode.hasError,
        true,
      );
    }
    const source = `${before}😀${after}`;
    const split = parser.parse(source, null, { bufferSize: before.length + 2 });
    assert.equal(split.rootNode.hasError, false, source);
    assert.equal(
      split.rootNode.toString(),
      parser.parse(source).rootNode.toString(),
    );
    assert.equal(
      parser.parse(`${before}\uFFFD${after}`).rootNode.hasError,
      false,
    );
  }
});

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

test("NUL and noninitial BOM remain in string and comment leaves at their original positions", () => {
  for (const [source, type, text] of [
    ["return 'a\0b'", "string_content", "a\0b"],
    ["return [=[\uFEFF\0]=]", "string_content", "\uFEFF\0"],
    ["--[=[a\0b]=]\nreturn 1", "comment_content", "a\0b"],
    ["--a\0b\nreturn 1", "comment_content", "a\0b"],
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

test("invalid UTF-8 in Lua tokens triggers standard recovery", () => {
  using runner = createTreeSitter();
  const library = buildParser(runner);
  const file = join(runner.directory, "bytes.lua");
  for (const [prefix, suffix] of [
    ["", ""],
    ["#x", "\r\nreturn 1"],
    ["--x", "\nreturn 1"],
    ["--[=[x", "y]=]"],
    ["return [=[", "]=]"],
    ["return '�\0", "'"],
  ]) {
    writeFileSync(
      file,
      Buffer.concat([
        Buffer.from(prefix),
        Buffer.from([0xff]),
        Buffer.from(suffix),
      ]),
    );
    const result = runner.run([
      "parse",
      "--encoding",
      "utf8",
      "--lib-path",
      library,
      "--lang-name",
      "lua",
      file,
    ]);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /ERROR|MISSING/);
  }
});
