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

export function hasSyntaxProblem(node) {
  return node.hasError || node.descendantsOfType("syntax_issue").length > 0;
}

export function retainedStructure(node, field = null) {
  if (node.isMissing) return [];
  const children = node.children.flatMap((child, index) =>
    retainedStructure(child, node.fieldNameForChild(index)),
  );
  if (node.isError) return children;
  return [
    [
      field,
      node.type,
      node.isNamed,
      node.startIndex,
      node.endIndex,
      node.startPosition,
      node.endPosition,
      children,
    ],
  ];
}
