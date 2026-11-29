import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateParsers, root } from "./tree-sitter.js";

const directory = mkdtempSync(join(tmpdir(), "lua-generated-"));
try {
  generateParsers(directory);
  for (const file of [
    "grammar.json",
    "node-types.json",
    "parser.c",
    "tokens.h",
    "tree_sitter/alloc.h",
    "tree_sitter/array.h",
    "tree_sitter/parser.h",
  ]) {
    const generated = readFileSync(join(directory, "src", file));
    if (!generated.equals(readFileSync(join(root, "src", file)))) {
      throw new Error(`src/${file} is stale. Run npm run generate.`);
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
