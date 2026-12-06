import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { run } from "./support/build.js";
import { createParser } from "./support/parser.js";

const warmups = 1;
const samples = 3;
const ordinaryBudgetMs = 1000;
const growthAllowance = 3;
const timingNoiseMs = 10;
const seed = 1;
const vocabulary =
  "x y 1 true and do end else then if for in while local return function ( ) [ ] { } = == + - , . : ;".split(
    " ",
  );
const lines = new Map([
  ["assignments", { unit: "x=1\n", removed: "1", inserted: "2" }],
  [
    "closed",
    { unit: "do if x then local end end\n", removed: "x", inserted: "y" },
  ],
  [
    "blocks",
    {
      unit: "do if x then f(x) end repeat f(x) until x end\n",
      removed: "x",
      inserted: "y",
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
    offset: tokens.slice(0, index).join(" ").length + 1,
    removed: tokens[index],
    inserted: "z",
  };
}

function fixture(name, size) {
  if (name === "mixed") return mixedTokens(size);
  const line = lines.get(name);
  if (line) {
    return {
      source: line.unit.repeat(size),
      offset:
        line.unit.length * Math.floor(size / 2) +
        line.unit.indexOf(line.removed),
      removed: line.removed,
      inserted: line.inserted,
    };
  }
  if (name === "nested") {
    const unit = "do if x then local end";
    return {
      source: Array(size).fill(unit).join(" "),
      offset: (unit.length + 1) * Math.floor(size / 2) + unit.indexOf("x"),
      removed: "x",
      inserted: "y",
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
    offset:
      delimiter === "open" ? source.indexOf("=") : source.lastIndexOf("="),
    removed: "=",
    inserted: "",
  };
}

function replace(tree, offset, position, removed, inserted) {
  tree.edit({
    startIndex: offset,
    oldEndIndex: offset + removed.length,
    newEndIndex: offset + inserted.length,
    startPosition: position,
    oldEndPosition: {
      row: position.row,
      column: position.column + removed.length,
    },
    newEndPosition: {
      row: position.row,
      column: position.column + inserted.length,
    },
  });
}

function structure(root) {
  const hash = createHash("sha256");
  const cursor = root.walk();
  let depth = 0;
  let issues = 0;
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
    if (type === "syntax_issue") issues++;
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
          issues,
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
  const { source, offset, removed, inserted } = fixture(name, size);
  assert.equal(source.slice(offset, offset + removed.length), removed);
  const before = source.slice(0, offset);
  const position = {
    row: before.split("\n").length - 1,
    column: offset - before.lastIndexOf("\n") - 1,
  };
  const updated = before + inserted + source.slice(offset + removed.length);
  const fresh = [];
  const edit = [];
  const restore = [];
  let peakKiB;
  for (let iteration = 0; iteration < warmups + samples; iteration++) {
    let start = performance.now();
    const tree = parser.parse(source);
    const freshMs = performance.now() - start;
    if (iteration === 0) peakKiB = process.resourceUsage().maxRSS;
    replace(tree, offset, position, removed, inserted);
    start = performance.now();
    const edited = parser.parse(updated, tree);
    const editMs = performance.now() - start;
    replace(edited, offset, position, inserted, removed);
    start = performance.now();
    parser.parse(source, edited);
    const restoreMs = performance.now() - start;
    if (iteration >= warmups) {
      fresh.push(freshMs);
      edit.push(editMs);
      restore.push(restoreMs);
    }
  }
  const tree = parser.parse(source);
  const original = structure(tree.rootNode);
  replace(tree, offset, position, removed, inserted);
  const edited = parser.parse(updated, tree);
  const changed = structure(edited.rootNode);
  const ambiguousName = name === "nested" || name === "closed";
  const reasons = ambiguousName
    ? ["missing_name", "missing_end"]
    : name.includes("-")
      ? ["missing_long_bracket_close"]
      : [];
  const reasonCounts = reasons.map(
    (reason) => edited.rootNode.descendantsOfType(reason).length,
  );
  const closedIfs = ambiguousName
    ? edited.rootNode
        .descendantsOfType("if_statement")
        .filter((node) => node.lastChild?.type === "end").length
    : undefined;
  const freshEdit = structure(parser.parse(updated).rootNode);
  replace(edited, offset, position, inserted, removed);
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
    reasonCounts,
    closedIfs,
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
  {
    name: "mixed",
    title: "fixed-seed Lua tokens retain diagnostics through a name edit",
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
    name: "nested",
    title: "nested do and if blocks retain missing names and ends at EOF",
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
          `${size} units, ${row.bytes} bytes, ${times.join(", ")}, peak RSS ${row.peakKiB} KiB, ${row.original.issues} issues, ${row.original.errorBytes} ERROR bytes`,
        );
        assert.equal(row.original.root, "chunk");
        assert.equal(row.original.end, row.bytes);
        assert.equal(row.changed.end, row.editedBytes);
        assert.equal(row.original.hasError || row.changed.hasError, false);
        assert.ok(row.sameEdit, `${size} units: edited CST differs from fresh`);
        assert.ok(
          row.sameRestore,
          `${size} units: restored CST differs from fresh`,
        );
        if (name === "mixed") {
          assert.ok(row.original.issues > 0);
          assert.equal(row.changed.issues, row.original.issues);
        } else if (name === "nested" || name === "closed") {
          const missingEnds = name === "nested" ? size : 0;
          assert.equal(row.original.issues, size + missingEnds);
          assert.equal(row.changed.issues, size + missingEnds);
          assert.deepEqual(row.reasonCounts, [size, missingEnds]);
          assert.equal(row.closedIfs, size);
          if (name === "closed") assert.equal(row.changed.children, size);
        } else if (lines.has(name)) {
          assert.equal(row.original.issues, 0);
          assert.equal(row.changed.issues, 0);
          assert.equal(row.original.children, size);
          assert.equal(row.changed.children, size);
        } else {
          assert.equal(row.original.issues, 0);
          assert.equal(row.changed.issues, 1);
          assert.deepEqual(row.reasonCounts, [1]);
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
