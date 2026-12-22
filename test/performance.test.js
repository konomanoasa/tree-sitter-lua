import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { run } from "./support/build.js";
import { createParser } from "./support/parser.js";

const warmupSamples = 1;
const measurementSamples = 3;
const ordinaryBudgetMs = 1000;
const growthAllowance = 3;
const timingNoiseMs = 10;
const seed = 1;
const vocabulary =
  "x y 1 true and do end else then if for in while local return function ( ) [ ] { } = == + - , . : ;".split(
    " ",
  );
const lines = new Map([
  ["calls", { unit: 's:match("(%d+)")\n', remove: "+", insert: "?" }],
  ["assignments", { unit: "x=1\n", remove: "1", insert: "2" }],
  [
    "closed",
    { unit: "do if x then local end end\n", remove: "x", insert: "y" },
  ],
  ["unnamed", { unit: "local\n", remove: "local", insert: "goto" }],
  [
    "blocks",
    {
      unit: "do if x then f(x) end repeat f(x) until x end\n",
      remove: "x",
      insert: "y",
    },
  ],
]);

function mixedTokens(count) {
  let state = seed;
  const tokens = Array.from({ length: count }, () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return vocabulary[(state >>> 0) % vocabulary.length];
  });
  const middle = Math.floor(count / 2);
  const index = tokens.findIndex(
    (token, i) => i >= middle && (token === "x" || token === "y"),
  );
  assert.ok(index >= 0);
  return {
    source: tokens.join(" "),
    startIndex: tokens.slice(0, index).join(" ").length + 1,
    remove: tokens[index],
    insert: "z",
  };
}

function fixture(name, size) {
  if (name === "mixed") return mixedTokens(size);
  const line = lines.get(name);
  if (line) {
    return {
      source: line.unit.repeat(size),
      startIndex:
        line.unit.length * Math.floor(size / 2) +
        line.unit.indexOf(line.remove),
      remove: line.remove,
      insert: line.insert,
    };
  }
  if (name === "nested") {
    const unit = "do if x then local end";
    return {
      source: Array(size).fill(unit).join(" "),
      startIndex: (unit.length + 1) * Math.floor(size / 2) + unit.indexOf("x"),
      remove: "x",
      insert: "y",
    };
  }
  if (name === "literal") {
    const prefix = 'x="';
    return {
      source: `${prefix}${"a".repeat(size)}"`,
      startIndex: prefix.length + Math.floor(size / 2),
      remove: "a",
      insert: "b",
    };
  }
  const [token, delimiter] = name.split("-");
  assert.ok(
    ["comment", "string"].includes(token) &&
      ["open", "close"].includes(delimiter),
  );
  const source = `${token === "comment" ? "--" : "return "}[=[${"a".repeat(size)}]=]`;
  return {
    source,
    startIndex:
      delimiter === "open" ? source.indexOf("=") : source.lastIndexOf("="),
    remove: "=",
    insert: "",
  };
}

function replace(tree, startIndex, position, remove, insert) {
  tree.edit({
    startIndex,
    oldEndIndex: startIndex + remove.length,
    newEndIndex: startIndex + insert.length,
    startPosition: position,
    oldEndPosition: {
      row: position.row,
      column: position.column + remove.length,
    },
    newEndPosition: {
      row: position.row,
      column: position.column + insert.length,
    },
  });
}

function structure(root) {
  const hash = createHash("sha256");
  const cursor = root.walk();
  let depth = 0;
  let missing = 0;
  let errors = 0;
  let errorBytes = 0;
  let errorEnd = 0;
  for (;;) {
    const type = cursor.nodeType;
    const start = cursor.startIndex;
    const end = cursor.endIndex;
    hash.update(
      `${depth} ${cursor.currentFieldName ?? ""} ${type} ${Number(cursor.nodeIsNamed)} ${Number(cursor.nodeIsMissing)} ${start} ${end}\n`,
    );
    if (cursor.nodeIsMissing) missing++;
    if (type === "ERROR") {
      errors++;
      errorBytes += Math.max(0, end - Math.max(start, errorEnd));
      errorEnd = Math.max(errorEnd, end);
    }
    if (cursor.gotoFirstChild()) {
      depth++;
      continue;
    }
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        return {
          root: root.type,
          end: root.endIndex,
          nodes: root.descendantCount,
          children: root.namedChildCount,
          hasError: root.hasError,
          missing,
          errors,
          errorBytes,
          digest: hash.digest("hex"),
        };
      }
      depth--;
    }
  }
}

function median(values) {
  return values.toSorted((left, right) => left - right)[
    Math.floor(values.length / 2)
  ];
}

function measure(name, size) {
  const parser = createParser();
  const { source, startIndex, remove, insert } = fixture(name, size);
  assert.equal(source.slice(startIndex, startIndex + remove.length), remove);
  const before = source.slice(0, startIndex);
  const position = {
    row: before.split("\n").length - 1,
    column: startIndex - before.lastIndexOf("\n") - 1,
  };
  const updated = before + insert + source.slice(startIndex + remove.length);
  const fresh = [];
  const edit = [];
  const restore = [];
  let peakKiB;
  for (
    let iteration = 0;
    iteration < warmupSamples + measurementSamples;
    iteration++
  ) {
    let start = performance.now();
    const tree = parser.parse(source);
    const freshMs = performance.now() - start;
    if (iteration === 0) peakKiB = process.resourceUsage().maxRSS;
    replace(tree, startIndex, position, remove, insert);
    start = performance.now();
    const edited = parser.parse(updated, tree);
    const editMs = performance.now() - start;
    replace(edited, startIndex, position, insert, remove);
    start = performance.now();
    parser.parse(source, edited);
    const restoreMs = performance.now() - start;
    if (iteration >= warmupSamples) {
      fresh.push(freshMs);
      edit.push(editMs);
      restore.push(restoreMs);
    }
  }
  const tree = parser.parse(source);
  const original = structure(tree.rootNode);
  replace(tree, startIndex, position, remove, insert);
  const edited = parser.parse(updated, tree);
  const changed = structure(edited.rootNode);
  const freshEdit = structure(parser.parse(updated).rootNode);
  replace(edited, startIndex, position, insert, remove);
  const repaired = structure(parser.parse(source, edited).rootNode);
  return {
    name,
    size,
    bytes: source.length,
    editedBytes: updated.length,
    fresh: median(fresh),
    edit: median(edit),
    restore: median(restore),
    peakKiB,
    original,
    changed,
    sameEdit: changed.digest === freshEdit.digest,
    sameRestore: repaired.digest === original.digest,
  };
}

const cases = [
  {
    name: "assignments",
    title: "central assignment edits stay responsive",
    sizes: [16, 64, 256],
    kind: "ordinary",
  },
  {
    name: "blocks",
    title:
      "editing the central condition in closed do, if and repeat blocks stays responsive",
    sizes: [16, 64, 256],
    kind: "ordinary",
  },
  {
    name: "assignments",
    title: "large assignment lists scale with the statement count",
    sizes: [1024, 4096, 16384],
    kind: "large",
  },
  ...["string", "comment"].flatMap((token) =>
    ["open", "close"].map((delimiter) => ({
      name: `${token}-${delimiter}`,
      title: `editing the equals sign in a long ${token} ${delimiter === "open" ? "opener" : "closer"} stays responsive`,
      sizes: [256, 1024, 4096],
      kind: "ordinary",
    })),
  ),
  ...[
    ["literal", "editing a short string scales with its body length"],
    [
      "calls",
      "editing a string argument scales with the number of method calls",
    ],
  ].map(([name, title]) => ({
    name,
    title,
    sizes: [256, 1024, 4096],
    kind: "large",
  })),
  {
    name: "mixed",
    title: "fixed-seed Lua tokens exercise recovery through a name edit",
    sizes: [4096, 8192, 16384],
    kind: "limit",
  },
  {
    name: "closed",
    title:
      "closed blocks with a missing local name scale with the statement count",
    sizes: [64, 256, 1024],
    kind: "large",
  },
  {
    name: "unnamed",
    title: "declarations without a name recover in proportion to their count",
    sizes: [1024, 4096, 16384],
    kind: "large",
  },
  {
    name: "nested",
    title: "nested do and if blocks recover at EOF",
    sizes: [64, 128, 256],
    kind: "limit",
  },
];

function runWorker(name, size) {
  return JSON.parse(
    run(process.execPath, [
      import.meta.filename,
      "--measure",
      name,
      String(size),
    ]),
  );
}

if (process.argv[2] === "--measure") {
  process.stdout.write(
    JSON.stringify(measure(process.argv[3], Number(process.argv[4]))),
  );
} else if (process.argv[2] === "--cases") {
  console.log(
    JSON.stringify(
      cases.flatMap(({ name, sizes }) => sizes.map((size) => ({ name, size }))),
    ),
  );
} else {
  for (const { name, title, sizes, kind } of cases) {
    test(title, (t) => {
      let previous;
      for (const size of sizes) {
        const row = runWorker(name, size);
        const times = ["fresh", "edit", "restore"].map((key) => {
          const ratio = previous
            ? ` (${(row[key] / previous[key]).toFixed(2)}×)`
            : "";
          return `${key} ${row[key].toFixed(2)} ms${ratio}`;
        });
        t.diagnostic(
          `${size} units, ${row.bytes} bytes, ${times.join(", ")}, peak RSS ${row.peakKiB} KiB, ${row.original.missing} missing, ${row.original.errorBytes} ERROR bytes`,
        );
        const damaged = ["mixed", "nested", "closed", "unnamed"].includes(name);
        assert.equal(row.original.hasError, damaged);
        assert.equal(row.changed.hasError, damaged || name.includes("-"));
        if (!row.original.hasError) {
          assert.equal(row.original.root, "chunk");
          assert.equal(row.original.end, row.bytes);
          assert.ok(row.sameRestore, "restored CST differs from fresh");
        }
        if (!row.changed.hasError) {
          assert.equal(row.changed.end, row.editedBytes);
          assert.ok(row.sameEdit, "edited CST differs from fresh");
        }
        if (kind === "large" && previous) {
          assert.ok(
            row.peakKiB <= previous.peakKiB * (size / previous.size),
            `${name} ${size}: peak RSS ${row.peakKiB} KiB`,
          );
        }
        for (const key of ["fresh", "edit", "restore"]) {
          if (kind === "ordinary") {
            assert.ok(
              row[key] < ordinaryBudgetMs,
              `${name} ${size} ${key}: ${row[key]} ms`,
            );
          } else if (kind === "large" && previous) {
            const budget =
              previous[key] * (size / previous.size) * growthAllowance +
              timingNoiseMs;
            assert.ok(
              row[key] <= budget,
              `${name} ${size} ${key}: ${row[key]} ms exceeds ${budget} ms`,
            );
          }
        }
        previous = row;
      }
    });
  }
}
