package tree_sitter_lua_test

import (
	"testing"

	grammar "github.com/konomanoasa/tree-sitter-lua/bindings/go"
	sitter "github.com/tree-sitter/go-tree-sitter"
)

func TestParsesLuaFunctionWithLongString(t *testing.T) {
	source := []byte("function sample(s) return s:match [=[(%d+)]=] end")
	language := sitter.NewLanguage(grammar.Language())
	parser := sitter.NewParser()
	defer parser.Close()
	if err := parser.SetLanguage(language); err != nil {
		t.Fatal(err)
	}
	tree := parser.Parse(source, nil)
	if tree == nil {
		t.Fatal("parser returned no tree")
	}
	defer tree.Close()
	root := tree.RootNode()
	if root.Kind() != "chunk" || root.HasError() || root.Utf8Text(source) != string(source) {
		t.Fatalf("expected a complete chunk, got %s", root.ToSexp())
	}
}
