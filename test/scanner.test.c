#include "../src/tree_sitter/parser.h"
#include <assert.h>
#ifdef TREE_SITTER_REUSE_ALLOCATOR
#include <stdlib.h>
void *(*ts_current_calloc)(size_t, size_t) = calloc;
void (*ts_current_free)(void *) = free;
#endif

typedef struct {
  TSLexer lexer;
  const char *input;
  size_t pos, end;
} Input;

static void step(TSLexer *lexer, bool skip) {
  Input *in = (Input *)lexer;
  assert(!skip && in->input[in->pos]);
  lexer->lookahead = in->input[++in->pos];
}

static void mark(TSLexer *lexer) {
  Input *in = (Input *)lexer;
  in->end = in->pos;
}

static bool eof(const TSLexer *lexer) {
  return lexer->lookahead == 0;
}

#include "../src/scanner.c"

static void
expect_token(void *state, const char *input, enum Token token, size_t length) {
  Input in = {
    .lexer =
      {.advance = step, .mark_end = mark, .eof = eof, .lookahead = input[0]},
    .input = input,
    .end = SIZE_MAX
  };
  bool valid[TOKEN_COUNT];
  for (size_t i = 0; i < TOKEN_COUNT; ++i)
    valid[i] = token == ERROR_SENTINEL || i == (size_t)token;
  assert(tree_sitter_lua_external_scanner_scan(state, &in.lexer, valid));
  assert(in.lexer.result_symbol == token);
  assert((in.end == SIZE_MAX ? in.pos : in.end) == length);
}

static void restored_long_bracket_level_matches_only_the_original_closer(void) {
  char snapshot[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  void *state = tree_sitter_lua_external_scanner_create();
  expect_token(state, "[==[", LONG_BRACKET_OPEN, 4);
  unsigned size = tree_sitter_lua_external_scanner_serialize(state, snapshot);
  assert(size > 0 && size <= sizeof(snapshot));
  tree_sitter_lua_external_scanner_destroy(state);
  state = tree_sitter_lua_external_scanner_create();
  tree_sitter_lua_external_scanner_deserialize(state, snapshot, size);
  expect_token(state, "]=]x]==]", LONG_CONTENT, 4);
  expect_token(state, "]==]", LONG_BRACKET_CLOSE, 4);
  assert(tree_sitter_lua_external_scanner_serialize(state, snapshot) == 0);
  expect_token(state, "[==[", LONG_BRACKET_OPEN, 4);
  expect_token(state, "", ISSUE_EOF, 0);
  assert(tree_sitter_lua_external_scanner_serialize(state, snapshot) == 0);
  tree_sitter_lua_external_scanner_destroy(state);
}

static void recovery_consumes_a_whitespace_run_as_one_unexpected_token(void) {
  Scanner state = {0};
  expect_token(&state, " \t\v\f\r\n)", ERROR_SENTINEL, 6);
}

int main(void) {
  recovery_consumes_a_whitespace_run_as_one_unexpected_token();
  restored_long_bracket_level_matches_only_the_original_closer();
  return 0;
}
