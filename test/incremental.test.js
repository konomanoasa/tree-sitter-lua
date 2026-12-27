import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "./support/cst.js";
import { createParser } from "./support/parser.js";

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

for (const { name, initial, edits } of [
  {
    name: "editing local close attributes keeps the declaration intact",
    initial: "local <close> a, b<const> = x, y",
    edits: [
      { startIndex: 18, remove: "<const>", insert: "", hasError: false },
      { startIndex: 18, remove: "", insert: "<close>", hasError: false },
      { startIndex: 24, remove: ">", insert: "", hasError: true },
      { startIndex: 24, remove: "", insert: ">", hasError: false },
    ],
  },
  {
    name: "losing and restoring a hex digit leaves the following text intact",
    initial: 'return "\\x41Z"',
    edits: [
      { startIndex: 11, remove: "1", insert: "", hasError: true },
      { startIndex: 11, remove: "", insert: "1", hasError: false },
    ],
  },
  {
    name: "removing and restoring short comment content preserves the next line",
    initial: "-- abc\nreturn 1",
    edits: [
      { startIndex: 2, remove: " abc", insert: "", hasError: false },
      { startIndex: 2, remove: "", insert: " abc", hasError: false },
    ],
  },
  {
    name: "editing the find option, method name and closing quote preserves ordinary string parsing after repair",
    initial: 's:find("%d+",1)',
    edits: [
      { startIndex: 14, remove: "", insert: ",true", hasError: false },
      { startIndex: 14, remove: ",true", insert: ",false", hasError: false },
      { startIndex: 2, remove: "find", insert: "match", hasError: false },
      { startIndex: 2, remove: "match", insert: "read", hasError: false },
      { startIndex: 11, remove: '"', insert: "", hasError: true },
      { startIndex: 11, remove: "", insert: '"', hasError: false },
    ],
  },
  {
    name: "adding, moving and removing the hash line reparses the file boundary",
    initial: "return #t",
    edits: [
      { startIndex: 0, remove: "", insert: "#!lua\n", hasError: false },
      { startIndex: 5, remove: "\n", insert: "", hasError: false },
      { startIndex: 5, remove: "", insert: "\n", hasError: false },
      { startIndex: 0, remove: "", insert: "\n", hasError: true },
      { startIndex: 0, remove: "\n", insert: "", hasError: false },
      { startIndex: 0, remove: "#!lua\n", insert: "", hasError: false },
    ],
  },
  {
    name: "editing radix and exponent boundaries regroups digits after a repair",
    initial: "return 0X1.fp+2",
    edits: [
      { startIndex: 13, remove: "+", insert: "", hasError: false },
      { startIndex: 12, remove: "p", insert: "e", hasError: false },
      { startIndex: 12, remove: "", insert: " ", hasError: true },
      { startIndex: 12, remove: " ", insert: "", hasError: false },
      { startIndex: 7, remove: "0X", insert: "", hasError: true },
      { startIndex: 9, remove: "f", insert: "", hasError: false },
      { startIndex: 10, remove: "", insert: "-", hasError: false },
    ],
  },
  {
    name: "editing a Unicode escape across its limit and closing brace restores its children",
    initial: "return '\\u{7fffffff}'",
    edits: [
      { startIndex: 11, remove: "7", insert: "8", hasError: true },
      { startIndex: 11, remove: "8", insert: "0007", hasError: false },
      { startIndex: 22, remove: "}", insert: "", hasError: true },
      { startIndex: 22, remove: "", insert: "}", hasError: false },
      {
        startIndex: 9,
        remove: "u{0007fffffff}",
        insert: "x41",
        hasError: false,
      },
    ],
  },
  {
    name: "repairing the closer after increasing a long string's bracket level",
    initial: "return [=[x]=]",
    edits: [
      { startIndex: 8, remove: "=", insert: "", hasError: true },
      { startIndex: 8, remove: "", insert: "=", hasError: false },
      { startIndex: 12, remove: "=", insert: "", hasError: true },
      { startIndex: 12, remove: "", insert: "=", hasError: false },
      {
        startIndex: 8,
        remove: "",
        insert: "=",
        hasError: true,
      },
      {
        startIndex: 14,
        remove: "",
        insert: "=",
        hasError: false,
      },
    ],
  },
  {
    name: "editing a comment marker changes the role of the long brackets",
    initial: "-- a\n--[[x]]\nreturn 1",
    edits: [
      { startIndex: 7, remove: "", insert: " ", hasError: false },
      { startIndex: 7, remove: " ", insert: "", hasError: false },
      { startIndex: 8, remove: "[", insert: "", hasError: false },
      { startIndex: 8, remove: "", insert: "[", hasError: false },
    ],
  },
  {
    name: "repairing a long comment restores the following return statement",
    initial: "--[=[x]=]\nreturn x",
    edits: [
      { startIndex: 3, remove: "=", insert: "", hasError: true },
      { startIndex: 3, remove: "", insert: "=", hasError: false },
      { startIndex: 7, remove: "=", insert: "", hasError: true },
      { startIndex: 7, remove: "", insert: "=", hasError: false },
      {
        startIndex: 3,
        remove: "",
        insert: "=",
        hasError: true,
      },
      {
        startIndex: 9,
        remove: "",
        insert: "=",
        hasError: false,
      },
    ],
  },
  {
    name: "inserting and removing a semicolon changes call ownership across a newline",
    initial: "f()\n(g)()",
    edits: [
      {
        startIndex: 3,
        remove: "",
        insert: ";",
        hasError: false,
      },
      {
        startIndex: 3,
        remove: ";",
        insert: "",
        hasError: false,
      },
    ],
  },
  {
    name: "removing a semicolon after consecutive long comments joins the calls",
    initial: "f()--[[]]--[=[x]=];(g)()",
    edits: [{ startIndex: 18, remove: ";", insert: "", hasError: false }],
  },
  {
    name: "extending a comparison to a shift after a long comment changes precedence",
    initial: "return a < true--[=[c]=]>z",
    edits: [{ startIndex: 25, remove: "", insert: ">", hasError: false }],
  },
  {
    name: "extending a comparison to a shift after a short comment changes precedence",
    initial: "return a < true--c\n>z",
    edits: [
      { startIndex: 19, remove: "", insert: ">", hasError: false },
      { startIndex: 19, remove: ">", insert: "", hasError: false },
    ],
  },
  {
    name: "an index after a long comment becomes a long string argument and back",
    initial: "return t--[[c]][k]",
    edits: [
      { startIndex: 16, remove: "k", insert: "=[k]=", hasError: false },
      { startIndex: 16, remove: "=[k]=", insert: "k", hasError: false },
    ],
  },
  {
    name: "splitting a name after a long comment turns the next call into an operand",
    initial: "x = a--[[c]] order()",
    edits: [
      { startIndex: 15, remove: "", insert: " ", hasError: false },
      { startIndex: 15, remove: " ", insert: "", hasError: false },
    ],
  },
  {
    name: "a parameter inserted after a long comment extends the existing name list",
    initial: "function f(a--[[]]) end",
    edits: [{ startIndex: 18, remove: "", insert: ",b", hasError: false }],
  },
  {
    name: "a parameter inserted after an empty short comment extends the existing name list",
    initial: "function f(a--\n) end",
    edits: [{ startIndex: 15, remove: "", insert: ",b", hasError: false }],
  },
  {
    name: "removing and restoring the last argument after a comment changes the preceding comma",
    initial: "f(a, --[[c]] b)",
    edits: [
      { startIndex: 13, remove: "b", insert: "", hasError: true },
      { startIndex: 13, remove: "", insert: "b", hasError: false },
    ],
  },
  {
    name: "removing and restoring a field value after a comment changes the preceding equals sign",
    initial: "f { x = --[[c]] b }",
    edits: [
      { startIndex: 16, remove: "b", insert: "", hasError: true },
      { startIndex: 16, remove: "", insert: "b", hasError: false },
    ],
  },
  {
    name: "replacing a method colon with a dot changes the call target",
    initial: "return t:m(1)",
    edits: [
      {
        startIndex: 8,
        remove: ":",
        insert: ".",
        hasError: false,
      },
    ],
  },
  {
    name: "removing and restoring a function terminator repairs its outer block",
    initial: "function f() return '雪' end\nf()",
    edits: [
      {
        startIndex: 24,
        remove: "end",
        insert: "",
        hasError: true,
      },
      {
        startIndex: 24,
        remove: "",
        insert: "end",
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
    for (const { startIndex, remove, insert, hasError } of edits) {
      assert.equal(
        source.slice(startIndex, startIndex + remove.length),
        remove,
      );
      const next =
        source.slice(0, startIndex) +
        insert +
        source.slice(startIndex + remove.length);
      tree.edit({
        startIndex,
        oldEndIndex: startIndex + remove.length,
        newEndIndex: startIndex + insert.length,
        startPosition: point(source, startIndex),
        oldEndPosition: point(source, startIndex + remove.length),
        newEndPosition: point(next, startIndex + insert.length),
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

test("edits beyond the token prefix leave the preceding comment body unread", () => {
  for (const [source, removed, inserted] of [
    ["--[[notes]]\nfunctionality = 1", "ity", "ism"],
    ["--[[notes]]\nformat = 1", "at", "ula"],
    ['return--[[notes]]"arg"', "a", "b"],
    ["return--[[notes]][==[arg]==]", "a", "b"],
    ["do function f() end\n--[[notes]]\nfunction gat() end end", "at", "ula"],
    ["--notes\nfunctionality = 1", "ity", "ism"],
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
      earliestRead >= source.indexOf("notes") + "notes".length,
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
