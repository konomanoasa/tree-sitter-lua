use konomanoasa_tree_sitter_lua as grammar;
use tree_sitter::{Parser, Query, QueryCursor, StreamingIterator};

#[test]
fn long_string_function_has_a_name_capture_and_chunk_metadata() {
  let source = "function sample(s) return s:match [=[(%d+)]=] end";
  let language = grammar::LANGUAGE.into();
  let mut parser = Parser::new();
  parser.set_language(&language).unwrap();
  assert_eq!(language.name(), Some("lua"));
  let tree = parser.parse(source, None).unwrap();
  let root = tree.root_node();
  assert_eq!(root.kind(), "chunk");
  assert_eq!(root.byte_range(), 0..source.len());
  assert!(!root.has_error());
  assert!(
    root
      .to_sexp()
      .contains("pattern: (pattern (pattern_capture")
  );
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
  assert!(grammar::NODE_TYPES.contains("\"type\": \"pattern\""));
}
