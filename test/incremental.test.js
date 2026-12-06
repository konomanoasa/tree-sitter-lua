import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createParser,
  hasSyntaxProblem,
  retainedStructure,
  snapshot,
} from "./support/parser.js";

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

for (const { name, initial, edits } of [
  {
    name: "adding and removing a lexical issue preserves an unfinished assignment target list",
    initial: "trueValue ,x=1",
    edits: [
      { index: 4, removed: "Value", inserted: "", hasProblem: true },
      { index: 6, removed: "x=1", inserted: "", hasProblem: true },
      { index: 5, removed: "", inserted: "$ ", hasProblem: true },
      { index: 5, removed: "$ ", inserted: "", hasProblem: true },
      { index: 6, removed: "", inserted: "x=1", hasProblem: true },
      { index: 4, removed: "", inserted: "Value", hasProblem: false },
    ],
  },
  {
    name: "editing the comma and do moves a call between the numeric for step and body",
    initial: "for x = 1, 2, f() do end",
    edits: [
      { index: 12, removed: ",", inserted: "", hasProblem: true },
      { index: 17, removed: "do ", inserted: "", hasProblem: true },
      { index: 17, removed: "", inserted: "do ", hasProblem: true },
      { index: 12, removed: "", inserted: ",", hasProblem: false },
    ],
  },
  {
    name: "shortening and restoring an assignment target switches its reserved name diagnosis",
    initial: "andy = 1",
    edits: [
      { index: 3, removed: "y", inserted: "", hasProblem: true },
      { index: 3, removed: "", inserted: "y", hasProblem: false },
    ],
  },
  {
    name: "a comma beyond a comment switches break between a statement and a return value",
    initial: "return breakfast --[[,]]",
    edits: [
      { index: 12, removed: "fast", inserted: "", hasProblem: true },
      { index: 20, removed: "", inserted: ", y", hasProblem: true },
      { index: 20, removed: ", y", inserted: "", hasProblem: true },
      { index: 12, removed: "", inserted: "fast", hasProblem: false },
    ],
  },
  {
    name: "editing a return value switches between a name, a reserved word and a binary expression",
    initial: "return andy",
    edits: [
      { index: 10, removed: "y", inserted: "", hasProblem: true },
      { index: 10, removed: "", inserted: " y", hasProblem: true },
      { index: 7, removed: "", inserted: "x ", hasProblem: false },
      { index: 7, removed: "x ", inserted: "", hasProblem: true },
      { index: 10, removed: " ", inserted: "", hasProblem: false },
    ],
  },
  {
    name: "repairing a trailing assignment comma keeps the enclosing block terminator",
    initial: "do x, y = 1 end",
    edits: [
      { index: 6, removed: "y = 1 ", inserted: "", hasProblem: true },
      { index: 6, removed: "", inserted: "y = 1 ", hasProblem: false },
    ],
  },
  {
    name: "editing the receiver and a named vararg retains the method and its parameter list",
    initial: "function a:m(...p) end",
    edits: [
      { index: 9, removed: "a", inserted: "", hasProblem: true },
      { index: 16, removed: "", inserted: " t", hasProblem: true },
      { index: 16, removed: " t", inserted: "", hasProblem: true },
      { index: 9, removed: "", inserted: "a", hasProblem: false },
    ],
  },
  {
    name: "editing the token after a comment switches a scoped function to a variable declaration",
    initial: "local function --[[c]] f() end",
    edits: [
      { index: 23, removed: "f() end", inserted: "= 1", hasProblem: true },
      { index: 24, removed: "", inserted: "=", hasProblem: true },
      { index: 24, removed: "=", inserted: "", hasProblem: true },
      { index: 23, removed: "= 1", inserted: "", hasProblem: true },
      { index: 23, removed: "", inserted: "f() end", hasProblem: false },
    ],
  },
  {
    name: "completing a label with a reserved name changes its EOF diagnostics",
    initial: "::ending::",
    edits: [
      { index: 5, removed: "ing::", inserted: "", hasProblem: true },
      { index: 5, removed: "", inserted: "::", hasProblem: true },
      { index: 5, removed: "", inserted: "ing", hasProblem: false },
    ],
  },
  {
    name: "editing a for header switches end between the outer block and the control variable",
    initial: "do end",
    edits: [
      { index: 3, removed: "", inserted: "for ", hasProblem: true },
      { index: 10, removed: "", inserted: "=1,2 do end end", hasProblem: true },
      { index: 10, removed: "=1,2 do end end", inserted: "", hasProblem: true },
      { index: 3, removed: "for ", inserted: "", hasProblem: false },
    ],
  },
  {
    name: "removing and restoring an enclosing block reparses an ambiguous terminator",
    initial: "do do goto label end end",
    edits: [
      { index: 11, removed: "label ", inserted: "", hasProblem: true },
      { index: 0, removed: "do ", inserted: "", hasProblem: true },
      { index: 0, removed: "", inserted: "do ", hasProblem: true },
      { index: 11, removed: "", inserted: "label ", hasProblem: false },
    ],
  },
  {
    name: "editing an equals sign after a comment switches a table value to a reserved key",
    initial: "x={true --[[key]] == 1}",
    edits: [
      { index: 19, removed: "=", inserted: "", hasProblem: true },
      { index: 19, removed: "", inserted: "=", hasProblem: false },
    ],
  },
  {
    name: "editing the character after a dot selects a numeral, field or concatenation",
    initial: "x=t.name",
    edits: [
      { index: 4, removed: "name", inserted: "1", hasProblem: true },
      { index: 4, removed: "", inserted: " ", hasProblem: true },
      { index: 4, removed: " ", inserted: ".", hasProblem: false },
      { index: 4, removed: ".", inserted: "", hasProblem: true },
      { index: 4, removed: "1", inserted: "name", hasProblem: false },
    ],
  },
  {
    name: "inserting and removing lexical errors preserves arguments and the following field",
    initial: "x=f(a).b",
    edits: [
      { index: 4, removed: "", inserted: "@", hasProblem: true },
      { index: 7, removed: "", inserted: "!", hasProblem: true },
      { index: 4, removed: "@", inserted: "", hasProblem: true },
      { index: 6, removed: "!", inserted: "", hasProblem: false },
    ],
  },
  {
    name: "a block keeps its stray string while a closer is removed and restored",
    initial: "do x = 1 end",
    edits: [
      { index: 3, removed: "", inserted: ") [[ end ]] ", hasProblem: true },
      { index: 13, removed: "]", inserted: "", hasProblem: true },
      { index: 13, removed: "", inserted: "]", hasProblem: true },
      { index: 3, removed: ") [[ end ]] ", inserted: "", hasProblem: false },
      { index: 3, removed: "", inserted: ") [[ end ]] ", hasProblem: true },
    ],
  },
  {
    name: "a short comment preserves the operator or following statement selected after an edit",
    initial: "x=a--注\norder()",
    edits: [
      { index: 9, removed: "", inserted: " ", hasProblem: false },
      { index: 9, removed: " ", inserted: "", hasProblem: false },
    ],
  },
  {
    name: "a field selector restored after a short comment extends the preceding operand",
    initial: "x = a--c\n.b",
    edits: [
      { index: 9, removed: ".", inserted: "", hasProblem: true },
      { index: 9, removed: "", inserted: ".", hasProblem: false },
    ],
  },
  {
    name: "an attribute prefix can be completed, rejected and repaired",
    initial: "local a<const>",
    edits: [
      { index: 10, removed: "nst>", inserted: "", hasProblem: true },
      { index: 10, removed: "", inserted: "n", hasProblem: true },
      { index: 11, removed: "", inserted: ">", hasProblem: true },
      { index: 11, removed: "", inserted: "st", hasProblem: false },
    ],
  },
  {
    name: "editing the body of an unterminated do statement keeps its EOF issue until repair",
    initial: "do x = 1 end",
    edits: [
      { index: 8, removed: " end", inserted: "", hasProblem: true },
      { index: 7, removed: "1", inserted: "22", hasProblem: true },
      { index: 9, removed: "", inserted: " end", hasProblem: false },
    ],
  },
  {
    name: "adding, moving and removing the hash line reparses the file boundary",
    initial: "return #t",
    edits: [
      { index: 0, removed: "", inserted: "#!lua\n", hasProblem: false },
      { index: 5, removed: "\n", inserted: "", hasProblem: false },
      { index: 5, removed: "", inserted: "\n", hasProblem: false },
      { index: 0, removed: "", inserted: "\n", hasProblem: true },
      { index: 0, removed: "\n", inserted: "", hasProblem: false },
      { index: 0, removed: "#!lua\n", inserted: "", hasProblem: false },
    ],
  },
  {
    name: "editing radix and exponent boundaries regroups digits after a repair",
    initial: "return 0X1.fp+2",
    edits: [
      { index: 13, removed: "+", inserted: "", hasProblem: false },
      { index: 12, removed: "p", inserted: "e", hasProblem: false },
      { index: 12, removed: "", inserted: " ", hasProblem: true },
      { index: 12, removed: " ", inserted: "", hasProblem: false },
      { index: 7, removed: "0X", inserted: "", hasProblem: true },
      { index: 9, removed: "f", inserted: "", hasProblem: false },
      { index: 10, removed: "", inserted: "-", hasProblem: false },
    ],
  },
  {
    name: "editing a Unicode escape across its limit and closing brace restores its children",
    initial: "return '\\u{7fffffff}'",
    edits: [
      { index: 11, removed: "7", inserted: "8", hasProblem: true },
      { index: 11, removed: "8", inserted: "0007", hasProblem: false },
      { index: 22, removed: "}", inserted: "", hasProblem: true },
      { index: 22, removed: "", inserted: "}", hasProblem: false },
      {
        index: 9,
        removed: "u{0007fffffff}",
        inserted: "x41",
        hasProblem: false,
      },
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
        hasProblem: true,
      },
      {
        index: 14,
        removed: "",
        inserted: "=",
        hasProblem: false,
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
        hasProblem: true,
      },
      {
        index: 9,
        removed: "",
        inserted: "=",
        hasProblem: false,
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
        hasProblem: false,
      },
      {
        index: 3,
        removed: ";",
        inserted: "",
        hasProblem: false,
      },
    ],
  },
  {
    name: "removing unexpected tokens before a long comment restores the original block",
    initial: "do --[[ end ]] x = 1 end",
    edits: [
      { index: 3, removed: "", inserted: ") ) ) ", hasProblem: true },
      { index: 3, removed: ") ) ) ", inserted: "", hasProblem: false },
    ],
  },
  {
    name: "removing a semicolon after consecutive long comments joins the calls",
    initial: "f()--[[]]--[=[x]=];(g)()",
    edits: [{ index: 18, removed: ";", inserted: "", hasProblem: false }],
  },
  {
    name: "extending a comparison to a shift after a long comment changes precedence",
    initial: "return a < true--[=[c]=]>z",
    edits: [{ index: 25, removed: "", inserted: ">", hasProblem: false }],
  },
  {
    name: "an index after a long comment becomes a long string argument and back",
    initial: "return t--[[c]][k]",
    edits: [
      { index: 16, removed: "k", inserted: "=[k]=", hasProblem: false },
      { index: 16, removed: "=[k]=", inserted: "k", hasProblem: false },
    ],
  },
  {
    name: "splitting a name after a long comment turns the next call into an operand",
    initial: "x = a--[[c]] order()",
    edits: [
      { index: 15, removed: "", inserted: " ", hasProblem: false },
      { index: 15, removed: " ", inserted: "", hasProblem: false },
    ],
  },
  {
    name: "a parameter inserted after a long comment extends the existing name list",
    initial: "function f(a--[[]]) end",
    edits: [{ index: 18, removed: "", inserted: ",b", hasProblem: false }],
  },
  {
    name: "replacing a method colon with a dot changes the call target",
    initial: "return t:m(1)",
    edits: [
      {
        index: 8,
        removed: ":",
        inserted: ".",
        hasProblem: false,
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
        hasProblem: true,
      },
      {
        index: 24,
        removed: "",
        inserted: "end",
        hasProblem: false,
      },
    ],
  },
]) {
  test(name, () => {
    const parser = createParser();
    let source = initial;
    let tree = parser.parse(source);
    assert.equal(hasSyntaxProblem(tree.rootNode), false);
    for (const { index, removed, inserted, hasProblem } of edits) {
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
      assert.equal(hasSyntaxProblem(tree.rootNode), hasProblem, source);
      const fresh = createParser().parse(source).rootNode;
      if (hasProblem) {
        assert.deepEqual(
          retainedStructure(tree.rootNode),
          retainedStructure(fresh),
          source,
        );
      } else {
        assert.equal(hasSyntaxProblem(fresh), false);
        assert.deepEqual(snapshot(tree.rootNode), snapshot(fresh), source);
      }
    }
  });
}

test("edits beyond the token prefix leave the preceding long comment body unread", () => {
  for (const [source, removed, inserted] of [
    ["--[[notes]]\nfunctionality = 1", "ity", "ism"],
    ["local function --[[notes]] functionality() end", "ity", "ism"],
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

test("deleting a word after a parameter list with a vararg rejoins the values it separated", () => {
  for (const source of [
    "function f(a,...)return 1 order, 2 end",
    "function f(a, --[[c]] ...)return 1 order, 2 end",
    "x = function(a, b, ...)local y = 1 order, 2 end",
  ]) {
    const parser = createParser();
    const start = source.indexOf("order");
    const end = start + "order".length;
    const next = source.slice(0, start) + source.slice(end);
    const tree = parser.parse(source);
    assert.equal(tree.rootNode.hasError, false, source);
    tree.edit({
      startIndex: start,
      oldEndIndex: end,
      newEndIndex: start,
      startPosition: point(source, start),
      oldEndPosition: point(source, end),
      newEndPosition: point(next, start),
    });
    assert.deepEqual(
      snapshot(parser.parse(next, tree).rootNode),
      snapshot(createParser().parse(next).rootNode),
      next,
    );
  }
});

test("editing a recovered initializer reuses the long comment after its reserved name", () => {
  const parser = createParser();
  const prefix = "local function --[[";
  const source = `${prefix}${"x".repeat(4096)}]] = a`;
  const start = source.length - 1;
  const next = `${source.slice(0, start)}b`;
  const tree = parser.parse(source);
  tree.edit({
    startIndex: start,
    oldEndIndex: source.length,
    newEndIndex: next.length,
    startPosition: point(source, start),
    oldEndPosition: point(source, source.length),
    newEndPosition: point(next, next.length),
  });
  const close = source.indexOf("]]");
  const edited = parser.parse((index) => {
    assert.ok(index <= prefix.length || index >= close, `read at ${index}`);
    return next.slice(index, index + 128);
  }, tree);
  assert.deepEqual(
    snapshot(edited.rootNode),
    snapshot(parser.parse(next).rootNode),
  );
});

const longBody = "a".repeat(1024 * 1024);
const depth = 2048;
for (const [name, source, removed, owner, closer, reason] of [
  [
    "2,048 nested parentheses",
    `return ${"(".repeat(depth)}x${")".repeat(depth)}`,
    ")",
    "parenthesized_expression",
    ")",
    "missing_parenthesis",
  ],
  [
    "a 1 MiB long string",
    `return [=[${longBody}]=]`,
    "=",
    "long_string",
    "long_bracket_close",
    "missing_long_bracket_close",
  ],
  [
    "a 1 MiB long comment",
    `--[=[${longBody}]=]`,
    "=",
    "long_comment",
    "long_bracket_close",
    "missing_long_bracket_close",
  ],
]) {
  test(`removing and restoring the closing delimiter of ${name} preserves its owner`, () => {
    const parser = createParser();
    const offset = source.lastIndexOf(removed);
    const broken = source.slice(0, offset) + source.slice(offset + 1);
    let tree = parser.parse(source);
    for (const [stage, input] of [source, broken, source].entries()) {
      const isBroken = stage === 1;
      const root = tree.rootNode;
      assert.equal(root.type, "chunk");
      assert.equal(root.endIndex, input.length);
      assert.equal(root.hasError, false);
      const owners = root.descendantsOfType(owner);
      assert.equal(
        owners.length,
        owner === "parenthesized_expression" ? depth : 1,
      );
      const last = owners[0].lastChild;
      assert.ok(last);
      if (isBroken) {
        assert.equal(last.type, "syntax_issue");
        assert.equal(last.firstNamedChild?.firstNamedChild?.type, reason);
        assert.equal(last.startIndex, input.length);
      } else {
        assert.equal(last.type, closer);
      }
      assert.equal(last.endIndex, input.length);
      assert.equal(
        root.descendantsOfType("syntax_issue").length,
        isBroken ? 1 : 0,
      );
      if (stage === 2) break;
      const next = isBroken ? source : broken;
      tree.edit({
        startIndex: offset,
        oldEndIndex: offset + (isBroken ? 0 : 1),
        newEndIndex: offset + (isBroken ? 1 : 0),
        startPosition: point(input, offset),
        oldEndPosition: point(input, offset + (isBroken ? 0 : 1)),
        newEndPosition: point(next, offset + (isBroken ? 1 : 0)),
      });
      tree = parser.parse(next, tree);
    }
  });
}
