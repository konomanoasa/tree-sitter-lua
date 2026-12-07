#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stdint.h>
#include <string.h>

typedef struct {
  uint32_t delimiter_width;
  int32_t string_delimiter;
  int32_t balance_open;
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

static bool hash_line(TSLexer *lexer) {
  while (lexer->lookahead != '\n' && !at_eof(lexer)) {
    if (lexer->lookahead < 0) return false;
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

enum PatternCharacter {
  INVALID_CHARACTER = -1,
  STRING_END = -2,
  SKIPPED_SPACE = -3
};

enum Spelling { SOURCE, LUA_ESCAPE, UNICODE_ESCAPE };

static int32_t read_code_point(TSLexer *lexer) {
  int digit = digit_value(lexer->lookahead);
  if (digit < 0) return INVALID_CHARACTER;
  uint32_t value = 0;
  do {
    if (value > (uint32_t)INT32_MAX / 16) return INVALID_CHARACTER;
    value = value * 16 + (unsigned)digit;
    advance(lexer);
    digit = digit_value(lexer->lookahead);
  } while (digit >= 0);
  return lexer->lookahead == '}' ? (int32_t)value : INVALID_CHARACTER;
}

static void take_newline(TSLexer *lexer) {
  int32_t first = lexer->lookahead;
  advance(lexer);
  take_char(lexer, first == '\n' ? '\r' : '\n');
}

static int32_t read_escape(TSLexer *lexer, enum Spelling *spelling, bool mark) {
  advance(lexer);
  int32_t c = lexer->lookahead;
  *spelling = LUA_ESCAPE;
  if (c == 'u') {
    advance(lexer);
    *spelling = UNICODE_ESCAPE;
    if (mark) lexer->mark_end(lexer);
    if (!take_char(lexer, '{')) return INVALID_CHARACTER;
    int32_t value = read_code_point(lexer);
    if (value >= 0) advance(lexer);
    return value;
  }
  if (c == 'z') {
    advance(lexer);
    while (space(lexer->lookahead)) advance(lexer);
    return SKIPPED_SPACE;
  }
  if (c == '\n' || c == '\r') {
    take_newline(lexer);
    return '\n';
  }
  if (decimal(c)) {
    int32_t value = 0;
    for (unsigned i = 0; i < 3 && decimal(lexer->lookahead); ++i) {
      value = 10 * value + lexer->lookahead - '0';
      advance(lexer);
    }
    return value <= 255 ? value : INVALID_CHARACTER;
  }
  if (take_char(lexer, 'x')) {
    int32_t value = 0;
    for (unsigned i = 0; i < 2; ++i) {
      int digit = digit_value(lexer->lookahead);
      if (digit < 0) return INVALID_CHARACTER;
      value = 16 * value + digit;
      advance(lexer);
    }
    return value;
  }
  const char *letters = "abfnrtv\\'\"";
  const char *values = "\a\b\f\n\r\t\v\\'\"";
  if (!ascii_in(c, letters)) return INVALID_CHARACTER;
  advance(lexer);
  return values[strchr(letters, (int)c) - letters];
}

static bool escape(TSLexer *lexer, const bool *valid) {
  enum Spelling spelling;
  if (read_escape(lexer, &spelling, true) == INVALID_CHARACTER) return false;
  enum Token token =
    spelling == UNICODE_ESCAPE ? UNICODE_ESCAPE_START : SIMPLE_ESCAPE;
  return valid[token] && emit(lexer, token);
}

static bool short_text(TSLexer *lexer, enum Token token) {
  const int32_t quote = token == SINGLE_TEXT ? '\'' : '"';
  bool any = false;
  while (
    !at_line_end(lexer) &&
    lexer->lookahead >= 0 &&
    lexer->lookahead != quote &&
    lexer->lookahead != '\\'
  ) {
    advance(lexer);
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

static void skip_line(TSLexer *lexer) {
  while (!at_line_end(lexer)) advance(lexer);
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

static void
scan_to_long_close(TSLexer *lexer, uint32_t width, bool mark_content) {
  for (;;) {
    while (lexer->lookahead != ']' && !at_eof(lexer)) {
      if (mark_content && lexer->lookahead < 0) break;
      advance(lexer);
    }
    if (mark_content) lexer->mark_end(lexer);
    if (lexer->lookahead != ']' || take_long_close(lexer, width)) return;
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
  uint32_t width = take_long_open(lexer);
  if (!width) {
    if (!valid[SHORT_COMMENT]) return false;
    while (!at_line_end(lexer)) {
      if (lexer->lookahead < 0) return false;
      advance(lexer);
    }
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
  if (at_eof(lexer) || lexer->lookahead < 0) return false;
  if (take_long_close(lexer, state->delimiter_width)) {
    if (!valid[LONG_BRACKET_CLOSE]) return false;
    state->delimiter_width = 0;
    state->string_delimiter = 0;
    return emit(lexer, LONG_BRACKET_CLOSE);
  }
  if (!valid[LONG_CONTENT]) return false;
  scan_to_long_close(lexer, state->delimiter_width, true);
  return emit(lexer, LONG_CONTENT);
}

static int32_t pattern_character(
  TSLexer *lexer,
  const Scanner *state,
  enum Spelling *spelling,
  bool mark
) {
  *spelling = SOURCE;
  int32_t c = lexer->lookahead;
  if (c < 0 || at_eof(lexer)) return INVALID_CHARACTER;
  if (state->string_delimiter == '[') {
    if (c == ']') {
      advance(lexer);
      if (mark) lexer->mark_end(lexer);
      if (
        long_bracket_width(lexer) == state->delimiter_width &&
        take_char(lexer, ']')
      ) {
        if (mark) lexer->mark_end(lexer);
        return STRING_END;
      }
      return c;
    }
    if (c == '\n' || c == '\r') {
      take_newline(lexer);
      return '\n';
    }
  } else {
    if (c == state->string_delimiter) {
      advance(lexer);
      return STRING_END;
    }
    if (c == '\\') return read_escape(lexer, spelling, mark);
    if (c == '\r' || c == '\n') return INVALID_CHARACTER;
  }
  advance(lexer);
  return c;
}

static int32_t next_pattern_character(TSLexer *lexer, const Scanner *state) {
  enum Spelling spelling;
  int32_t c;
  do {
    c = pattern_character(lexer, state, &spelling, false);
  } while (c == SKIPPED_SPACE);
  return c;
}

static enum Token pattern_token(
  TSLexer *lexer,
  Scanner *state,
  const bool *valid,
  int32_t c,
  enum Spelling spelling
) {
#define PAT(name) \
  (spelling == SOURCE          ? PAT_##name \
      : spelling == LUA_ESCAPE ? PAT_ESCAPE_##name \
                               : PAT_UNICODE_##name)
  if (valid[PAT_BALANCE_OPEN]) {
    state->balance_open = c;
    return PAT(BALANCE_OPEN);
  }
  if (valid[PAT_BALANCE_CLOSE]) {
    if (c == state->balance_open) return TOKEN_COUNT;
    state->balance_open = 0;
    return PAT(BALANCE_CLOSE);
  }
  if (valid[PAT_CLASS_NAME] || valid[PAT_QUOTED]) {
    if (ascii_in(c, "aAcCdDgGlLpPsSuUwWxX")) return PAT(CLASS_NAME);
    if (c == 'b') return PAT(BALANCE);
    if (c == 'f') return PAT(FRONTIER);
    if (c >= '1' && c <= '9') return PAT(DIGIT);
    if (decimal(c) || (identifier_start(c) && c != '_')) return TOKEN_COUNT;
    return PAT(QUOTED);
  }
  if (valid[PAT_SET_CHARACTER]) {
    if (c == ']' && valid[PAT_SET_CLOSE]) return PAT(SET_CLOSE);
    if (c == '^' && valid[PAT_NEGATE]) return PAT(NEGATE);
    if (c == '%') return PAT(PERCENT);
    if (
      c == '-' &&
      valid[PAT_RANGE] &&
      next_pattern_character(lexer, state) != ']'
    )
      return PAT(RANGE);
    return PAT(SET_CHARACTER);
  }
  switch (c) {
    case '(':
      return PAT(OPEN);
    case ')':
      return PAT(CLOSE);
    case '[':
      return PAT(SET_OPEN);
    case '.':
      return PAT(ANY);
    case '%':
      return PAT(PERCENT);
    case '*':
      return valid[PAT_STAR] ? PAT(STAR) : PAT(CHARACTER);
    case '+':
      return valid[PAT_PLUS] ? PAT(PLUS) : PAT(CHARACTER);
    case '-':
      return valid[PAT_MINUS] ? PAT(MINUS) : PAT(CHARACTER);
    case '?':
      return valid[PAT_QUESTION] ? PAT(QUESTION) : PAT(CHARACTER);
    case '^':
      if (valid[PAT_START]) return PAT(START);
      break;
    case '$':
      if (valid[PAT_END] && next_pattern_character(lexer, state) == STRING_END)
        return PAT(END);
      break;
  }
  return PAT(CHARACTER);
#undef PAT
}

static bool pattern_body(TSLexer *lexer, Scanner *state, const bool *valid) {
  enum Spelling spelling;
  int32_t c = pattern_character(lexer, state, &spelling, true);
  if (c == INVALID_CHARACTER) return false;
  if (c == STRING_END) {
    enum Token close = state->string_delimiter == '[' ? LONG_BRACKET_CLOSE
      : state->string_delimiter == '\''               ? SINGLE_CLOSE
                                                      : DOUBLE_CLOSE;
    if (!valid[close]) return false;
    state->string_delimiter = 0;
    state->delimiter_width = 0;
    return emit(lexer, close);
  }
  if (c == SKIPPED_SPACE)
    return valid[PATTERN_SKIP] && emit(lexer, PATTERN_SKIP);
  if (valid[PATTERN_INITIAL_NEWLINE] && c == '\n')
    return emit(lexer, PATTERN_INITIAL_NEWLINE);
  if (
    spelling != UNICODE_ESCAPE && !(state->string_delimiter == '[' && c == ']')
  )
    lexer->mark_end(lexer);
  enum Token token = pattern_token(lexer, state, valid, c, spelling);
  return token != TOKEN_COUNT && valid[token] && emit(lexer, token);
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
  if (
    !state ||
    (!state->string_delimiter &&
      !state->delimiter_width &&
      !state->remaining_long_comments)
  )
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
  if (valid[CODE_POINT])
    return read_code_point(lexer) >= 0 && emit(lexer, CODE_POINT);
  if (state->string_delimiter) {
    if (valid[LONG_CONTENT]) return long_body(lexer, state, valid);
    if (valid[SINGLE_TEXT] || valid[DOUBLE_TEXT]) {
      if (lexer->lookahead == state->string_delimiter) {
        enum Token close =
          state->string_delimiter == '\'' ? SINGLE_CLOSE : DOUBLE_CLOSE;
        if (!valid[close]) return false;
        advance(lexer);
        state->string_delimiter = 0;
        return emit(lexer, close);
      }
      if (lexer->lookahead == '\\') return escape(lexer, valid);
      return short_text(lexer, valid[SINGLE_TEXT] ? SINGLE_TEXT : DOUBLE_TEXT);
    }
    return pattern_body(lexer, state, valid);
  }
  if (
    (valid[SINGLE_OPEN] && lexer->lookahead == '\'') ||
    (valid[DOUBLE_OPEN] && lexer->lookahead == '"')
  ) {
    state->string_delimiter = lexer->lookahead;
    advance(lexer);
    return emit(
      lexer,
      state->string_delimiter == '\'' ? SINGLE_OPEN : DOUBLE_OPEN
    );
  }
  if (valid[HASH_LINE] && lexer->lookahead == '#') return hash_line(lexer);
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
    (valid[SHORT_COMMENT] || valid[LONG_COMMENT_OPEN])
  )
    return comment(lexer, state, valid);
  if (lexer->lookahead == '[' && valid[LONG_BRACKET_OPEN]) {
    uint32_t width = take_long_open(lexer);
    if (!width) return false;
    state->delimiter_width = width;
    state->string_delimiter = '[';
    return emit(lexer, LONG_BRACKET_OPEN);
  }
  return false;
}
