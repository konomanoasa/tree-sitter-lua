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

static Input mock_input(const char *input) {
  Input in = {
    .lexer =
      {.advance = mock_advance,
        .mark_end = mock_mark_end,
        .eof = mock_eof,
        .lookahead = input[0]},
    .input = input,
    .end = SIZE_MAX
  };
  return in;
}

static void
expect_token(void *state, const char *input, enum Token token, size_t length) {
  Input in = mock_input(input);
  bool valid[TOKEN_COUNT] = {false};
  valid[token] = true;
  if (token == DECIMAL_ESCAPE_START || token == HEX_ESCAPE_START)
    valid[SINGLE_TEXT] = true;
  if (token == EMPTY_CONTENT) valid[HASH_CONTENT] = true;
  assert(tree_sitter_lua_external_scanner_scan(state, &in.lexer, valid));
  assert(in.lexer.result_symbol == token);
  assert((in.end == SIZE_MAX ? in.pos : in.end) == length);
}

typedef struct {
  const char *text;
  enum Token token;
  size_t length;
} Start;

static void
expect_starts(const bool *valid, const Start *starts, size_t count) {
  for (size_t i = 0; i < count; ++i) {
    Scanner state = {0};
    Input in = mock_input(starts[i].text);
    bool found =
      tree_sitter_lua_external_scanner_scan(&state, &in.lexer, valid);
    assert(found == (starts[i].token != TOKEN_COUNT));
    if (found) {
      assert(in.lexer.result_symbol == starts[i].token);
      assert((in.end == SIZE_MAX ? in.pos : in.end) == starts[i].length);
    }
  }
}

static void numerals_start_only_if_their_spelling_and_end_are_valid(void) {
  const bool valid[TOKEN_COUNT] = {
    [LEADING_DIGITS] = true,
    [LEADING_POINT] = true,
    [HEX_PREFIX_LOWER] = true,
    [HEX_PREFIX_UPPER] = true,
  };
  const Start starts[] = {
    {"12.5e-3)", LEADING_DIGITS, 2},
    {"0", LEADING_DIGITS, 1},
    {"1.", LEADING_DIGITS, 1},
    {".5E3 ", LEADING_POINT, 1},
    {"0x.8p+1,", HEX_PREFIX_LOWER, 2},
    {"0XFe+1", HEX_PREFIX_UPPER, 2},
    {"1y", TOKEN_COUNT, 0},
    {"1..2", TOKEN_COUNT, 0},
    {".5.", TOKEN_COUNT, 0},
    {".e1", TOKEN_COUNT, 0},
    {"0x", TOKEN_COUNT, 0},
    {"0x.p1", TOKEN_COUNT, 0},
    {"1e+\nlocal", TOKEN_COUNT, 0},
    {"0x1p-\nlocal", TOKEN_COUNT, 0},
    {"0x1p5f", TOKEN_COUNT, 0},
  };
  expect_starts(valid, starts, sizeof(starts) / sizeof(starts[0]));
}

static void recovery_recognizes_only_unambiguous_starts(void) {
  bool valid[TOKEN_COUNT];
  for (size_t i = 0; i < TOKEN_COUNT; ++i) valid[i] = true;
  const Start starts[] = {
    {"function --line\n--[[note]] ()", ANONYMOUS_FUNCTION, 8},
    {"function --[[note]] f()", TOKEN_COUNT, 0},
    {"functionality()", TOKEN_COUNT, 0},
    {"0X.f", HEX_PREFIX_UPPER, 2},
    {"12 local", LEADING_DIGITS, 2},
    {"12local", TOKEN_COUNT, 0},
    {".5", TOKEN_COUNT, 0},
    {"e+2", TOKEN_COUNT, 0},
    {"[=[if ok then]=]", LONG_BRACKET_OPEN, 1},
    {")", TOKEN_COUNT, 0},
    {"--comment", TOKEN_COUNT, 0},
    {"text", TOKEN_COUNT, 0},
  };
  expect_starts(valid, starts, sizeof(starts) / sizeof(starts[0]));
}

static void closers_after_blank_space_and_comments_leave_no_value(void) {
  bool valid[TOKEN_COUNT] = {
    [VALUE_FOLLOWS] = true,
    [VALUE_MISSING] = true,
    [SHORT_COMMENT_START] = true,
    [LONG_COMMENT_START] = true,
  };
  const struct {
    const char *text;
    enum Token token;
  } cases[] = {
    {" )", VALUE_MISSING},
    {" --line\n--[[note]] )", VALUE_MISSING},
    {"}", VALUE_MISSING},
    {" --line\n b)", VALUE_FOLLOWS},
    {" -1)", VALUE_FOLLOWS},
    {" --[[ )", VALUE_FOLLOWS},
    {"", VALUE_FOLLOWS},
  };
  for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
    Scanner state = {0};
    Input in = mock_input(cases[i].text);
    assert(tree_sitter_lua_external_scanner_scan(&state, &in.lexer, valid));
    assert(in.lexer.result_symbol == cases[i].token);
    assert(in.end == 0);
  }
}

static void restored_long_bracket_level_matches_only_the_original_closer(void) {
  char snapshot[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  void *state = tree_sitter_lua_external_scanner_create();
  expect_token(state, "[==[", LONG_BRACKET_OPEN, 1);
  unsigned size = tree_sitter_lua_external_scanner_serialize(state, snapshot);
  assert(size > 0 && size <= sizeof(snapshot));
  tree_sitter_lua_external_scanner_destroy(state);
  state = tree_sitter_lua_external_scanner_create();
  tree_sitter_lua_external_scanner_deserialize(state, snapshot, size);
  expect_token(state, "]=]x]==]", LONG_STRING_CONTENT, 4);
  expect_token(state, "]==]", LONG_BRACKET_CLOSE, 1);
  assert(tree_sitter_lua_external_scanner_serialize(state, snapshot) == 0);
  tree_sitter_lua_external_scanner_destroy(state);
}

int main(void) {
  Scanner state = {0};
  expect_token(&state, "\\0654", DECIMAL_ESCAPE_START, 1);
  expect_token(&state, "\\x41A", HEX_ESCAPE_START, 2);
  expect_token(&state, "--[==x", SHORT_COMMENT_START, 0);
  expect_token(&state, "--[==[x]==]", LONG_COMMENT_START, 0);
  expect_token(&state, "--[==[x]==]", COMMENT_PREFIX, 2);
  expect_token(&state, "x]==]", LONG_COMMENT_CONTENT, 1);
  expect_token(&state, "]==]", LONG_BRACKET_CLOSE, 1);
  expect_token(&state, "\r\n", EMPTY_CONTENT, 0);
  expect_token(&state, "\rx", HASH_CONTENT, 2);
  numerals_start_only_if_their_spelling_and_end_are_valid();
  recovery_recognizes_only_unambiguous_starts();
  closers_after_blank_space_and_comments_leave_no_value();
  restored_long_bracket_level_matches_only_the_original_closer();
  return 0;
}
