import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser, snapshot } from "./support/parser.js";

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

for (const { name, initial, edits } of [
  {
    name: "changing the method name and plain option reclassifies the preceding literal",
    initial: 's:find("%d+",1)',
    edits: [
      { index: 14, removed: "", inserted: ",true", hasError: false },
      { index: 14, removed: ",true", inserted: "", hasError: false },
      { index: 2, removed: "find", inserted: "read", hasError: false },
      { index: 2, removed: "read", inserted: "match", hasError: false },
    ],
  },
  {
    name: "removing and restoring a set closer after a quoted bracket reclassifies the literal",
    initial: 's:match("[!-%]]")',
    edits: [
      { index: 14, removed: "]", inserted: "", hasError: false },
      { index: 14, removed: "", inserted: "]", hasError: false },
    ],
  },
  {
    name: "repairing an escaped capture restores a pattern in the original source ranges",
    initial: String.raw`s:match("\u{28}%d+)")`,
    edits: [
      { index: 13, removed: "8", inserted: "9", hasError: false },
      { index: 13, removed: "9", inserted: "8", hasError: false },
      { index: 19, removed: '"', inserted: "", hasError: true },
      { index: 19, removed: "", inserted: '"', hasError: false },
    ],
  },
  {
    name: "adding, moving and removing the hash line reparses the file boundary",
    initial: "return #t",
    edits: [
      { index: 0, removed: "", inserted: "#!lua\n", hasError: false },
      { index: 5, removed: "\n", inserted: "", hasError: false },
      { index: 5, removed: "", inserted: "\n", hasError: false },
      { index: 0, removed: "", inserted: "\n", hasError: true },
      { index: 0, removed: "\n", inserted: "", hasError: false },
      { index: 0, removed: "#!lua\n", inserted: "", hasError: false },
    ],
  },
  {
    name: "editing radix and exponent boundaries regroups digits after a repair",
    initial: "return 0X1.fp+2",
    edits: [
      { index: 13, removed: "+", inserted: "", hasError: false },
      { index: 12, removed: "p", inserted: "e", hasError: false },
      { index: 12, removed: "", inserted: " ", hasError: true },
      { index: 12, removed: " ", inserted: "", hasError: false },
      { index: 7, removed: "0X", inserted: "", hasError: true },
      { index: 9, removed: "f", inserted: "", hasError: false },
      { index: 10, removed: "", inserted: "-", hasError: false },
    ],
  },
  {
    name: "editing a Unicode escape across its limit and closing brace restores its children",
    initial: "return '\\u{7fffffff}'",
    edits: [
      { index: 11, removed: "7", inserted: "8", hasError: true },
      { index: 11, removed: "8", inserted: "0007", hasError: false },
      { index: 22, removed: "}", inserted: "", hasError: true },
      { index: 22, removed: "", inserted: "}", hasError: false },
      { index: 9, removed: "u{0007fffffff}", inserted: "x41", hasError: false },
    ],
  },
  {
    name: "repairing the closer after increasing a long string's bracket level",
    initial: "return [=[x]=]",
    edits: [
      {
        index: 8,
        removed: "",
        inserted: "=",
        hasError: true,
      },
      {
        index: 14,
        removed: "",
        inserted: "=",
        hasError: false,
      },
    ],
  },
  {
    name: "repairing a long comment restores the following return statement",
    initial: "--[=[x]=]\nreturn x",
    edits: [
      {
        index: 3,
        removed: "",
        inserted: "=",
        hasError: true,
      },
      {
        index: 9,
        removed: "",
        inserted: "=",
        hasError: false,
      },
    ],
  },
  {
    name: "inserting and removing a semicolon changes call ownership across a newline",
    initial: "f()\n(g)()",
    edits: [
      {
        index: 3,
        removed: "",
        inserted: ";",
        hasError: false,
      },
      {
        index: 3,
        removed: ";",
        inserted: "",
        hasError: false,
      },
    ],
  },
  {
    name: "removing a semicolon after consecutive long comments joins the calls",
    initial: "f()--[[]]--[=[x]=];(g)()",
    edits: [{ index: 18, removed: ";", inserted: "", hasError: false }],
  },
  {
    name: "extending a comparison to a shift after a long comment changes precedence",
    initial: "return a < true--[=[c]=]>z",
    edits: [{ index: 25, removed: "", inserted: ">", hasError: false }],
  },
  {
    name: "an index after a long comment becomes a long string argument and back",
    initial: "return t--[[c]][k]",
    edits: [
      { index: 16, removed: "k", inserted: "=[k]=", hasError: false },
      { index: 16, removed: "=[k]=", inserted: "k", hasError: false },
    ],
  },
  {
    name: "splitting a name after a long comment turns the next call into an operand",
    initial: "x = a--[[c]] order()",
    edits: [
      { index: 15, removed: "", inserted: " ", hasError: false },
      { index: 15, removed: " ", inserted: "", hasError: false },
    ],
  },
  {
    name: "a parameter inserted after a long comment extends the existing name list",
    initial: "function f(a--[[]]) end",
    edits: [{ index: 18, removed: "", inserted: ",b", hasError: false }],
  },
  {
    name: "replacing a method colon with a dot changes the call target",
    initial: "return t:m(1)",
    edits: [
      {
        index: 8,
        removed: ":",
        inserted: ".",
        hasError: false,
      },
    ],
  },
  {
    name: "removing and restoring a function terminator repairs its outer block",
    initial: "function f() return '雪' end\nf()",
    edits: [
      {
        index: 24,
        removed: "end",
        inserted: "",
        hasError: true,
      },
      {
        index: 24,
        removed: "",
        inserted: "end",
        hasError: false,
      },
    ],
  },
]) {
  test(name, () => {
    const parser = createParser();
    let source = initial;
    let tree = parser.parse(source);
    assert.equal(tree.rootNode.hasError, false);
    for (const { index, removed, inserted, hasError } of edits) {
      assert.equal(source.slice(index, index + removed.length), removed);
      const next =
        source.slice(0, index) +
        inserted +
        source.slice(index + removed.length);
      tree.edit({
        startIndex: index,
        oldEndIndex: index + removed.length,
        newEndIndex: index + inserted.length,
        startPosition: point(source, index),
        oldEndPosition: point(source, index + removed.length),
        newEndPosition: point(next, index + inserted.length),
      });
      tree = parser.parse(next, tree);
      source = next;
      assert.equal(tree.rootNode.hasError, hasError, source);
      if (!hasError) {
        const fresh = createParser().parse(source).rootNode;
        assert.equal(fresh.hasError, false);
        assert.deepEqual(snapshot(tree.rootNode), snapshot(fresh), source);
      }
    }
  });
}

test("edits beyond the token prefix leave the preceding long comment body unread", () => {
  for (const [source, removed, inserted] of [
    ["--[[notes]]\nfunctionality = 1", "ity", "ism"],
    ["--[[notes]]\nformat = 1", "at", "ula"],
    ['f--[[notes]]"arg"', "a", "b"],
    ["f--[[notes]][==[arg]==]", "a", "b"],
  ]) {
    const parser = createParser();
    const next = source.replace(removed, inserted);
    const start = source.indexOf(removed);
    const end = start + removed.length;
    const tree = parser.parse(source);
    tree.edit({
      startIndex: start,
      oldEndIndex: end,
      newEndIndex: start + inserted.length,
      startPosition: point(source, start),
      oldEndPosition: point(source, end),
      newEndPosition: point(next, start + inserted.length),
    });
    let earliestRead = next.length;
    const edited = parser.parse((index) => {
      earliestRead = Math.min(earliestRead, index);
      return next.slice(index);
    }, tree);
    assert.ok(
      earliestRead >= source.indexOf("]]"),
      `${source}: read at ${earliestRead}`,
    );
    assert.equal(edited.rootNode.hasError, false, next);
    assert.deepEqual(
      snapshot(edited.rootNode),
      snapshot(createParser().parse(next).rootNode),
      next,
    );
  }
});
