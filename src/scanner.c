#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <stdint.h>
#include <string.h>

typedef struct {
  uint32_t delimiter_width;
  uint32_t remaining_comments;
  // Stacks that assigned a keyword to different open blocks must stay distinct.
  uint32_t block_depth;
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

static bool emit_valid(TSLexer *lexer, const bool *valid, enum Token token) {
  return valid[token] && emit(lexer, token);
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

static bool whitespace(TSLexer *lexer, enum Token token) {
  do {
    advance(lexer);
  } while (space(lexer->lookahead));
  return emit(lexer, token);
}

static bool hash_line(TSLexer *lexer, bool continuation) {
  bool any = false;
  while (lexer->lookahead != '\n' && lexer->lookahead != -1 && !at_eof(lexer)) {
    if (lexer->lookahead == '\r') {
      lexer->mark_end(lexer);
      advance(lexer);
      if (lexer->lookahead == '\n') {
        if (!continuation) return emit(lexer, HASH_LINE);
        return emit(lexer, any ? HASH_LINE_TEXT : LINE_END);
      }
    } else {
      advance(lexer);
    }
    any = true;
  }
  lexer->mark_end(lexer);
  if (continuation) return emit(lexer, any ? HASH_LINE_TEXT : LINE_END);
  return emit(lexer, lexer->lookahead == -1 ? BROKEN_HASH_OPEN : HASH_LINE);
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

static bool invalid_character(const TSLexer *lexer) {
  int32_t c = lexer->lookahead;
  return !at_eof(lexer) &&
    c != -1 &&
    !space(c) &&
    !identifier_start(c) &&
    !decimal(c) &&
    !ascii_in(c, "+-*/%^#&~|<>=(){}[];:,.\"'");
}

static bool number_part(TSLexer *lexer, const bool *valid) {
  int32_t c = lexer->lookahead;
  if (valid[EXPONENT_PLUS] && take_char(lexer, '+'))
    return emit(lexer, EXPONENT_PLUS);
  if (valid[EXPONENT_MINUS] && take_char(lexer, '-'))
    return emit(lexer, EXPONENT_MINUS);
  if (valid[LEADING_HEX_POINT] && take_char(lexer, '.'))
    return emit(lexer, LEADING_HEX_POINT);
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
  if (valid[FRACTION_POINT] && c == '.') {
    advance(lexer);
    if (lexer->lookahead != '.') return emit(lexer, FRACTION_POINT);
  }
  enum Token marker = TOKEN_COUNT;
  if (c == 'e' || c == 'E')
    marker = c == 'e' ? EXPONENT_LOWER_E : EXPONENT_UPPER_E;
  else if (c == 'p' || c == 'P')
    marker = c == 'p' ? EXPONENT_LOWER_P : EXPONENT_UPPER_P;
  if (marker != TOKEN_COUNT && valid[marker]) {
    advance(lexer);
    return emit(lexer, marker);
  }
  bool suffix = c == '.' || identifier_start(c) || decimal(c);
  if (valid[NUMBER_END] && !suffix) return emit(lexer, NUMBER_END);
  if (
    (valid[INVALID_NUMBER_SUFFIX] && suffix) ||
    (valid[INVALID_DIGITS] && identifier_start(c))
  ) {
    while (
      lexer->lookahead == '.' ||
      identifier_start(lexer->lookahead) ||
      decimal(lexer->lookahead)
    )
      advance(lexer);
    return emit(
      lexer,
      valid[INVALID_NUMBER_SUFFIX] ? INVALID_NUMBER_SUFFIX : INVALID_DIGITS
    );
  }
  if (valid[ISSUE_EOF] && at_eof(lexer)) return emit(lexer, ISSUE_EOF);
  return !at_eof(lexer) && emit_valid(lexer, valid, MISSING_DIGIT_BOUNDARY);
}

static inline bool unicode_boundary(const TSLexer *lexer) {
  return at_line_end(lexer) || ascii_in(lexer->lookahead, "'\"\\");
}

static bool unicode_part(TSLexer *lexer, const bool *valid) {
  if (at_eof(lexer)) return emit_valid(lexer, valid, ISSUE_EOF);
  if (valid[UNICODE_CLOSE] && take_char(lexer, '}'))
    return emit(lexer, UNICODE_CLOSE);
  if (lexer->lookahead == '}' || unicode_boundary(lexer)) {
    enum Token token =
      valid[UNICODE_VALUE_BOUNDARY] ? UNICODE_VALUE_BOUNDARY : UNICODE_BOUNDARY;
    return emit_valid(lexer, valid, token);
  }
  int digit = digit_value(lexer->lookahead);
  if (digit < 0) {
    if (!valid[INVALID_CODE_POINT_CHARACTER] || lexer->lookahead == -1)
      return false;
    do advance(lexer);
    while (
      digit_value(lexer->lookahead) < 0 &&
      lexer->lookahead != -1 &&
      lexer->lookahead != '}' &&
      !unicode_boundary(lexer)
    );
    return emit(lexer, INVALID_CODE_POINT_CHARACTER);
  }
  uint32_t value = 0;
  bool excessive = false;
  do {
    if (value > (uint32_t)INT32_MAX / 16) excessive = true;
    value = value * 16 + (unsigned)digit;
    advance(lexer);
    digit = digit_value(lexer->lookahead);
  } while (digit >= 0);
  return emit_valid(
    lexer,
    valid,
    excessive ? EXCESSIVE_CODE_POINT : CODE_POINT
  );
}

static bool bad_escape(TSLexer *lexer, const bool *valid) {
  if (lexer->lookahead == -1)
    return emit_valid(lexer, valid, UNDECODABLE_ESCAPE_START);
  return emit_valid(
    lexer,
    valid,
    at_eof(lexer) ? INCOMPLETE_ESCAPE : INVALID_ESCAPE
  );
}

static bool escape(TSLexer *lexer, const bool *valid) {
  advance(lexer);
  int32_t c = lexer->lookahead;
  if (c == 'u') {
    advance(lexer);
    if (lexer->lookahead != '{') return bad_escape(lexer, valid);
    return emit_valid(lexer, valid, UNICODE_ESCAPE_START);
  }
  if (c == -1) return emit_valid(lexer, valid, ESCAPE_BACKSLASH);
  if (at_eof(lexer)) return emit_valid(lexer, valid, INCOMPLETE_ESCAPE);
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
    if (value > 255) return emit_valid(lexer, valid, EXCESSIVE_BYTE_ESCAPE);
  } else if (c == 'x') {
    advance(lexer);
    for (unsigned i = 0; i < 2; ++i) {
      if (digit_value(lexer->lookahead) < 0) return bad_escape(lexer, valid);
      advance(lexer);
    }
  } else if (ascii_in(c, "abfnrtv\\'\"")) {
    advance(lexer);
  } else {
    advance(lexer);
    return emit_valid(lexer, valid, INVALID_ESCAPE);
  }
  return emit_valid(lexer, valid, SIMPLE_ESCAPE);
}

static bool short_text(TSLexer *lexer, enum Token token) {
  const int32_t quote = token == SINGLE_TEXT ? '\'' : '"';
  bool any = false;
  while (
    !at_line_end(lexer) &&
    lexer->lookahead != -1 &&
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

static const char *keyword_at(TSLexer *lexer) {
  size_t first = 0;
  size_t last = sizeof(LUA_KEYWORDS) / sizeof(LUA_KEYWORDS[0]) - 1;
  size_t i = 0;
  for (; identifier_start(lexer->lookahead) || decimal(lexer->lookahead); ++i) {
    int32_t c = lexer->lookahead;
    if (c < LUA_KEYWORDS[first][i] || c > LUA_KEYWORDS[last][i]) return "";
    while (LUA_KEYWORDS[first][i] < c) ++first;
    if (LUA_KEYWORDS[first][i] != c) return "";
    while (LUA_KEYWORDS[last][i] > c) --last;
    advance(lexer);
  }
  return LUA_KEYWORDS[first][i] == '\0' ? LUA_KEYWORDS[first] : "";
}

static void look_past_token_start(TSLexer *lexer) {
  int32_t c = lexer->lookahead;
  if (identifier_start(c)) {
    keyword_at(lexer);
  } else if (ascii_in(c, ".[<>=~:/")) {
    advance(lexer);
    if (c == '.') take_char(lexer, '.');
  }
}

static void
scan_to_long_close(TSLexer *lexer, uint32_t width, bool mark_content) {
  for (;;) {
    while (
      lexer->lookahead != ']' &&
      !at_eof(lexer) &&
      (!mark_content || lexer->lookahead != -1)
    )
      advance(lexer);
    if (mark_content) lexer->mark_end(lexer);
    if (lexer->lookahead != ']' || take_long_close(lexer, width)) return;
  }
}

static void skip_comment_body_and_space(TSLexer *lexer, uint32_t width) {
  if (width) scan_to_long_close(lexer, width, false);
  else skip_line(lexer);
  while (space(lexer->lookahead)) advance(lexer);
}

// A lone minus stops the scan with the lexer already past it.
static bool skip_comments(TSLexer *lexer, uint32_t *count) {
  while (lexer->lookahead == '-') {
    if (!take_comment_prefix(lexer)) return false;
    skip_comment_body_and_space(lexer, take_long_open(lexer));
    ++*count;
  }
  return true;
}

static bool comment(TSLexer *lexer, Scanner *state, const bool *valid) {
  uint32_t width = take_long_open(lexer);
  enum Token token = LONG_COMMENT_OPEN;
  if (!width) {
    if (!valid[SHORT_COMMENT]) return false;
    while (!at_line_end(lexer) && lexer->lookahead != -1) advance(lexer);
    token = lexer->lookahead == -1 ? BROKEN_SHORT_OPEN : SHORT_COMMENT;
  } else if (!valid[LONG_COMMENT_OPEN]) {
    return false;
  }
  lexer->mark_end(lexer);
  // One token reads across the comment sequence so edits to the following
  // token invalidate the decision that depended on it.
  if (state->remaining_comments) --state->remaining_comments;
  else {
    skip_comment_body_and_space(lexer, width);
    if (skip_comments(lexer, &state->remaining_comments))
      look_past_token_start(lexer);
  }
  state->delimiter_width = width;
  return emit(lexer, token);
}

static bool long_body(TSLexer *lexer, Scanner *state, const bool *valid) {
  if (at_eof(lexer)) {
    if (!valid[ISSUE_EOF]) return false;
    state->delimiter_width = 0;
    return emit(lexer, ISSUE_EOF);
  }
  if (take_long_close(lexer, state->delimiter_width)) {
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
  if (
    !state ||
    (!state->delimiter_width &&
      !state->remaining_comments &&
      !state->block_depth)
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

static const char *const CLAUSE_WORDS[] =
  {"else", "elseif", "end", "until", NULL};

// Keywords that can only begin a statement.
static const char *const STATEMENT_WORDS[] = {
  "break",
  "for",
  "global",
  "goto",
  "if",
  "local",
  "repeat",
  "return",
  "while",
  NULL,
};

static bool word_in(const char *word, const char *const *words) {
  for (; *words; ++words)
    if (!strcmp(word, *words)) return true;
  return false;
}

static bool boundary_expected(const bool *valid) {
  if (
    valid[ASSIGNMENT_SIGN] ||
    valid[BEFORE_ASSIGNMENT] ||
    valid[CONCAT] ||
    valid[BEFORE_GLOBAL_STAR] ||
    valid[BEFORE_PARAMETER_ELLIPSIS] ||
    valid[VARARG_NAME_START] ||
    valid[BEFORE_SELECTOR] ||
    valid[TARGET_BOUNDARY] ||
    valid[FIELD_DOT] ||
    valid[NUMERIC_SEPARATOR_BOUNDARY] ||
    valid[PARAMETER_SEPARATOR] ||
    valid[SCOPED_FUNCTION] ||
    valid[RESERVED_VALUE_START] ||
    valid[RESERVED_OPERATOR_START] ||
    valid[RESERVED_TARGET_START] ||
    valid[RETURN_BREAK_START] ||
    valid[CLAUSE_BEFORE_NAME] ||
    valid[RESERVED_KEY_START] ||
    valid[OPERAND_BOUNDARY] ||
    valid[GROUP_CLOSE_BOUNDARY]
  )
    return true;
  for (
    enum Token token = PARENTHESIS_BOUNDARY; token <= EXPRESSION_BOUNDARY;
    ++token
  )
    if (valid[token]) return true;
  return false;
}

// A reserved word read as a value is followed by EOF, a closer, a separator
// or a clause keyword.
static bool reserved_value_end(TSLexer *lexer, bool logical_operator) {
  if (at_eof(lexer) || ascii_in(lexer->lookahead, ",;)]}")) return true;
  if (!identifier_start(lexer->lookahead)) return false;
  const char *next = keyword_at(lexer);
  return word_in(next, CLAUSE_WORDS) ||
    (logical_operator &&
      (word_in(next, STATEMENT_WORDS) ||
        !strcmp(next, "do") ||
        !strcmp(next, "then") ||
        !strcmp(next, "in")));
}

// Spaces, comments and lexical issues stay outside the decision on the next
// token. A lone minus stops the scan with the lexer already past it.
static bool skip_to_token(TSLexer *lexer, uint32_t *comments) {
  for (;;) {
    while (
      space(lexer->lookahead) ||
      lexer->lookahead == -1 ||
      invalid_character(lexer)
    )
      advance(lexer);
    if (lexer->lookahead != '-') return true;
    if (!skip_comments(lexer, comments)) return false;
  }
}

// A following comma selects the assignment target without extending the issue range.
static bool lexical_issue_token(
  TSLexer *lexer,
  const bool *valid,
  enum Token normal,
  enum Token target
) {
  if (valid[target]) {
    uint32_t comments = 0;
    lexer->mark_end(lexer);
    if (skip_to_token(lexer, &comments) && lexer->lookahead == ',')
      return emit(lexer, target);
  }
  return emit_valid(lexer, valid, normal);
}

// Only these tokens can continue a variable name in a declaration.
static bool declaration_name_continues(TSLexer *lexer, uint32_t *comments) {
  if (!skip_to_token(lexer, comments)) return false;
  if (take_char(lexer, '=')) return lexer->lookahead != '=';
  if (take_char(lexer, '<')) return !ascii_in(lexer->lookahead, "<=");
  if (lexer->lookahead == ',') return true;
  if (*comments) look_past_token_start(lexer);
  return false;
}

// After a lone `-` that is not a comment, the end is already marked before it.
static bool
syntax_boundary(TSLexer *lexer, Scanner *state, const bool *valid, bool minus) {
  int32_t c = minus ? '-' : lexer->lookahead;
  uint32_t comments = 0;
  if (c == ':' && valid[PARTIAL_LABEL_CLOSE]) {
    advance(lexer);
    if (lexer->lookahead == ':') return false;
    return emit(
      lexer,
      at_eof(lexer) ? PARTIAL_LABEL_CLOSE : INVALID_LABEL_CLOSE
    );
  }
  if (valid[BEFORE_FIELD_SEPARATOR] && ascii_in(c, ",;"))
    return emit(lexer, BEFORE_FIELD_SEPARATOR);
  if (valid[BEFORE_COMMA] && c == ',') return emit(lexer, BEFORE_COMMA);
  // The comma decides whether the parameter names end before a vararg.
  if (valid[VARARG_COMMA] && c == ',') {
    advance(lexer);
    lexer->mark_end(lexer);
    if (
      !skip_to_token(lexer, &comments) ||
      !take_char(lexer, '.') ||
      !take_char(lexer, '.') ||
      lexer->lookahead != '.'
    )
      return false;
    state->remaining_comments = comments;
    return emit(lexer, VARARG_COMMA);
  }
  if (!boundary_expected(valid)) return false;

  // Boundary markers end here. Tokens that consume input update the mark below.
  if (!minus) lexer->mark_end(lexer);
  bool present = minus || !at_eof(lexer);
  const char *word = identifier_start(c) ? keyword_at(lexer) : "";
  bool clause = word_in(word, CLAUSE_WORDS);
  bool opening = word_in(word, STATEMENT_WORDS);
  bool then = !strcmp(word, "then"), do_word = !strcmp(word, "do"),
       in = !strcmp(word, "in");
  bool operator = !strcmp(word, "and") || !strcmp(word, "or");
  bool literal =
    !strcmp(word, "true") || !strcmp(word, "false") || !strcmp(word, "nil");
  bool label = false, vararg = false, binary = ascii_in(c, "+*/%^&|<>");
  bool attribute_open = false, fraction = false;
  if (ascii_in(c, ":=~.<")) {
    advance(lexer);
    label = c == ':' && lexer->lookahead == ':';
    if (c == '<') {
      attribute_open = !ascii_in(lexer->lookahead, "<=");
    } else if (c == '.' && take_char(lexer, '.')) {
      vararg = lexer->lookahead == '.';
      binary = !vararg;
    } else {
      fraction = c == '.' && decimal(lexer->lookahead);
      binary = c != ':' && c != '.' && lexer->lookahead == '=';
    }
  }
  bool name = identifier_start(c) && !word[0];
  bool statement = opening || clause || do_word || label;
  bool delimiter = ascii_in(c, ";)]}") || clause || then || do_word || in;
  bool value = decimal(c) ||
    fraction ||
    c == '#' ||
    vararg ||
    (identifier_start(c) && !statement && !operator && !then && !in);
  bool opens = value || ascii_in(c, "({\"'[-~.");
  // An operator, or a call, field or index after a prefix expression,
  // continues the expression before it. Without a preceding operand, where
  // `..` is not valid, `[` opens a table key instead.
  bool suffix = ascii_in(c, "({\"'[") ||
    (ascii_in(c, ".:") && !binary && !vararg && !label && !fraction);
  bool follows = valid[CONCAT] &&
    (binary || operator || ascii_in(c, "-~") || (suffix && valid[INDEX_OPEN]));
  // At the start of a list, the token may begin its first element.
  bool element = (valid[BEFORE_COMMA] || valid[BEFORE_FIELD_SEPARATOR]) &&
    (valid[OPERAND_BOUNDARY] ? opens : identifier_start(c) || vararg);
  bool closes_list =
    delimiter || (present && c != ',' && !follows && !element && !name);

  if (
    (valid[ASSIGNMENT_SIGN] || valid[BEFORE_ASSIGNMENT]) && c == '=' && !binary
  ) {
    if (!valid[ASSIGNMENT_SIGN]) return emit(lexer, BEFORE_ASSIGNMENT);
    lexer->mark_end(lexer);
    return emit(lexer, ASSIGNMENT_SIGN);
  }
  if (valid[SCOPED_FUNCTION] && !strcmp(word, "function")) {
    lexer->mark_end(lexer);
    bool reserved =
      valid[RESERVED_FUNCTION] && declaration_name_continues(lexer, &comments);
    state->remaining_comments = comments;
    return emit(lexer, reserved ? RESERVED_FUNCTION : SCOPED_FUNCTION);
  }
  // The parser splits a literal key from its value at the following `=`.
  bool key = valid[RESERVED_KEY_START] && word[0] && !literal;
  bool reserved_operator = valid[RESERVED_OPERATOR_START] && operator;
  bool reserved_value =
    reserved_operator || (valid[RESERVED_VALUE_START] && (opening || operator));
  bool reserved_target = valid[RESERVED_TARGET_START] && operator;
  bool return_break = valid[RETURN_BREAK_START] && !strcmp(word, "break");
  if (
    (key || reserved_value || return_break || reserved_target) &&
    skip_to_token(lexer, &comments)
  ) {
    if (return_break && lexer->lookahead == ',')
      return emit(lexer, RETURN_BREAK_START);
    if ((key || reserved_target) && take_char(lexer, '=')) {
      if (lexer->lookahead != '=')
        return emit(lexer, key ? RESERVED_KEY_START : RESERVED_TARGET_START);
    } else if (reserved_target && lexer->lookahead == ',' && !reserved_value) {
      return emit(lexer, RESERVED_TARGET_START);
    } else if (reserved_value && reserved_value_end(lexer, operator)) {
      return emit(
        lexer,
        reserved_operator ? RESERVED_OPERATOR_START : RESERVED_VALUE_START
      );
    }
  }
  if (valid[TARGET_BOUNDARY] && present && (binary || !opens))
    return emit(lexer, TARGET_BOUNDARY);
  if (
    valid[CLAUSE_BEFORE_NAME] &&
    (clause ||
      do_word ||
      then ||
      in ||
      (word[0] && valid[PARENTHESIS_BOUNDARY]))
  )
    return emit(lexer, CLAUSE_BEFORE_NAME);
  if (valid[BEFORE_GLOBAL_STAR] && c == '*')
    return emit(lexer, BEFORE_GLOBAL_STAR);
  if (valid[BEFORE_PARAMETER_ELLIPSIS] && vararg)
    return emit(lexer, BEFORE_PARAMETER_ELLIPSIS);
  if (valid[BEFORE_SELECTOR] && ascii_in(c, ".:") && suffix)
    return emit(lexer, BEFORE_SELECTOR);
  if (valid[FIELD_DOT] && c == '.' && suffix) {
    lexer->mark_end(lexer);
    return emit(lexer, FIELD_DOT);
  }
  if (valid[CONCAT] && c == '.' && binary) {
    lexer->mark_end(lexer);
    return emit(lexer, CONCAT);
  }
  if (
    valid[OPERAND_BOUNDARY] &&
    !valid[CONCAT] &&
    (!valid[BEFORE_ASSIGNMENT] || reserved_operator) &&
    (operator || binary)
  )
    return emit(lexer, OPERAND_BOUNDARY);
  if (valid[VARARG_NAME_START] && name) return emit(lexer, VARARG_NAME_START);
  if (valid[PARAMETER_SEPARATOR] && (name || vararg))
    return emit(lexer, PARAMETER_SEPARATOR);
  if (valid[NUMERIC_SEPARATOR_BOUNDARY] && present && c != ',' && !follows)
    return emit(lexer, NUMERIC_SEPARATOR_BOUNDARY);
  if (
    valid[EXPRESSION_BOUNDARY] &&
    (delimiter || ascii_in(c, ",=*/%^&|<>+:") || statement)
  )
    return emit(lexer, EXPRESSION_BOUNDARY);
  // Only a name follows where an attribute name is expected. Elsewhere, a
  // reserved word, `*` of `global *`, a vararg parameter and an attribute
  // after `local` or `global` may follow too.
  if (
    valid[NAME_BOUNDARY] &&
    present &&
    !name &&
    (valid[PARTIAL_CONST] ||
      !(word[0] || (attribute_open && valid[SCOPED_FUNCTION])))
  )
    return emit(lexer, NAME_BOUNDARY);
  if (valid[ATTRIBUTE_CLOSE_BOUNDARY] && present && c != '>')
    return emit(lexer, ATTRIBUTE_CLOSE_BOUNDARY);
  if (valid[LABEL_CLOSE_BOUNDARY] && present)
    return emit(lexer, LABEL_CLOSE_BOUNDARY);
  if (valid[BRACKET_BOUNDARY] && present && c != ']' && !follows)
    return emit(lexer, BRACKET_BOUNDARY);
  if (valid[GROUP_CLOSE_BOUNDARY] && present && c != ')' && !follows)
    return emit(lexer, GROUP_CLOSE_BOUNDARY);
  if (
    valid[SEPARATOR_BOUNDARY] &&
    (value || (!valid[LONG_BRACKET_OPEN] && ascii_in(c, "({'\"[")))
  )
    return emit(lexer, SEPARATOR_BOUNDARY);
  if (valid[PARENTHESIS_BOUNDARY] && c != ')' && closes_list)
    return emit(lexer, PARENTHESIS_BOUNDARY);
  if (valid[BRACE_BOUNDARY] && c != '}' && c != ';' && closes_list)
    return emit(lexer, BRACE_BOUNDARY);
  // A selector continues a function name only where the name can take one.
  if (
    valid[PARAMETERS_BOUNDARY] &&
    !valid[NAME_BOUNDARY] &&
    present &&
    c != '(' &&
    !(suffix && ascii_in(c, ".:") && valid[FIELD_DOT])
  )
    return emit(lexer, PARAMETERS_BOUNDARY);
  if (valid[ARGUMENTS_BOUNDARY] && present && !ascii_in(c, "(\"'{["))
    return emit(lexer, ARGUMENTS_BOUNDARY);
  if (valid[IN_BOUNDARY] && present && !in && c != ',')
    return emit(lexer, IN_BOUNDARY);
  if (valid[THEN_BOUNDARY] && present && !then && !follows)
    return emit(lexer, THEN_BOUNDARY);
  if (valid[DO_BOUNDARY] && present && !do_word && c != ',' && !follows)
    return emit(lexer, DO_BOUNDARY);
  if (valid[UNTIL_BOUNDARY] && clause && strcmp(word, "until"))
    return emit(lexer, UNTIL_BOUNDARY);
  if (valid[END_BOUNDARY] && clause && strcmp(word, "end"))
    return emit(lexer, END_BOUNDARY);
  if (valid[IF_END_BOUNDARY] && !strcmp(word, "until"))
    return emit(lexer, IF_END_BOUNDARY);
  if (valid[FOR_CLAUSE_BOUNDARY] && present && !in && c != ',')
    return emit(lexer, FOR_CLAUSE_BOUNDARY);
  if (valid[ASSIGNMENT_BOUNDARY] && present && c != ',' && !follows)
    return emit(lexer, ASSIGNMENT_BOUNDARY);
  if (valid[STATEMENT_BOUNDARY] && (delimiter || statement || value))
    return emit(lexer, STATEMENT_BOUNDARY);
  return false;
}

static bool partial_attribute(TSLexer *lexer, const bool *valid) {
  bool constant = valid[PARTIAL_CONST], closing = valid[PARTIAL_CLOSE];
  for (size_t i = 0; constant || closing; ++i) {
    if (at_eof(lexer))
      return i > 0 &&
        i < 5 &&
        emit(lexer, constant ? PARTIAL_CONST : PARTIAL_CLOSE);
    if (i == 5) return false;
    constant &= lexer->lookahead == "const"[i];
    closing &= lexer->lookahead == "close"[i];
    if (constant || closing) advance(lexer);
  }
  return false;
}

static bool short_string_part(TSLexer *lexer, const bool *valid) {
  if (valid[ISSUE_EOF] && at_eof(lexer)) return emit(lexer, ISSUE_EOF);
  if (valid[UNESCAPED_LINE_BREAK] && at_line_end(lexer) && !at_eof(lexer)) {
    int32_t first = lexer->lookahead;
    advance(lexer);
    take_char(lexer, first == '\n' ? '\r' : '\n');
    return emit(lexer, UNESCAPED_LINE_BREAK);
  }
  if (lexer->lookahead == '\\') return escape(lexer, valid);
  return short_text(lexer, valid[SINGLE_TEXT] ? SINGLE_TEXT : DOUBLE_TEXT);
}

static bool bracket_open(TSLexer *lexer, Scanner *state, const bool *valid) {
  advance(lexer);
  uint32_t width = long_bracket_width(lexer);
  if (valid[LONG_BRACKET_OPEN] && take_char(lexer, '[')) {
    state->delimiter_width = width;
    return emit(lexer, LONG_BRACKET_OPEN);
  }
  if (valid[INDEX_OPEN] && width == 2) return emit(lexer, INDEX_OPEN);
  return emit_valid(
    lexer,
    valid,
    at_eof(lexer) ? PARTIAL_LONG_OPEN : INVALID_LONG_OPEN
  );
}

bool tree_sitter_lua_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  Scanner *state = payload;
  if (!state) return false;
  if (valid[ERROR_SENTINEL]) {
    if (state->delimiter_width) return false;
    // A failed normal lex can reach this probe before an error is recorded.
    // Returning SPACE here would allow gaps inside numerals and strings.
    if (space(lexer->lookahead)) return whitespace(lexer, ERROR_SENTINEL);
    return take_comment_prefix(lexer) && comment(lexer, state, valid);
  }
  if (valid[HASH_LINE] && lexer->lookahead == '#')
    return hash_line(lexer, false);
  if (valid[ENTER_BLOCK]) {
    ++state->block_depth;
    return emit(lexer, ENTER_BLOCK);
  }
  if (valid[LEAVE_BLOCK]) {
    if (state->block_depth) --state->block_depth;
    return emit(lexer, LEAVE_BLOCK);
  }
  if (valid[RECOVERY_BRANCH]) return emit(lexer, RECOVERY_BRANCH);
  if (valid[LITERAL_END]) return emit(lexer, LITERAL_END);
  if (valid[RESERVED_END] || valid[RESERVED_EOF])
    return emit_valid(
      lexer,
      valid,
      at_eof(lexer) ? RESERVED_EOF : RESERVED_END
    );
  if (valid[FILE_START]) return emit(lexer, FILE_START);
  if (
    (valid[INVALID_ENCODING] || valid[TARGET_INVALID_ENCODING]) &&
    lexer->lookahead == -1
  ) {
    do advance(lexer);
    while (lexer->lookahead == -1);
    return lexical_issue_token(
      lexer,
      valid,
      INVALID_ENCODING,
      TARGET_INVALID_ENCODING
    );
  }
  if (valid[HASH_LINE_TEXT]) return hash_line(lexer, true);
  if (valid[SHORT_LINE_TEXT]) {
    if (at_line_end(lexer)) return emit(lexer, LINE_END);
    while (!at_line_end(lexer) && lexer->lookahead != -1) advance(lexer);
    return emit(lexer, SHORT_LINE_TEXT);
  }
  if (
    state->delimiter_width &&
    (valid[LONG_CONTENT] ||
      valid[LONG_BRACKET_CLOSE] ||
      (valid[ISSUE_EOF] && at_eof(lexer)))
  )
    return long_body(lexer, state, valid);
  if (valid[SINGLE_TEXT] || valid[DOUBLE_TEXT])
    return short_string_part(lexer, valid);
  if (valid[CODE_POINT] || valid[UNICODE_CLOSE])
    return unicode_part(lexer, valid);

  if (valid[DECIMAL_DIGITS] || valid[HEX_DIGITS] || valid[NUMBER_END])
    return number_part(lexer, valid);

  if (valid[SPACE] && space(lexer->lookahead)) return whitespace(lexer, SPACE);
  if (lexer->lookahead == 'c' && (valid[PARTIAL_CONST] || valid[PARTIAL_CLOSE]))
    return partial_attribute(lexer, valid);
  if (valid[ISSUE_EOF] && at_eof(lexer)) return emit(lexer, ISSUE_EOF);
  if (
    (valid[INVALID_CHARACTER] || valid[TARGET_INVALID_CHARACTER]) &&
    invalid_character(lexer)
  ) {
    do advance(lexer);
    while (invalid_character(lexer));
    return lexical_issue_token(
      lexer,
      valid,
      INVALID_CHARACTER,
      TARGET_INVALID_CHARACTER
    );
  }
  if (valid[GREATER] && take_char(lexer, '>'))
    return lexer->lookahead != '=' &&
      lexer->lookahead != '>' &&
      emit(lexer, GREATER);

  if (
    lexer->lookahead == '-' &&
    (valid[SHORT_COMMENT] || valid[LONG_COMMENT_OPEN])
  ) {
    lexer->mark_end(lexer);
    advance(lexer);
    if (take_char(lexer, '-')) return comment(lexer, state, valid);
    return syntax_boundary(lexer, state, valid, true);
  }
  if (
    lexer->lookahead == '[' && (valid[LONG_BRACKET_OPEN] || valid[INDEX_OPEN])
  )
    return bracket_open(lexer, state, valid);
  return syntax_boundary(lexer, state, valid, false);
}
