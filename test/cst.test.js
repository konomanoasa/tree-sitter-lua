import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import { buildParser, runTreeSitter } from "../scripts/tree-sitter.js";
import { snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

test("published field metadata describes ordinary expressions and pattern literals", () => {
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
    ["short_string.pattern", false, false, "pattern"],
    ["long_string.pattern", false, false, "pattern"],
    ["pattern_item.class", true, false, "pattern_class_escape"],
    ["pattern_item.quantifier", false, false, "+"],
  ]) {
    const field = fields.get(path);
    assert.ok(field, String(path));
    assert.deepEqual([field.required, field.multiple], [required, multiple]);
    assert.ok(
      field.types.some((type) => type.type === child),
      String(path),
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

test("invalid UTF-8 in Lua tokens and pattern literals triggers standard recovery", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "lua-utf8-"));
  const library = join(
    scratch.path,
    process.platform === "win32" ? "lua.dll" : "lua.so",
  );
  buildParser(library);
  const file = join(scratch.path, "bytes.lua");
  for (const [prefix, suffix] of [
    ["", ""],
    ["#x", "\r\nreturn 1"],
    ["--x", "\nreturn 1"],
    ["--[=[x", "y]=]"],
    ["return [=[", "]=]"],
    ["return '�\0", "'"],
    ["s:match('%", "')"],
    ["s:match [=[", "]=]"],
  ]) {
    writeFileSync(
      file,
      Buffer.concat([
        Buffer.from(prefix),
        Buffer.from([0xff]),
        Buffer.from(suffix),
      ]),
    );
    const result = runTreeSitter([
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
