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

static void mock_advance(TSLexer *lexer, bool skip) {
  Input *in = (Input *)lexer;
  assert(!skip && in->input[in->pos]);
  lexer->lookahead = in->input[++in->pos];
}

static void mock_mark_end(TSLexer *lexer) {
  Input *in = (Input *)lexer;
  in->end = in->pos;
}

static bool mock_eof(const TSLexer *lexer) {
  return lexer->lookahead == 0;
}

#include "../src/scanner.c"

static void
expect_token(void *state, const char *input, enum Token token, size_t length) {
  Input in = {
    .lexer =
      {.advance = mock_advance,
        .mark_end = mock_mark_end,
        .eof = mock_eof,
        .lookahead = input[0]},
    .input = input,
    .end = SIZE_MAX
  };
  bool valid[TOKEN_COUNT] = {false};
  valid[token] = true;
  if (token == DECIMAL_ESCAPE_START || token == HEX_ESCAPE_START)
    valid[SINGLE_TEXT] = true;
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
  tree_sitter_lua_external_scanner_destroy(state);
}

int main(void) {
  Scanner state = {0};
  expect_token(&state, "\\0654", DECIMAL_ESCAPE_START, 1);
  expect_token(&state, "\\x41A", HEX_ESCAPE_START, 2);
  expect_token(&state, "--[==x", SHORT_COMMENT_OPEN, 2);
  expect_token(&state, "#\r\n", EMPTY_HASH_LINE, 1);
  expect_token(&state, "#\rx", HASH_LINE_OPEN, 1);
  restored_long_bracket_level_matches_only_the_original_closer();
  return 0;
}
