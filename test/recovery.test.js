import assert from "node:assert/strict";
import { test } from "node:test";
import { buildParser, createTreeSitter } from "../scripts/tree-sitter.js";

const before = { kind: "local_declaration", text: "local before = 1" };
const after = { kind: "local_declaration", text: "local after = 2" };
const later = {
  kind: "function_declaration",
  text: "function later() return 3 end",
};
const surrounding = [before, after, later];
const adjacent = [before, later];
const commented = [
  before,
  {
    kind: "function_declaration",
    text: "function --[[note]] later() return 3 end",
  },
];
const parseTimeoutMs = 10_000;
const exposedLines = 10_000;

const cases = [
  {
    name: "A missing then before a call leaves both following declarations intact",
    source: "if ok then\n  work()\nend",
    remove: " then",
    kept: surrounding,
  },
  {
    name: "A missing then before a local preserves the preceding declaration",
    source: "if ok then\n  local x = 1\nend",
    remove: " then",
    kept: surrounding,
  },
  {
    name: "An elseif without then recovers at the end of the conditional",
    source: "if a then f() elseif b then g() end",
    remove: "b then",
    insert: "b",
    kept: surrounding,
  },
  ...["while ok", "for i=1,3,2", "for k,v in pairs(t)"].map((header) => ({
    name: `A missing do after ${header} preserves the surrounding declarations`,
    source: `${header} do\n  work()\nend`,
    remove: " do",
    kept: surrounding,
  })),
  ...[
    ["::a::", "a::", "a.."],
    ["local x <const> = 5", "> =", ""],
  ].map(([source, remove, insert]) => ({
    name: `A name in ${source} followed by an unexpected token preserves the surrounding declarations`,
    source,
    remove,
    insert,
    kept: surrounding,
  })),
  {
    name: "An unclosed if preserves the preceding declaration",
    source: "if ok then work() end",
    remove: " end",
    kept: [before],
  },
  ...[
    ["if ok then work() end", "if ok then "],
    ["for k, v in pairs(t) do work() end", ") do work() end"],
    ["assert(type(x) == 'table')", ") == 'table')"],
    ["f(a, b)", "b)"],
    ["setmetatable(t, { __index = x })", " })"],
  ].map(([source, remove]) => ({
    name: `Removing ${remove.trim()} from ${source} preserves the surrounding declarations`,
    source,
    remove,
    kept: surrounding,
  })),
  ...[
    ["f(function() b() end)", " end)"],
    ["x = { f = function() b() end }", " end }"],
    ["function f() for k in a do if k then b() end end end", " end end end"],
  ].map(([source, remove]) => ({
    name: `Removing ${remove.trim()} from ${source} preserves the preceding declaration`,
    source,
    remove,
    kept: [before],
  })),
  {
    name: "Replacing then with do preserves the preceding declaration",
    source: "if ok then work() end",
    remove: "then",
    insert: "do",
    kept: [before],
  },
  {
    name: "An unfinished loop header preserves the preceding declaration",
    source: "for i=1,3 do work() end",
    remove: " do work() end",
    kept: [before],
  },
  {
    name: "A missing until still permits an exact repair",
    source: "repeat f() until x",
    remove: " until",
    kept: [],
  },
  {
    name: "Restoring five nested if closers recovers the repeat body and its until condition",
    source: `repeat ${"if a then ".repeat(5)}work() end end end end end until ok`,
    remove: " end end end end end",
    kept: [],
  },
  {
    name: "A missing parameter close does not obscure the next function",
    source: "function f(a) return a end",
    remove: ")",
    kept: surrounding,
  },
  {
    name: "An extra table separator leaves the surrounding declarations intact",
    source: "local t = {a=1,b=2}",
    remove: ",",
    insert: ",,",
    kept: surrounding,
  },
  ...[
    ["io.write(1)", "(1)"],
    ["a, b = 1, 2", " = 1, 2"],
    ["x = a:b()", "()"],
  ].map(([source, remove]) => ({
    name: `A statement stopping before ${remove.trim()} in ${source} preserves the next local`,
    source,
    remove,
    kept: surrounding,
  })),
  ...[
    { depth: 2, kept: surrounding },
    { depth: 13, kept: [before] },
    { depth: 14, kept: [] },
  ].map(({ depth, kept }) => ({
    name: `Repair restores the block after removing ${depth} index closers`,
    source: `if a then local x = ${"t[".repeat(depth)}v${"]".repeat(depth)} end`,
    remove: "]".repeat(depth),
    kept,
  })),
  {
    name: "A missing group of parentheses inside an if preserves the preceding local",
    source: "if a then local y = ((((v)))) end",
    remove: "))))",
    declarations: adjacent,
    kept: [before],
  },
  ...["1e", "0x", "0X.", "0x1p-", "."].map((prefix) => ({
    name: `An incomplete numeral ${prefix} does not consume the next local`,
    source: `local x = ${prefix}7`,
    remove: "7",
    kept: surrounding,
  })),
  {
    name: "An unfinished exponent does not consume an adjacent function declaration",
    source: "local x = 1e+2",
    remove: "2",
    declarations: adjacent,
    kept: adjacent,
  },
  {
    name: "A missing initializer preserves the next named function across comments",
    source: "local x = 1",
    remove: "1",
    declarations: commented,
    kept: commented,
  },
  {
    name: "A name inserted after comments breaks an anonymous function without losing later declarations",
    source: "local f = function --雪\n--[=[a]=] () end",
    remove: "()",
    insert: "name()",
    kept: surrounding,
  },
  {
    name: "A broken concatenation before a long string preserves the following declarations",
    source: "local x = 1 ..\n[=[if ok then]=]",
    remove: "1 ",
    insert: "1",
    kept: surrounding,
  },
  {
    name: "Commented varargs exposed by a missing long string opener preserve the surrounding declarations",
    source: `f([=[${"... --c\n".repeat(exposedLines)}]=])`,
    remove: "[=[",
    kept: surrounding,
  },
  ...["a = b ..", "a = b + 1,"].map((line) => ({
    name: `Lines of ${line} exposed by a missing long comment opener preserve the first declaration and the last function`,
    source: `--[=[\n${`${line}\n`.repeat(exposedLines)}]=]`,
    remove: "--[=[",
    kept: adjacent,
  })),
  {
    name: "An unfinished short string preserves the next line",
    source: "local x = 'word'",
    remove: "d'",
    insert: "d",
    kept: surrounding,
  },
  {
    name: "An invalid escape before a long comment preserves the surrounding declarations",
    source: 'local x = "a\\n"\n--[[note]]',
    remove: "\\n",
    insert: "\\q",
    kept: surrounding,
  },
  {
    name: "An extra operator before a long comment preserves the preceding local",
    source: "if ok then end\n--[=[if ok then work()]=]",
    remove: "end",
    insert: "end +",
    kept: [before],
  },
  ...["local x = [=[body]=]", "--[=[note]=]"].map((source) => ({
    name: `Removing the closer in ${source} preserves the preceding declaration`,
    source,
    remove: "]=]",
    kept: [before],
  })),
];

function parse(runner, args, input, status, edits = []) {
  const result = runner.run(
    [...args, ...edits.flatMap((edit) => ["--edits", edit])],
    { input, timeout: parseTimeoutMs },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, status, result.stderr + result.stdout);
  const [tree, report] = result.stdout.trim().split(/\r?\nstdin\b/);
  if (status === 1) {
    assert.match(report ?? "", /\((?:ERROR|MISSING)\b/);
    assert.match(tree, /^\((?:chunk|ERROR) /);
  } else {
    assert.match(tree, /^0:0 +- +\d+:0 +chunk\b/);
  }
  return tree;
}

function location(tree, input, { kind, text }) {
  const row = input.split("\n").indexOf(text);
  assert.ok(row >= 0, text);
  const node = `(${kind} [${row}, 0] - [${row}, ${Buffer.byteLength(text)}]`;
  const path = [];
  for (const line of tree.split(/\r?\n/)) {
    const match = /^( *)(?:\w+: )?\((\w+) /.exec(line);
    if (!match) continue;
    path.length = match[1].length / 2;
    if (line.includes(node)) return path.join("/");
    path.push(match[2]);
  }
  return "absent";
}

test("Lua recovery limits damage and restores the original CST", async (t) => {
  using runner = createTreeSitter();
  const library = buildParser(runner);
  const args = [
    "parse",
    "--lib-path",
    library,
    "--lang-name",
    "lua",
    "--encoding",
    "utf8",
  ];
  const cst = [...args, "--cst"];
  for (const entry of cases) {
    await t.test(entry.name, (t) => {
      const {
        source,
        remove,
        insert = "",
        declarations = surrounding,
        kept,
      } = entry;
      const index = source.indexOf(remove);
      assert.ok(index >= 0 && index === source.lastIndexOf(remove), source);
      const prefix = `${before.text}\n${source.slice(0, index)}`;
      const suffix = [
        source.slice(index + remove.length),
        ...declarations.slice(1).map(({ text }) => text),
        "",
      ].join("\n");
      const initial = prefix + remove + suffix;
      const damaged = prefix + insert + suffix;
      const byte = Buffer.byteLength(prefix);
      const edit = `${byte} ${Buffer.byteLength(remove)} ${insert}`;
      const repair = `${byte} ${Buffer.byteLength(insert)} ${remove}`;
      const original = parse(runner, cst, initial, 0);
      const fresh = parse(runner, args, damaged, 1);
      assert.equal(parse(runner, args, damaged, 1), fresh);
      const incremental = parse(runner, args, initial, 1, [edit]);
      for (const [stage, tree] of [
        ["fresh", fresh],
        ["incremental", incremental],
      ]) {
        for (const decl of declarations) {
          const owner = location(tree, damaged, decl);
          if (kept.includes(decl))
            assert.equal(owner, "chunk", `${stage} ${decl.text}\n${tree}`);
          else t.diagnostic(`${stage} ${decl.text} — ${owner}`);
        }
      }
      assert.equal(parse(runner, cst, initial, 0, [edit, repair]), original);
    });
  }
});
