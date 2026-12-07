import lua from "@konomanoasa/tree-sitter-lua";
import Parser from "tree-sitter";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(lua);
  return parser;
}

export function snapshot(node) {
  return [
    node.type,
    node.isNamed,
    node.isMissing,
    node.startIndex,
    node.endIndex,
    node.startPosition,
    node.endPosition,
    ...node.children.map((child, index) => [
      node.fieldNameForChild(index),
      snapshot(child),
    ]),
  ];
}
