#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stdint.h>
#include <string.h>

typedef struct {
  uint32_t delimiter_width;
  uint32_t remaining_long_comments;
} Scanner;

static void advance(TSLexer *lexer) {
  lexer->advance(lexer, false);
}

static bool emit(TSLexer *lexer, enum Token token) {
  lexer->result_symbol = token;
  return true;
}

static bool space(int32_t c) {
  return c == ' ' || (c >= '\t' && c <= '\r');
}

static bool hash_line(TSLexer *lexer) {
  while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
    if (lexer->lookahead == '\r') {
      lexer->mark_end(lexer);
      advance(lexer);
      if (lexer->lookahead == '\n') return emit(lexer, HASH_LINE);
    } else {
      advance(lexer);
    }
  }
  lexer->mark_end(lexer);
  return emit(lexer, HASH_LINE);
}

static bool decimal(int32_t c) {
  return c >= '0' && c <= '9';
}

static bool letter(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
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
      c != '_' &&
      !letter(c) &&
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
  return lexer->lookahead == '}' && emit(lexer, CODE_POINT);
}

static bool escape(TSLexer *lexer, const bool *valid) {
  advance(lexer);
  int32_t c = lexer->lookahead;
  if (c == 'u') {
    advance(lexer);
    return valid[UNICODE_ESCAPE_START] &&
      lexer->lookahead == '{' &&
      emit(lexer, UNICODE_ESCAPE_START);
  }
  if (!valid[SIMPLE_ESCAPE]) return false;
  if (c == 'z') {
    advance(lexer);
    while (space(lexer->lookahead)) advance(lexer);
  } else if (c == '\n' || c == '\r') {
    advance(lexer);
    if (lexer->lookahead == (c == '\n' ? '\r' : '\n')) advance(lexer);
  } else if (decimal(c)) {
    unsigned value = 0;
    for (unsigned i = 0; i < 3 && decimal(lexer->lookahead); ++i) {
      value = 10 * value + (unsigned)(lexer->lookahead - '0');
      advance(lexer);
    }
    if (value > 255) return false;
  } else if (c == 'x') {
    advance(lexer);
    for (unsigned i = 0; i < 2; ++i) {
      if (digit_value(lexer->lookahead) < 0) return false;
      advance(lexer);
    }
  } else if (c > 0 && c < 128 && strchr("abfnrtv\\'\"", (int)c)) {
    advance(lexer);
  } else {
    return false;
  }
  return emit(lexer, SIMPLE_ESCAPE);
}

static bool short_text(TSLexer *lexer, enum Token token) {
  const int32_t quote = token == SINGLE_TEXT ? '\'' : '"';
  bool any = false;
  while (
    !lexer->eof(lexer) &&
    lexer->lookahead != quote &&
    lexer->lookahead != '\\' &&
    lexer->lookahead != '\r' &&
    lexer->lookahead != '\n'
  ) {
    advance(lexer);
    any = true;
  }
  return any && emit(lexer, token);
}

static uint32_t
take_long_bracket(TSLexer *lexer, int32_t bracket, uint32_t expected_width) {
  if (lexer->lookahead != bracket) return 0;
  advance(lexer);
  uint32_t width = 2;
  while (lexer->lookahead == '=') {
    advance(lexer);
    ++width;
  }
  if (
    lexer->lookahead != bracket || (expected_width && width != expected_width)
  )
    return 0;
  advance(lexer);
  return width;
}

static bool take_comment_prefix(TSLexer *lexer) {
  advance(lexer);
  if (lexer->lookahead != '-') return false;
  advance(lexer);
  return true;
}

static void skip_line(TSLexer *lexer) {
  while (
    !lexer->eof(lexer) && lexer->lookahead != '\n' && lexer->lookahead != '\r'
  )
    advance(lexer);
}

static void look_past_token_start(TSLexer *lexer) {
  int32_t c = lexer->lookahead;
  if (letter(c) || c == '_') {
    do {
      advance(lexer);
    } while (
      letter(lexer->lookahead) ||
      decimal(lexer->lookahead) ||
      lexer->lookahead == '_'
    );
  } else if (c == '[') {
    take_long_bracket(lexer, '[', 0);
  } else if (!lexer->eof(lexer)) {
    advance(lexer);
    if (c == '.' && lexer->lookahead == '.') advance(lexer);
  }
}

static void
scan_to_long_close(TSLexer *lexer, uint32_t width, bool mark_content) {
  while (lexer->lookahead != 0 || !lexer->eof(lexer)) {
    if (lexer->lookahead == ']') {
      if (mark_content) lexer->mark_end(lexer);
      if (take_long_bracket(lexer, ']', width)) return;
    } else {
      advance(lexer);
    }
  }
  if (mark_content) lexer->mark_end(lexer);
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
    width = take_long_bracket(lexer, '[', 0);
    if (width) ++remaining;
  }
}

static bool comment(TSLexer *lexer, Scanner *state, const bool *valid) {
  if (!take_comment_prefix(lexer)) return false;
  uint32_t width = take_long_bracket(lexer, '[', 0);
  if (!width) {
    if (!valid[SHORT_COMMENT]) return false;
    skip_line(lexer);
    return emit(lexer, SHORT_COMMENT);
  }
  if (!valid[LONG_COMMENT_OPEN]) return false;
  if (state->remaining_long_comments) {
    --state->remaining_long_comments;
  } else {
    lexer->mark_end(lexer);
    state->remaining_long_comments = look_past_comments(lexer, width);
  }
  state->delimiter_width = width;
  return emit(lexer, LONG_COMMENT_OPEN);
}

static bool long_body(TSLexer *lexer, Scanner *state, const bool *valid) {
  if (lexer->eof(lexer)) return false;
  if (take_long_bracket(lexer, ']', state->delimiter_width)) {
    if (!valid[LONG_BRACKET_CLOSE]) return false;
    state->delimiter_width = 0;
    return emit(lexer, LONG_BRACKET_CLOSE);
  }
  if (!valid[LONG_CONTENT]) return false;
  scan_to_long_close(lexer, state->delimiter_width, true);
  return emit(lexer, LONG_CONTENT);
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
  if (valid[HASH_LINE] && lexer->lookahead == '#') return hash_line(lexer);
  if (valid[FILE_START]) return emit(lexer, FILE_START);
  if (
    state->delimiter_width && (valid[LONG_CONTENT] || valid[LONG_BRACKET_CLOSE])
  )
    return long_body(lexer, state, valid);
  if (valid[SINGLE_TEXT] || valid[DOUBLE_TEXT]) {
    if (lexer->lookahead == '\\') return escape(lexer, valid);
    return short_text(lexer, valid[SINGLE_TEXT] ? SINGLE_TEXT : DOUBLE_TEXT);
  }
  if (valid[CODE_POINT]) return code_point(lexer);

  if (valid[DECIMAL_DIGITS] || valid[HEX_DIGITS] || valid[NUMBER_END])
    return number_part(lexer, valid);

  if (valid[SPACE] && space(lexer->lookahead)) {
    do {
      advance(lexer);
    } while (space(lexer->lookahead));
    return emit(lexer, SPACE);
  }
  if (valid[CONCAT] && lexer->lookahead == '.') {
    advance(lexer);
    if (lexer->lookahead != '.') return false;
    advance(lexer);
    return lexer->lookahead != '.' && emit(lexer, CONCAT);
  }
  if (valid[GREATER] && lexer->lookahead == '>') {
    advance(lexer);
    return lexer->lookahead != '=' &&
      lexer->lookahead != '>' &&
      emit(lexer, GREATER);
  }

  if (
    lexer->lookahead == '-' &&
    (valid[SHORT_COMMENT] || valid[LONG_COMMENT_OPEN])
  )
    return comment(lexer, state, valid);
  if (lexer->lookahead == '[' && valid[LONG_BRACKET_OPEN]) {
    uint32_t width = take_long_bracket(lexer, '[', 0);
    if (!width) return false;
    state->delimiter_width = width;
    return emit(lexer, LONG_BRACKET_OPEN);
  }
  return false;
}
