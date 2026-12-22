#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stdint.h>
#include <string.h>

typedef struct {
  uint32_t delimiter_width;
  uint32_t remaining_long_comments;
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

static bool hash_content(TSLexer *lexer) {
  while (lexer->lookahead != '\n' && !at_eof(lexer)) {
    if (lexer->lookahead == '\r') {
      lexer->mark_end(lexer);
      advance(lexer);
      if (lexer->lookahead == '\n') return emit(lexer, HASH_CONTENT);
    } else if (!take_scalar(lexer)) {
      return false;
    }
  }
  lexer->mark_end(lexer);
  return emit(lexer, HASH_CONTENT);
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

static bool number_part(TSLexer *lexer, const bool *valid) {
  int32_t c = lexer->lookahead;
  if (valid[HEX_DIGITS] || valid[DECIMAL_DIGITS]) {
    bool hex = valid[HEX_DIGITS];
    bool any = false;
    while (hex ? digit_value(c) >= 0 : decimal(c)) {
      advance(lexer);
      c = lexer->lookahead;
      any = true;
    }
    if (any) return emit(lexer, hex ? HEX_DIGITS : DECIMAL_DIGITS);
  }
  enum Token marker;
  if (c == 'e' || c == 'E')
    marker = c == 'e' ? EXPONENT_LOWER_E : EXPONENT_UPPER_E;
  else if (c == 'p' || c == 'P')
    marker = c == 'p' ? EXPONENT_LOWER_P : EXPONENT_UPPER_P;
  else
    return valid[NUMBER_END] &&
      c != '.' &&
      !identifier_start(c) &&
      !decimal(c) &&
      emit(lexer, NUMBER_END);
  if (!valid[marker]) return false;
  advance(lexer);
  return emit(lexer, marker);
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

static uint32_t take_long_open(TSLexer *lexer) {
  if (!take_char(lexer, '[')) return 0;
  uint32_t width = long_bracket_width(lexer);
  return take_char(lexer, '[') ? width : 0;
}

static bool take_long_close(TSLexer *lexer, uint32_t width) {
  return take_char(lexer, ']') &&
    long_bracket_width(lexer) == width &&
    take_char(lexer, ']');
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
    if (lexer->lookahead != ']' || take_long_close(lexer, width)) return true;
  }
}

static uint32_t look_past_comments(TSLexer *lexer, uint32_t width) {
  uint32_t remaining = 0;
  for (;;) {
    if (width) scan_to_long_close(lexer, width, false);
    else skip_line(lexer);
    while (space(lexer->lookahead)) advance(lexer);
    if (lexer->lookahead != '-') {
      look_past_token_start(lexer);
      return remaining;
    }
    if (!take_comment_prefix(lexer)) return remaining;
    width = take_long_open(lexer);
    if (width) ++remaining;
  }
}

static bool comment(TSLexer *lexer, Scanner *state, const bool *valid) {
  if (!take_comment_prefix(lexer)) return false;
  lexer->mark_end(lexer);
  if (at_line_end(lexer))
    return valid[EMPTY_SHORT_COMMENT] && emit(lexer, EMPTY_SHORT_COMMENT);
  uint32_t width = take_long_open(lexer);
  if (!width)
    return valid[SHORT_COMMENT_OPEN] && emit(lexer, SHORT_COMMENT_OPEN);
  if (!valid[LONG_COMMENT_OPEN]) return false;
  lexer->mark_end(lexer);
  if (state->remaining_long_comments) {
    --state->remaining_long_comments;
  } else {
    state->remaining_long_comments = look_past_comments(lexer, width);
  }
  state->delimiter_width = width;
  return emit(lexer, LONG_COMMENT_OPEN);
}

static bool long_body(TSLexer *lexer, Scanner *state, const bool *valid) {
  if (at_eof(lexer) || lexer->lookahead < 0) return false;
  if (take_long_close(lexer, state->delimiter_width)) {
    if (!valid[LONG_BRACKET_CLOSE]) return false;
    state->delimiter_width = 0;
    return emit(lexer, LONG_BRACKET_CLOSE);
  }
  if (!valid[LONG_CONTENT]) return false;
  return scan_to_long_close(lexer, state->delimiter_width, true) &&
    emit(lexer, LONG_CONTENT);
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
  if (!state || (!state->delimiter_width && !state->remaining_long_comments))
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
  if (valid[ERROR_SENTINEL] || !state) return false;
  if (valid[CODE_POINT]) return code_point(lexer) && emit(lexer, CODE_POINT);
  if (valid[SINGLE_TEXT] || valid[DOUBLE_TEXT]) {
    if (lexer->lookahead == '\\') return escape(lexer, valid);
    return short_text(lexer, valid[SINGLE_TEXT] ? SINGLE_TEXT : DOUBLE_TEXT);
  }
  if (valid[SHORT_CONTENT])
    return !at_line_end(lexer) &&
      skip_line(lexer) &&
      emit(lexer, SHORT_CONTENT);
  if (valid[HASH_CONTENT]) return hash_content(lexer);
  if (
    (valid[HASH_LINE_OPEN] || valid[EMPTY_HASH_LINE]) && take_char(lexer, '#')
  ) {
    lexer->mark_end(lexer);
    if (
      at_eof(lexer) ||
      lexer->lookahead == '\n' ||
      (take_char(lexer, '\r') && lexer->lookahead == '\n')
    )
      return valid[EMPTY_HASH_LINE] && emit(lexer, EMPTY_HASH_LINE);
    return valid[HASH_LINE_OPEN] && emit(lexer, HASH_LINE_OPEN);
  }
  if (valid[FILE_START]) return emit(lexer, FILE_START);
  if (
    state->delimiter_width && (valid[LONG_CONTENT] || valid[LONG_BRACKET_CLOSE])
  )
    return long_body(lexer, state, valid);

  if (valid[DECIMAL_DIGITS] || valid[HEX_DIGITS] || valid[NUMBER_END])
    return number_part(lexer, valid);

  if (valid[SPACE] && space(lexer->lookahead)) {
    do {
      advance(lexer);
    } while (space(lexer->lookahead));
    return emit(lexer, SPACE);
  }
  if (valid[CONCAT] && take_char(lexer, '.'))
    return take_char(lexer, '.') &&
      lexer->lookahead != '.' &&
      emit(lexer, CONCAT);
  if (valid[GREATER] && take_char(lexer, '>')) {
    return lexer->lookahead != '=' &&
      lexer->lookahead != '>' &&
      emit(lexer, GREATER);
  }

  if (
    lexer->lookahead == '-' &&
    (valid[SHORT_COMMENT_OPEN] ||
      valid[EMPTY_SHORT_COMMENT] ||
      valid[LONG_COMMENT_OPEN])
  )
    return comment(lexer, state, valid);
  if (lexer->lookahead == '[' && valid[LONG_BRACKET_OPEN]) {
    uint32_t width = take_long_open(lexer);
    if (!width) return false;
    state->delimiter_width = width;
    return emit(lexer, LONG_BRACKET_OPEN);
  }
  return false;
}
