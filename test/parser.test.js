import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser } from "./support/parser.js";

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
