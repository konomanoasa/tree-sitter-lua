import lua from "@konomanoasa/tree-sitter-lua";
import Parser from "tree-sitter";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(lua);
  return parser;
}
