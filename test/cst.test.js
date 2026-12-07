import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import { buildParser, runTreeSitter } from "../scripts/tree-sitter.js";
import { createParser, snapshot } from "./support/parser.js";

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

test("pattern arguments follow the call spelling, argument position and plain option", () => {
  const parser = createParser();
  for (const { source, expected } of [
    { source: 'string.match(s, "(%d+)")', expected: ["(%d+)"] },
    { source: "s:match [=[%d+]=]", expected: ["%d+"] },
    { source: "s:gsub('%d+', '%1')", expected: ["%d+"] },
    { source: "string.find(s, (('%d+')), init, false)", expected: ["%d+"] },
    { source: "s:find('%d+', (options()))", expected: ["%d+"] },
    { source: "s:find('%d+', options())", expected: [] },
    { source: "s:find('%d+', 1, nil)", expected: ["%d+"] },
    { source: "s:find('%d+', 1, flag)", expected: [] },
    { source: "s:find('%d+', 1, 0)", expected: [] },
    { source: "s:find('%d+', 1, true)", expected: [] },
    { source: "s:match '['", expected: [] },
    { source: "string.match(s, '%d+' .. p)", expected: [] },
    { source: "local p = '%d+'; t.match(s, '%d+')", expected: [] },
    { source: "return {string=1, match=2}", expected: [] },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const bodies = root
      .descendantsOfType(["short_string", "long_string"])
      .flatMap((node) =>
        node.childrenForFieldName("pattern").map((body) => body.text),
      );
    assert.deepEqual(bodies, expected, source);
  }
  const root = parser.parse('string.match(s, "(%d+)")').rootNode;
  for (const [type, [start, end]] of Object.entries({
    short_string: [16, 23],
    pattern_capture: [17, 22],
    pattern_item: [18, 21],
    pattern_class_escape: [18, 20],
  })) {
    const [node] = root.descendantsOfType(type);
    assert.deepEqual([node.startIndex, node.endIndex], [start, end]);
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

test("pattern escapes preserve source spelling and apply the Lua literal's decoding rules", () => {
  const parser = createParser();
  for (const { literal, escapes, classes } of [
    {
      literal: String.raw`"\x25d+"`,
      escapes: [String.raw`\x25`],
      classes: [String.raw`\x25d`],
    },
    {
      literal: String.raw`'\037d+'`,
      escapes: [String.raw`\037`],
      classes: [String.raw`\037d`],
    },
    {
      literal: String.raw`'\u{0025}d+'`,
      escapes: [String.raw`\u{0025}`],
      classes: [String.raw`\u{0025}d`],
    },
    {
      literal: String.raw`'%\z   d+'`,
      escapes: [String.raw`\z   `],
      classes: [String.raw`%\z   d`],
    },
    { literal: String.raw`[=[\x25d+]=]`, escapes: [], classes: [] },
  ]) {
    const root = parser.parse(`s:match(${literal})`).rootNode;
    assert.equal(root.hasError, false, literal);
    const [body] = root.descendantsOfType("pattern");
    assert.ok(body, literal);
    assert.deepEqual(
      body.descendantsOfType("escape_sequence").map((n) => n.text),
      escapes,
    );
    assert.deepEqual(
      body.descendantsOfType("pattern_class_escape").map((n) => n.text),
      classes,
    );
  }
  const [long] = parser
    .parse("s:match [=[\r\n雪+\r\n]=]")
    .rootNode.descendantsOfType("long_string");
  assert.equal(long.childForFieldName("pattern")?.text, "雪+\r\n");
  assert.deepEqual(
    long.descendantsOfType("pattern_character").map((n) => n.text),
    ["雪", "\r\n"],
  );
});

test("anchors and set delimiters depend on their pattern position", () => {
  const parser = createParser();
  for (const { source, anchors, characters } of [
    {
      source: 's:match("^a^b$c$")',
      anchors: ["^", "$"],
      characters: ["a", "^", "b", "$", "c"],
    },
    { source: 's:gmatch("^%a+$")', anchors: ["$"], characters: ["^"] },
    {
      source: 's:match("[]%-][-a][a-]")',
      anchors: [],
      characters: ["]", "-", "-", "a", "a", "-"],
    },
  ]) {
    const [body] = parser.parse(source).rootNode.descendantsOfType("pattern");
    assert.deepEqual(
      body.children.filter((n) => !n.isNamed).map((n) => n.text),
      anchors,
    );
    assert.deepEqual(
      body.descendantsOfType("pattern_character").map((n) => n.text),
      characters,
    );
  }
  for (const value of [
    "[",
    "%",
    "%b(",
    "%baa",
    "%f",
    "foo(",
    "foo)",
    "[a-%]",
  ]) {
    const root = parser.parse(`s:match("${value}")`).rootNode;
    assert.equal(root.hasError, false, value);
    assert.equal(root.descendantsOfType("pattern").length, 0, value);
  }
});

test("ranges preserve percent escapes as complete endpoints in the original string", () => {
  const parser = createParser();
  for (const [literal, start, end] of [
    ['"[!-%]]"', "!", "%]"],
    [String.raw`"[%-\x2d\u{25}]]"`, "%-", String.raw`\u{25}]`],
    ["[=[[%a-z]]=]", "%a", "z"],
  ]) {
    const root = parser.parse(`s:match(${literal})`).rootNode;
    assert.equal(root.hasError, false, literal);
    const [range] = root.descendantsOfType("pattern_range");
    assert.ok(range, literal);
    assert.equal(range.childForFieldName("start")?.text, start);
    assert.equal(range.childForFieldName("end")?.text, end);
    assert.equal(range.parent?.lastChild?.text, "]");
  }
});
