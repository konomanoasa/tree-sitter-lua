use konomanoasa_tree_sitter_lua as grammar;
use tree_sitter::{Parser, Query, QueryCursor, StreamingIterator};

#[test]
fn long_string_function_has_a_name_capture_and_chunk_metadata() {
  let source = "function sample() return [=[text]=] end";
  let language = grammar::LANGUAGE.into();
  let mut parser = Parser::new();
  parser.set_language(&language).unwrap();
  let tree = parser.parse(source, None).unwrap();
  let root = tree.root_node();
  assert_eq!(root.kind(), "chunk");
  assert_eq!(root.byte_range(), 0..source.len());
  assert!(!root.has_error());
  assert!(grammar::NODE_TYPES.contains("\"type\": \"chunk\""));
  let query = Query::new(&language, grammar::HIGHLIGHTS_QUERY).unwrap();
  let mut cursor = QueryCursor::new();
  let mut captures = cursor.captures(&query, root, source.as_bytes());
  let mut names = Vec::new();
  while let Some((matched, index)) = captures.next() {
    let capture = matched.captures()[*index];
    if query.capture_names()[capture.index as usize] == "function" {
      names.push(capture.node.utf8_text(source.as_bytes()).unwrap());
    }
  }
  assert_eq!(names, ["sample"]);
}

#[test]
fn do_statement_has_a_zero_width_missing_end_at_eof() {
  let mut parser = Parser::new();
  parser.set_language(&grammar::LANGUAGE.into()).unwrap();
  let tree = parser.parse("do x=1", None).unwrap();
  let statement = tree.root_node().named_child(0).unwrap();
  let issue = statement.child_by_field_name("issue").unwrap();
  let outcome = issue.named_child(0).unwrap();
  assert_eq!(issue.kind(), "syntax_issue");
  assert_eq!(issue.byte_range(), 6..6);
  assert_eq!(outcome.kind(), "incomplete_syntax");
  assert_eq!(outcome.named_child(0).unwrap().kind(), "missing_end");
  assert!(grammar::NODE_TYPES.contains("\"type\": \"syntax_issue\""));
}
