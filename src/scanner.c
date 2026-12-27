#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stdint.h>
#include <string.h>

typedef struct {
  uint32_t delimiter_width;
  uint32_t remaining_comments;
} Scanner;

static inline void advance(TSLexer *lexer) {
  lexer->advance(lexer, false);
}

static inline bool take_char(TSLexer *lexer, int32_t c) {
  if (lexer->lookahead != c) return false;
  advance(lexer);
  return true;
}

static inline bool ascii_in(int32_t c, const char *set) {
  return c > 0 && c < 128 && strchr(set, (int)c);
}

static bool emit(TSLexer *lexer, enum Token token) {
  lexer->result_symbol = token;
  return true;
}

static inline bool at_eof(const TSLexer *lexer) {
  return lexer->lookahead == 0 && lexer->eof(lexer);
}

static inline bool at_line_end(const TSLexer *lexer) {
  return lexer->lookahead == '\n' || lexer->lookahead == '\r' || at_eof(lexer);
}

static inline bool space(int32_t c) {
  return c == ' ' || (c >= '\t' && c <= '\r');
}

static bool take_scalar(TSLexer *lexer) {
  int32_t first = lexer->lookahead;
  if (first < 0) return false;
  advance(lexer);
  if (first < 0xd800 || first > 0xdfff) return true;
  int32_t low = lexer->lookahead;
  if (first > 0xdbff || low < 0xdc00 || low > 0xdfff) return false;
  advance(lexer);
  return true;
}

static bool hash_content(TSLexer *lexer, const bool *valid) {
  enum Token token = EMPTY_CONTENT;
  while (lexer->lookahead != '\n' && !at_eof(lexer)) {
    if (lexer->lookahead == '\r') {
      lexer->mark_end(lexer);
      advance(lexer);
      if (lexer->lookahead == '\n') return valid[token] && emit(lexer, token);
    } else if (!take_scalar(lexer)) {
      return false;
    }
    token = HASH_CONTENT;
  }
  lexer->mark_end(lexer);
  return valid[token] && emit(lexer, token);
}

static inline bool decimal(int32_t c) {
  return c >= '0' && c <= '9';
}

static inline bool identifier_start(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_';
}

static int digit_value(int32_t c) {
  if (decimal(c)) return (int)(c - '0');
  if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
  if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
  return -1;
}

static bool hex_prefix(TSLexer *lexer, const bool *valid) {
  advance(lexer);
  if (!ascii_in(lexer->lookahead, "xX")) return false;
  enum Token prefix =
    lexer->lookahead == 'x' ? HEX_PREFIX_LOWER : HEX_PREFIX_UPPER;
  advance(lexer);
  lexer->mark_end(lexer);
  take_char(lexer, '.');
  return valid[prefix] &&
    digit_value(lexer->lookahead) >= 0 &&
    emit(lexer, prefix);
}

static bool number_part(TSLexer *lexer, const bool *valid) {
  bool hex = valid[HEX_DIGITS];
  if (hex || valid[DECIMAL_DIGITS]) {
    bool any = false;
    while (
      hex ? digit_value(lexer->lookahead) >= 0 : decimal(lexer->lookahead)
    ) {
      advance(lexer);
      any = true;
    }
    if (any) return emit(lexer, hex ? HEX_DIGITS : DECIMAL_DIGITS);
  }
  int32_t c = lexer->lookahead;
  enum Token marker;
  switch (c) {
    case 'e':
      marker = EXPONENT_LOWER_E;
      break;
    case 'E':
      marker = EXPONENT_UPPER_E;
      break;
    case 'p':
      marker = EXPONENT_LOWER_P;
      break;
    case 'P':
      marker = EXPONENT_UPPER_P;
      break;
    default:
      return valid[NUMBER_END] &&
        c != '.' &&
        !identifier_start(c) &&
        !decimal(c) &&
        emit(lexer, NUMBER_END);
  }
  if (!valid[marker]) return false;
  advance(lexer);
  lexer->mark_end(lexer);
  if (ascii_in(lexer->lookahead, "+-")) advance(lexer);
  return decimal(lexer->lookahead) && emit(lexer, marker);
}

static bool code_point(TSLexer *lexer) {
  int digit = digit_value(lexer->lookahead);
  if (digit < 0) return false;
  uint32_t value = 0;
  do {
    if (value > (uint32_t)INT32_MAX / 16) return false;
    value = value * 16 + (unsigned)digit;
    advance(lexer);
    digit = digit_value(lexer->lookahead);
  } while (digit >= 0);
  return lexer->lookahead == '}';
}

static bool simple_escape(TSLexer *lexer) {
  int32_t c = lexer->lookahead;
  if (take_char(lexer, 'z')) {
    while (space(lexer->lookahead)) advance(lexer);
    return true;
  }
  if (c == '\n' || c == '\r') {
    advance(lexer);
    take_char(lexer, c == '\n' ? '\r' : '\n');
    return true;
  }
  if (!ascii_in(c, "abfnrtv\\'\"")) return false;
  advance(lexer);
  return true;
}

static bool escape(TSLexer *lexer, const bool *valid) {
  advance(lexer);
  if (decimal(lexer->lookahead)) {
    lexer->mark_end(lexer);
    int value = 0;
    for (unsigned i = 0; i < 3 && decimal(lexer->lookahead); ++i) {
      value = 10 * value + lexer->lookahead - '0';
      advance(lexer);
    }
    return valid[DECIMAL_ESCAPE_START] &&
      value <= 255 &&
      emit(lexer, DECIMAL_ESCAPE_START);
  }
  if (take_char(lexer, 'x')) {
    lexer->mark_end(lexer);
    for (unsigned i = 0; i < 2; ++i) {
      if (digit_value(lexer->lookahead) < 0) return false;
      advance(lexer);
    }
    return valid[HEX_ESCAPE_START] && emit(lexer, HEX_ESCAPE_START);
  }
  if (take_char(lexer, 'u')) {
    lexer->mark_end(lexer);
    return valid[UNICODE_ESCAPE_START] &&
      take_char(lexer, '{') &&
      code_point(lexer) &&
      emit(lexer, UNICODE_ESCAPE_START);
  }
  return valid[SIMPLE_ESCAPE] &&
    simple_escape(lexer) &&
    emit(lexer, SIMPLE_ESCAPE);
}

static bool short_text(TSLexer *lexer, enum Token token) {
  const int32_t quote = token == SINGLE_TEXT ? '\'' : '"';
  bool any = false;
  while (
    !at_line_end(lexer) && lexer->lookahead != quote && lexer->lookahead != '\\'
  ) {
    if (!take_scalar(lexer)) return false;
    any = true;
  }
  return any && emit(lexer, token);
}

static uint32_t long_bracket_width(TSLexer *lexer) {
  uint32_t width = 2;
  while (take_char(lexer, '=')) ++width;
  return width;
}

static uint32_t long_open_tail(TSLexer *lexer) {
  uint32_t width = long_bracket_width(lexer);
  return take_char(lexer, '[') ? width : 0;
}

static uint32_t take_long_open(TSLexer *lexer) {
  return take_char(lexer, '[') ? long_open_tail(lexer) : 0;
}

static bool long_close_tail(TSLexer *lexer, uint32_t width) {
  return long_bracket_width(lexer) == width && take_char(lexer, ']');
}

static bool take_comment_prefix(TSLexer *lexer) {
  return take_char(lexer, '-') && take_char(lexer, '-');
}

static bool skip_line(TSLexer *lexer) {
  while (!at_line_end(lexer)) {
    if (!take_scalar(lexer)) return false;
  }
  return true;
}

static void look_past_keyword_prefix(TSLexer *lexer) {
  size_t first = 0;
  size_t last = sizeof(LUA_KEYWORDS) / sizeof(LUA_KEYWORDS[0]) - 1;
  for (size_t i = 0; lexer->lookahead > 0; ++i) {
    int32_t c = lexer->lookahead;
    if (c < LUA_KEYWORDS[first][i] || c > LUA_KEYWORDS[last][i]) return;
    while (LUA_KEYWORDS[first][i] < c) ++first;
    if (LUA_KEYWORDS[first][i] != c) return;
    while (LUA_KEYWORDS[last][i] > c) --last;
    advance(lexer);
  }
}

static void look_past_token_start(TSLexer *lexer) {
  int32_t c = lexer->lookahead;
  if (identifier_start(c)) {
    look_past_keyword_prefix(lexer);
  } else if (ascii_in(c, ".[<>=~:/")) {
    advance(lexer);
    if (c == '.') take_char(lexer, '.');
  }
}

static bool
scan_to_long_close(TSLexer *lexer, uint32_t width, bool mark_content) {
  for (;;) {
    while (lexer->lookahead != ']' && !at_eof(lexer)) {
      if (!take_scalar(lexer)) return false;
    }
    if (mark_content) lexer->mark_end(lexer);
    if (!take_char(lexer, ']') || long_close_tail(lexer, width)) return true;
  }
}

static bool skip_comment_body(TSLexer *lexer, uint32_t width) {
  return width ? scan_to_long_close(lexer, width, false) : skip_line(lexer);
}

static bool look_past_comments(TSLexer *lexer, uint32_t *remaining) {
  for (;;) {
    while (space(lexer->lookahead)) advance(lexer);
    if (lexer->lookahead != '-') return true;
    if (!take_comment_prefix(lexer)) return false;
    ++*remaining;
    if (!skip_comment_body(lexer, take_long_open(lexer))) return false;
  }
}

static bool anonymous_function(TSLexer *lexer, Scanner *state) {
  for (const char *p = "function"; *p; ++p) {
    if (!take_char(lexer, *p)) return false;
  }
  lexer->mark_end(lexer);
  uint32_t remaining = 0;
  if (!look_past_comments(lexer, &remaining) || lexer->lookahead != '(')
    return false;
  state->remaining_comments = remaining;
  return emit(lexer, ANONYMOUS_FUNCTION);
}

static bool value_start(TSLexer *lexer, const bool *valid) {
  lexer->mark_end(lexer);
  uint32_t comments = 0;
  bool missing =
    look_past_comments(lexer, &comments) && ascii_in(lexer->lookahead, ")}");
  enum Token token = missing ? VALUE_MISSING : VALUE_FOLLOWS;
  return valid[token] && emit(lexer, token);
}

static bool comment(TSLexer *lexer, Scanner *state, const bool *valid) {
  lexer->mark_end(lexer);
  if (!take_comment_prefix(lexer)) return false;
  uint32_t width = take_long_open(lexer);
  enum Token token = width ? LONG_COMMENT_START : SHORT_COMMENT_START;
  if (!valid[token]) return false;
  if (state->remaining_comments) {
    --state->remaining_comments;
  } else if (
    skip_comment_body(lexer, width) &&
    look_past_comments(lexer, &state->remaining_comments)
  ) {
    look_past_token_start(lexer);
  }
  state->delimiter_width = width;
  return emit(lexer, token);
}

static bool long_body(TSLexer *lexer, Scanner *state, const bool *valid) {
  if (at_eof(lexer) || lexer->lookahead < 0) return false;
  if (take_char(lexer, ']')) {
    lexer->mark_end(lexer);
    if (long_close_tail(lexer, state->delimiter_width)) {
      if (!valid[LONG_BRACKET_CLOSE]) return false;
      state->delimiter_width = 0;
      return emit(lexer, LONG_BRACKET_CLOSE);
    }
  }
  enum Token content =
    valid[LONG_COMMENT_CONTENT] ? LONG_COMMENT_CONTENT : LONG_STRING_CONTENT;
  return valid[content] &&
    scan_to_long_close(lexer, state->delimiter_width, true) &&
    emit(lexer, content);
}

static bool token_start(TSLexer *lexer, Scanner *state, const bool *valid) {
  while (space(lexer->lookahead)) lexer->advance(lexer, true);
  if (lexer->lookahead == 'f' && valid[ANONYMOUS_FUNCTION])
    return anonymous_function(lexer, state);
  if (
    lexer->lookahead == '0' &&
    (valid[HEX_PREFIX_LOWER] || valid[HEX_PREFIX_UPPER])
  )
    return hex_prefix(lexer, valid);
  if (lexer->lookahead == '[' && valid[LONG_BRACKET_OPEN]) {
    advance(lexer);
    lexer->mark_end(lexer);
    uint32_t width = long_open_tail(lexer);
    if (!width) return false;
    state->delimiter_width = width;
    return emit(lexer, LONG_BRACKET_OPEN);
  }
  if (valid[ERROR_SENTINEL]) return false;
  if (valid[LEADING_POINT] && take_char(lexer, '.'))
    return decimal(lexer->lookahead) && emit(lexer, LEADING_POINT);
  return lexer->lookahead == '-' && comment(lexer, state, valid);
}

void *tree_sitter_lua_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_lua_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned
tree_sitter_lua_external_scanner_serialize(void *payload, char *buffer) {
  const Scanner *state = payload;
  if (!state || (!state->delimiter_width && !state->remaining_comments))
    return 0;
  memcpy(buffer, state, sizeof(*state));
  return sizeof(*state);
}

void tree_sitter_lua_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  Scanner *state = payload;
  if (!state) return;
  if (length == sizeof(*state)) memcpy(state, buffer, sizeof(*state));
  else *state = (Scanner){0};
}

bool tree_sitter_lua_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  Scanner *state = payload;
  if (!state) return false;
  if (valid[ERROR_SENTINEL]) return token_start(lexer, state, valid);
  if (valid[COMMENT_PREFIX])
    return take_comment_prefix(lexer) && emit(lexer, COMMENT_PREFIX);
  if (valid[CODE_POINT]) return code_point(lexer) && emit(lexer, CODE_POINT);
  if (valid[SINGLE_TEXT] || valid[DOUBLE_TEXT]) {
    if (lexer->lookahead == '\\') return escape(lexer, valid);
    return short_text(lexer, valid[SINGLE_TEXT] ? SINGLE_TEXT : DOUBLE_TEXT);
  }
  if (valid[SHORT_CONTENT]) {
    if (at_line_end(lexer))
      return valid[EMPTY_CONTENT] && emit(lexer, EMPTY_CONTENT);
    return skip_line(lexer) && emit(lexer, SHORT_CONTENT);
  }
  if (valid[HASH_CONTENT]) return hash_content(lexer, valid);
  if (valid[HASH_LINE_OPEN] && take_char(lexer, '#'))
    return emit(lexer, HASH_LINE_OPEN);
  if (valid[FILE_START]) return emit(lexer, FILE_START);
  if (
    state->delimiter_width &&
    (valid[LONG_STRING_CONTENT] ||
      valid[LONG_COMMENT_CONTENT] ||
      valid[LONG_BRACKET_CLOSE])
  )
    return long_body(lexer, state, valid);
  if (valid[DECIMAL_DIGITS] || valid[HEX_DIGITS] || valid[NUMBER_END])
    return number_part(lexer, valid);
  if (valid[VALUE_FOLLOWS]) return value_start(lexer, valid);

  return token_start(lexer, state, valid);
}
