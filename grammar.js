function keywords($, breakKeyword = $.break_statement) {
  return [
    "and",
    breakKeyword,
    "do",
    "else",
    "elseif",
    "end",
    $.false,
    "for",
    "function",
    "global",
    "goto",
    "if",
    "in",
    "local",
    $.nil,
    "not",
    "or",
    "repeat",
    "return",
    "then",
    $.true,
    "until",
    "while",
  ];
}

function binaryLevels($) {
  return [
    { level: 1, operator: "or" },
    { level: 2, operator: "and" },
    {
      level: 3,
      operator: choice("<", alias($._greater, ">"), "<=", ">=", "~=", "=="),
    },
    { level: 4, operator: "|" },
    { level: 5, operator: "~" },
    { level: 6, operator: "&" },
    { level: 7, operator: choice("<<", ">>") },
    { level: 8, right: true, operator: alias($._concat, "..") },
    { level: 9, operator: choice("+", "-") },
    { level: 10, operator: choice("*", "/", "//", "%") },
    { level: 12, right: true, operator: "^" },
  ];
}
const unaryLevel = 11;
const prefixLevel = 13;

function separated(rule, separator) {
  return seq(rule, repeat(seq(separator, rule)));
}

function mantissa($, integer, digits, point) {
  return choice(
    seq(
      integer,
      optional(seq(alias($._fraction_point, "."), optional(digits))),
    ),
    seq(point, requiredDigits($, digits)),
  );
}

function missingDigits($) {
  return [
    issue($, "missing_digits"),
    issue($, "invalid_missing_digits"),
    issue($, "invalid_digits"),
  ];
}

function requiredDigits($, digits) {
  return choice(digits, ...missingDigits($));
}

function exponent($, marker) {
  return seq(
    marker,
    optional(
      choice(alias($._exponent_plus, "+"), alias($._exponent_minus, "-")),
    ),
    requiredDigits($, $.decimal_digits),
  );
}

function quoted($, quote, text) {
  return seq(
    quote,
    repeat(
      choice(
        alias(text, $.string_content),
        $._escape,
        issue($, "invalid_encoding"),
        issue($, "unescaped_line_break"),
        issue($, "invalid_escape"),
        issue($, "incomplete_escape"),
        issue($, "byte_escape_out_of_range"),
      ),
    ),
    choice(quote, issue($, "missing_string_close")),
  );
}

function namesWithAtMostOneClose(ordinary, closing, following) {
  return seq(
    repeat(seq(ordinary, ",")),
    choice(ordinary, seq(closing, repeat(seq(",", following)))),
  );
}

function longBracketed($, open, content) {
  return seq(
    open,
    repeat(
      choice(alias($._long_content, content), issue($, "invalid_encoding")),
    ),
    choice($.long_bracket_close, issue($, "missing_long_bracket_close")),
  );
}

function attribute($, name) {
  return seq(
    "<",
    optional($._lexical_issues),
    name,
    optional($._lexical_issues),
    choice(
      alias($._greater, ">"),
      absent($, "attribute_close"),
      issue($, "invalid_attribute_close"),
    ),
  );
}

function attributeField($, rule) {
  return field("attribute", alias(rule, $.attribute));
}

function leadingAttribute($, ...rules) {
  return seq(
    optional($._lexical_issues),
    choice(...rules.map((rule) => attributeField($, rule))),
  );
}

function body($) {
  return optional(field("body", $.block));
}

function terminatedBody($, terminator, ...clauses) {
  return seq($._enter_block, body($), ...clauses, terminator, $._leave_block);
}

function lineWithEncodingIssues($, start, text, content) {
  return seq(
    alias(start, content),
    issue($, "invalid_encoding"),
    repeat(choice(alias(text, content), issue($, "invalid_encoding"))),
    $._line_end,
  );
}

const diagnosticRules = {};

function defineIssue(id, outcome, reason, source) {
  // Prefer fewer issues, with one precedence point left for a real clause boundary.
  diagnosticRules[`_${id}_source`] = source;
  diagnosticRules[`_${id}_outcome`] = ($) =>
    alias($[`_${id}_source`], $[reason]);
  diagnosticRules[`_${id}_issue`] = ($) =>
    prec.dynamic(-2, alias($[`_${id}_outcome`], $[outcome]));
}

function issue($, id) {
  return field("issue", alias($[`_${id}_issue`], $.syntax_issue));
}

for (const reason of [
  "missing_arguments",
  "missing_parameters",
  "missing_assignment",
  "missing_separator",
  "missing_in",
  "missing_parenthesis",
  "missing_bracket",
  "missing_attribute_close",
  "missing_label_close",
  "missing_then",
  "missing_do",
  "missing_until",
  "missing_expression",
  "missing_end",
  "missing_string_close",
  "missing_long_bracket_close",
  "missing_digits",
  "missing_brace",
  "missing_name",
  "missing_for_clause",
])
  defineIssue(reason, "incomplete_syntax", reason, ($) => $._issue_eof);
for (const reason of [
  "invalid_encoding",
  "invalid_character",
  "unescaped_line_break",
  "invalid_escape",
  "invalid_number_suffix",
  "invalid_digits",
  "invalid_code_point_character",
])
  defineIssue(reason, "invalid_syntax", reason, ($) => $[`_${reason}`]);
defineIssue(
  "incomplete_escape",
  "incomplete_syntax",
  "invalid_escape",
  ($) => $._incomplete_escape,
);
defineIssue(
  "byte_escape_out_of_range",
  "invalid_syntax",
  "escape_out_of_range",
  ($) => $._excessive_byte_escape,
);
defineIssue(
  "code_point_out_of_range",
  "invalid_syntax",
  "escape_out_of_range",
  ($) => $._excessive_code_point,
);
defineIssue(
  "invalid_missing_digits",
  "invalid_syntax",
  "missing_digits",
  ($) => $._missing_digit_boundary,
);

defineIssue(
  "invalid_missing_brace",
  "invalid_syntax",
  "missing_brace",
  ($) => $._unicode_boundary,
);
defineIssue(
  "invalid_missing_code_point",
  "invalid_syntax",
  "missing_digits",
  ($) => $._unicode_value_boundary,
);

const boundaryParts = [
  "parenthesis",
  "bracket",
  "brace",
  "attribute_close",
  "label_close",
  "then",
  "do",
  "until",
  "in",
  "arguments",
  "parameters",
  "assignment",
  "separator",
  "name",
  "end",
  "for_clause",
  "if_end",
];
for (const part of boundaryParts) {
  const reason = part === "if_end" ? "missing_end" : `missing_${part}`;
  defineIssue(`boundary_${part}`, "invalid_syntax", reason, ($) =>
    part === "name"
      ? choice($._name_boundary, $._name_clause_boundary)
      : $[`_${part}_boundary`],
  );
  diagnosticRules[`_absent_${part}`] = ($) =>
    choice(issue($, reason), issue($, `boundary_${part}`));
}
defineIssue(
  "invalid_missing_expression",
  "invalid_syntax",
  "missing_expression",
  ($) => $._expression_boundary,
);

function absent($, part) {
  return $[`_absent_${part}`];
}

const terminators = [
  ["end", "end"],
  ["if_end", "end"],
  ["until", "until"],
  ["then", "then"],
  ["do", "do"],
  ["parenthesis", ")"],
  ["bracket", "]"],
  ["brace", "}"],
  ["label_close", "::"],
];
for (const [part, literal] of terminators) {
  diagnosticRules[`_expect_${part}`] = ($) => choice(literal, absent($, part));
}
diagnosticRules._expect_do_or_comma = ($) =>
  choice($._expect_do, issue($, "do_before_comma"));

diagnosticRules._reserved_operator_value = ($) =>
  withTrailingIssues($, seq($._reserved_operator_start, reservedName($)));
diagnosticRules._reserved_value = ($) =>
  withTrailingIssues($, seq($._reserved_value_start, reservedName($)));
diagnosticRules._absent_expression = ($) =>
  choice(
    issue($, "missing_expression"),
    issue($, "invalid_missing_expression"),
    $._reserved_value,
  );

function required($, content, missing) {
  return seq(optional($._lexical_issues), choice(content, missing));
}
function operand($, name) {
  return required(
    $,
    field(name, $._expression),
    choice($._absent_expression, issue($, "operand_at_operator")),
  );
}
for (const name of [
  "condition",
  "start",
  "limit",
  "step",
  "index",
  "key",
  "value",
]) {
  diagnosticRules[`_required_${name}`] = ($) =>
    required($, field(name, $._expression), $._absent_expression);
}
diagnosticRules._required_values = ($) =>
  required(
    $,
    field(
      "values",
      choice(
        $.expression_list,
        alias($._reserved_value_list, $.expression_list),
      ),
    ),
    $._absent_expression,
  );
diagnosticRules._reserved_value_list = ($) =>
  seq($._reserved_value, repeat1(nextExpression($, ",")));

defineIssue("reserved_name", "invalid_syntax", "reserved_name", ($) =>
  seq(
    choice($._name_keyword, alias($._reserved_function, "function")),
    $._reserved_end,
  ),
);
defineIssue("unfinished_name", "incomplete_syntax", "reserved_name", ($) =>
  seq($._name_keyword, $._reserved_eof),
);
function reservedName($) {
  return choice(issue($, "reserved_name"), issue($, "unfinished_name"));
}
defineIssue(
  "unknown_attribute",
  "invalid_syntax",
  "unknown_attribute",
  ($) => $.identifier,
);
for (const name of ["const", "close"]) {
  defineIssue(
    `partial_${name}`,
    "incomplete_syntax",
    "incomplete_attribute_name",
    ($) => alias($[`_partial_${name}`], $.identifier),
  );
}
defineIssue(
  "disallowed_attribute",
  "invalid_syntax",
  "disallowed_attribute",
  ($) => alias("close", $.identifier),
);
defineIssue(
  "duplicate_close_attribute",
  "invalid_syntax",
  "duplicate_close_attribute",
  ($) => alias("close", $.identifier),
);
defineIssue(
  "duplicate_implicit_close",
  "invalid_syntax",
  "duplicate_close_attribute",
  ($) => alias($._plain_name, $.attributed_name),
);
defineIssue(
  "invalid_attribute_close",
  "invalid_syntax",
  "invalid_attribute_close",
  () => choice(">=", ">>"),
);
defineIssue(
  "invalid_function_name",
  "invalid_syntax",
  "invalid_function_name",
  ($) =>
    seq(
      choice(alias($._field_dot, "."), ":"),
      nextName($, choice($.identifier, $._reserved_in_name)),
    ),
);
defineIssue(
  "parameter_after_vararg",
  "invalid_syntax",
  "parameter_after_vararg",
  ($) => choice($.identifier, $._reserved_in_name, $.vararg_parameter),
);
defineIssue(
  "name_before_selector",
  "invalid_syntax",
  "missing_name",
  ($) => $._before_selector,
);
defineIssue(
  "do_before_comma",
  "invalid_syntax",
  "missing_do",
  ($) => $._before_comma,
);
defineIssue("clause_after_else", "invalid_syntax", "clause_after_else", ($) =>
  choice($.elseif_clause, $.else_clause),
);
defineIssue(
  "statement_after_return",
  "invalid_syntax",
  "statement_after_return",
  ($) => choice($._statement, $.return_statement),
);
defineIssue(
  "invalid_assignment_target",
  "invalid_syntax",
  "invalid_assignment_target",
  ($) =>
    choice(
      $.function_call,
      $.parenthesized_expression,
      $.unary_expression,
      $.binary_expression,
      $._value_atom,
    ),
);
defineIssue(
  "leading_expression",
  "invalid_syntax",
  "missing_expression",
  ($) => $._before_comma,
);
defineIssue(
  "operand_at_operator",
  "invalid_syntax",
  "missing_expression",
  ($) => $._operand_boundary,
);
for (const reason of ["invalid_character", "invalid_encoding"])
  defineIssue(
    `target_${reason}`,
    "invalid_syntax",
    reason,
    ($) => $[`_target_${reason}`],
  );
defineIssue(
  "target_before_comma",
  "invalid_syntax",
  "missing_assignment_target",
  ($) => $._before_comma,
);
defineIssue(
  "assignment_before_field_separator",
  "invalid_syntax",
  "missing_assignment",
  ($) => $._before_field_separator,
);
defineIssue(
  "group_close",
  "invalid_syntax",
  "missing_parenthesis",
  ($) => $._group_close_boundary,
);
defineIssue(
  "partial_label_close",
  "incomplete_syntax",
  "missing_label_close",
  ($) => $._partial_label_close,
);
defineIssue(
  "invalid_label_close",
  "invalid_syntax",
  "missing_label_close",
  ($) => $._invalid_label_close,
);
defineIssue(
  "leading_name",
  "invalid_syntax",
  "missing_name",
  ($) => $._before_comma,
);
defineIssue("expression_keyword_key", "invalid_syntax", "reserved_name", ($) =>
  seq(choice($.true, $.false, $.nil), $._literal_end),
);
defineIssue(
  "parameters_before_clause",
  "invalid_syntax",
  "missing_parenthesis",
  ($) => $._name_clause_boundary,
);
defineIssue(
  "missing_table_field",
  "invalid_syntax",
  "missing_table_field",
  ($) => $._before_field_separator,
);
defineIssue(
  "parameter_separator",
  "invalid_syntax",
  "missing_separator",
  ($) => $._parameter_separator,
);
defineIssue(
  "missing_target",
  "incomplete_syntax",
  "missing_assignment_target",
  ($) => $._issue_eof,
);
defineIssue(
  "target_boundary",
  "invalid_syntax",
  "missing_assignment_target",
  ($) => $._target_boundary,
);
defineIssue(
  "target_before_equal",
  "invalid_syntax",
  "missing_assignment_target",
  ($) => $._before_assignment,
);
defineIssue("step_separator", "invalid_syntax", "missing_separator", ($) =>
  seq($._do_boundary, $._recovery_branch),
);
defineIssue(
  "numeric_separator",
  "invalid_syntax",
  "missing_separator",
  ($) => $._numeric_separator_boundary,
);
defineIssue(
  "partial_long_open",
  "incomplete_syntax",
  "invalid_long_bracket_open",
  ($) => $._partial_long_open,
);
defineIssue(
  "invalid_long_open",
  "invalid_syntax",
  "invalid_long_bracket_open",
  ($) => $._invalid_long_open,
);
defineIssue(
  "unexpected_delimiter",
  "invalid_syntax",
  "unexpected_delimiter",
  () => choice(")", "]", "}"),
);
defineIssue("unexpected_token", "invalid_syntax", "unexpected_token", () =>
  token(
    choice(
      ",",
      "=",
      "+",
      "*",
      "/",
      "//",
      "%",
      "^",
      "&",
      "|",
      "<<",
      ">>",
      "<",
      ">",
      "<=",
      ">=",
      "~=",
      "==",
      ":",
      "..",
    ),
  ),
);
defineIssue("unexpected_keyword", "invalid_syntax", "unexpected_keyword", () =>
  choice("else", "elseif", "end", "until"),
);
defineIssue("stray_block_keyword", "invalid_syntax", "unexpected_keyword", () =>
  prec(-2, choice("then", "in", "and", "or")),
);
defineIssue(
  "expression_statement",
  "invalid_syntax",
  "expression_statement",
  ($) =>
    choice(
      prec(-2, choice($.unary_expression, $.binary_expression)),
      $._value_atom,
    ),
);
defineIssue(
  "unfinished_statement",
  "incomplete_syntax",
  "missing_statement_continuation",
  ($) => $._issue_eof,
);
defineIssue(
  "broken_statement",
  "invalid_syntax",
  "missing_statement_continuation",
  ($) => $._statement_boundary,
);

function namedIdentifier($, name) {
  return choice(field(name, $.identifier), $._reserved_in_name);
}

function nameField($, name) {
  return seq(optional($._lexical_issues), namedIdentifier($, name));
}

function attributedName($, attribute) {
  return withTrailingIssues(
    $,
    seq(
      nameField($, "name"),
      optional($._lexical_issues),
      attributeField($, attribute),
    ),
  );
}

function absentName($) {
  return seq(optional($._lexical_issues), absent($, "name"));
}

function nextName($, name) {
  return required($, name, absent($, "name"));
}

function listedName($) {
  return withTrailingIssues($, choice($.identifier, $._reserved_in_name));
}

function requiredName($, name) {
  return choice(nameField($, name), absentName($));
}

for (const name of ["name", "field", "method"]) {
  diagnosticRules[`_required_${name}`] = ($) => requiredName($, name);
}

function functionNameTable($) {
  return required(
    $,
    namedIdentifier($, "table"),
    issue($, "name_before_selector"),
  );
}

function functionNamePrefix($) {
  return seq(
    functionNameTable($),
    optional($._lexical_issues),
    alias($._field_dot, "."),
  );
}

function varargParameters($) {
  const after = withTrailingIssues($, issue($, "parameter_after_vararg"));
  return seq(
    field("vararg", $.vararg_parameter),
    repeat(
      choice(
        seq(",", nextName($, after)),
        seq(issue($, "parameter_separator"), after),
      ),
    ),
  );
}

function withTrailingIssues($, expression) {
  return prec.right(seq(expression, optional($._lexical_issues)));
}

function delimited($, open, content, close) {
  return seq(open, optional($._lexical_issues), optional(content), close);
}

function nextExpression($, separator) {
  return seq(separator, required($, $._expression, $._absent_expression));
}

function expressions($, separator, ...first) {
  return seq(
    choice($._expression, issue($, "leading_expression"), ...first),
    repeat(nextExpression($, separator)),
  );
}

export default grammar({
  name: "lua",
  reserved: {
    global: keywords,
  },
  conflicts: ($) => [
    [$._value_expression, $._invalid_assignment_target_source],
    [$._call_with_issues, $._invalid_assignment_target_source],
    [$._group_with_issues, $._invalid_assignment_target_source],
    [
      $._value_expression,
      $._invalid_assignment_target_source,
      $._expression_statement_source,
    ],
    [$._value_expression, $._expression_statement_source],
    [$._name_clause_boundary, $._reserved_name_start],
    [$._boundary_do_source, $._step_separator_source],
    [$._parameter_names],
    [$.vararg_parameter],
    [$._value_atom, $._expression_keyword_key_source],
  ],
  inline: ($) => [
    $._prefix_expression,
    $._variable,
    $._block_item,
    // Each surviving parse stack reduces the terminator of every open block at EOF.
    $._expect_end,
    $._absent_end,
    $._expect_if_end,
    $._absent_if_end,
    $._expect_until,
    $._absent_until,
    $._assignment_target,
    $._required_values,
  ],
  word: ($) => $.identifier,
  extras: ($) => [$._space, $.short_comment, $.long_comment],
  externals: ($) => [
    $._space,
    $.decimal_digits,
    $.hex_digits,
    $._exponent_lower_e,
    $._exponent_upper_e,
    $._exponent_lower_p,
    $._exponent_upper_p,
    $._exponent_plus,
    $._exponent_minus,
    $._leading_hex_point,
    $._number_end,
    $._short_comment,
    $.long_comment_open,
    $.long_bracket_open,
    $._long_content,
    $.long_bracket_close,
    $._single_text,
    $._double_text,
    $._simple_escape,
    $._unicode_escape_start,
    $.code_point,
    $._concat,
    $._field_dot,
    $._greater,
    $._file_start,
    $.hash_line,
    $._invalid_character,
    $._target_invalid_character,
    $._target_invalid_encoding,
    $._invalid_digits,
    $._invalid_code_point_character,
    $._unicode_close,
    $._unicode_boundary,
    $._unicode_value_boundary,
    $._escape_backslash,
    $._undecodable_escape_start,
    $._broken_short_open,
    $._broken_hash_open,
    $._short_line_text,
    $._hash_line_text,
    $._line_end,
    $._literal_end,
    $._before_comma,
    $._operand_boundary,
    $._group_close_boundary,
    $._partial_label_close,
    $._invalid_label_close,
    $._scoped_function,
    $._reserved_function,
    $._reserved_value_start,
    $._reserved_operator_start,
    $._reserved_target_start,
    $._return_break_start,
    $._reserved_end,
    $._reserved_eof,
    $._clause_before_name,
    $._recovery_branch,
    $._enter_block,
    $._leave_block,
    $._reserved_key_start,
    $._index_open,
    $._partial_long_open,
    $._invalid_long_open,
    $._partial_const,
    $._partial_close,
    $._before_assignment,
    $._assignment_sign,
    $._before_field_separator,
    $._before_global_star,
    $._before_parameter_ellipsis,
    $._vararg_comma,
    $._vararg_name_start,
    $._before_selector,
    $._target_boundary,
    $._parameter_separator,
    $._numeric_separator_boundary,
    ...boundaryParts.map((part) => $[`_${part}_boundary`]),
    $._statement_boundary,
    $._expression_boundary,
    $._fraction_point,
    $._missing_digit_boundary,
    $._invalid_number_suffix,
    $._invalid_encoding,
    $._unescaped_line_break,
    $._invalid_escape,
    $._incomplete_escape,
    $._excessive_byte_escape,
    $._excessive_code_point,
    $._issue_eof,
    $._error_sentinel,
  ],
  rules: {
    chunk: ($) =>
      seq(
        choice(
          $._file_start,
          $.hash_line,
          alias($._broken_hash_line, $.hash_line),
        ),
        repeat(
          choice(
            $._block_item,
            seq(optional($._return_tail), issue($, "unexpected_keyword")),
          ),
        ),
        optional($._return_tail),
      ),
    _return_tail: ($) =>
      seq(
        $.return_statement,
        repeat(choice(issue($, "statement_after_return"), $._code_issue)),
      ),
    _block: ($) =>
      choice(
        repeat1($._block_item),
        seq(repeat($._block_item), $._return_tail),
      ),
    block: ($) => $._block,
    _block_item: ($) => choice($._statement, $._code_issue),
    _lexical_issue: ($) =>
      choice(issue($, "invalid_encoding"), issue($, "invalid_character")),
    _name_keyword: ($) =>
      prec(-1, choice(...keywords($, alias($.break_statement, "break")))),
    // Split the parse stacks before a zero-width missing token can hide the keyword.
    _reserved_name_start: ($) => $._clause_before_name,
    _name_clause_boundary: ($) =>
      seq($._clause_before_name, $._recovery_branch),
    _reserved_in_name: ($) =>
      choice(
        reservedName($),
        prec.dynamic(
          -1,
          seq($._reserved_name_start, $._recovery_branch, reservedName($)),
        ),
      ),
    _lexical_issues: ($) => repeat1($._lexical_issue),
    _code_issue: ($) =>
      choice(
        $._lexical_issue,
        issue($, "unexpected_delimiter"),
        issue($, "unexpected_token"),
        issue($, "stray_block_keyword"),
        withTrailingIssues($, issue($, "expression_statement")),
        prec(
          -2,
          seq(
            choice($._variable, $._group_with_issues),
            choice(
              issue($, "unfinished_statement"),
              issue($, "broken_statement"),
            ),
          ),
        ),
      ),
    _statement: ($) =>
      choice(
        $.empty_statement,
        $.assignment_statement,
        $._call_with_issues,
        $.label_statement,
        $.break_statement,
        $.goto_statement,
        $.do_statement,
        $.while_statement,
        $.repeat_statement,
        $.if_statement,
        $.for_statement,
        $.numeric_for_statement,
        $.generic_for_statement,
        $.function_declaration,
        $.local_declaration,
        $.global_declaration,
      ),
    empty_statement: () => ";",
    assignment_statement: ($) =>
      seq(
        choice(
          seq(
            choice(
              field("variables", $.variable_list),
              issue($, "target_before_equal"),
            ),
            alias($._assignment_sign, "="),
          ),
          seq(
            field("variables", alias($._multiple_variables, $.variable_list)),
            absent($, "assignment"),
          ),
        ),
        $._required_values,
      ),
    variable_list: ($) => choice($._assignment_target, $._multiple_variables),
    _assignment_target: ($) =>
      choice(
        $._variable,
        withTrailingIssues(
          $,
          seq($._reserved_target_start, issue($, "reserved_name")),
        ),
        withTrailingIssues(
          $,
          seq(
            issue($, "invalid_assignment_target"),
            optional(
              choice(
                issue($, "target_invalid_character"),
                issue($, "target_invalid_encoding"),
              ),
            ),
          ),
        ),
      ),
    _multiple_variables: ($) =>
      seq(
        $._assignment_target,
        repeat1(
          seq(
            ",",
            required(
              $,
              $._assignment_target,
              choice(
                issue($, "missing_target"),
                issue($, "target_before_equal"),
                issue($, "target_before_comma"),
                issue($, "target_boundary"),
              ),
            ),
          ),
        ),
      ),
    label_statement: ($) =>
      seq(
        "::",
        $._name_with_issues,
        choice(
          $._expect_label_close,
          issue($, "partial_label_close"),
          issue($, "invalid_label_close"),
        ),
      ),
    break_statement: () => "break",
    goto_statement: ($) => seq("goto", $._required_name),
    _end_body: ($) => terminatedBody($, $._expect_end),
    do_statement: ($) => seq("do", $._end_body),
    while_statement: ($) =>
      seq("while", $._required_condition, $._expect_do_or_comma, $._end_body),
    repeat_statement: ($) =>
      seq("repeat", terminatedBody($, $._expect_until), $._required_condition),
    if_statement: ($) =>
      seq(
        "if",
        $._required_condition,
        $._expect_then,
        terminatedBody(
          $,
          $._expect_if_end,
          repeat($.elseif_clause),
          optional(seq($.else_clause, repeat(issue($, "clause_after_else")))),
        ),
      ),
    elseif_clause: ($) =>
      seq("elseif", $._required_condition, $._expect_then, body($)),
    else_clause: ($) => seq("else", body($)),
    numeric_for_statement: ($) =>
      seq(
        "for",
        $._name_with_issues,
        alias($._assignment_sign, "="),
        $._required_start,
        choice(",", absent($, "separator"), issue($, "numeric_separator")),
        $._required_limit,
        choice(
          seq(",", $._required_step, $._expect_do_or_comma),
          seq(issue($, "step_separator"), field("step", $._expression), "do"),
          "do",
          issue($, "missing_do"),
          seq(issue($, "boundary_do"), $._recovery_branch),
        ),
        $._end_body,
      ),
    generic_for_statement: ($) =>
      seq(
        "for",
        optional($._lexical_issues),
        choice(
          seq(field("names", $.name_list), "in"),
          seq(
            field("names", alias($._multiple_names, $.name_list)),
            absent($, "in"),
          ),
        ),
        $._required_values,
        $._expect_do,
        $._end_body,
      ),
    for_statement: ($) =>
      seq("for", $._name_with_issues, absent($, "for_clause")),
    _name_with_issues: ($) =>
      choice(withTrailingIssues($, nameField($, "name")), absentName($)),
    name_list: ($) =>
      choice(listedName($), issue($, "boundary_name"), $._multiple_names),
    _multiple_names: ($) =>
      seq(
        choice(listedName($), issue($, "leading_name")),
        repeat1(seq(",", nextName($, listedName($)))),
      ),

    local_declaration: ($) =>
      seq(
        "local",
        field("names", $.attribute_name_list),
        optional($._initializer),
      ),
    global_declaration: ($) =>
      seq(
        "global",
        choice(
          seq(
            field("names", alias($._global_names, $.attribute_name_list)),
            optional($._initializer),
          ),
          seq(
            optional($._global_attribute),
            optional($._lexical_issues),
            $._before_global_star,
            field("all", "*"),
          ),
        ),
      ),
    _initializer: ($) =>
      seq(alias($._assignment_sign, "="), $._required_values),
    attribute_name_list: ($) => {
      const plain = alias($._plain_name, $.attributed_name);
      const constant = alias($._const_name, $.attributed_name);
      const closing = alias($._close_name, $.attributed_name);
      const duplicate = alias($._duplicate_close_name, $.attributed_name);
      const unknown = alias($._unknown_attribute_name, $.attributed_name);
      const ordinary = choice(plain, constant, unknown, absentName($));
      return choice(
        seq(
          optional(
            leadingAttribute($, $._const_attribute, $._unknown_attribute),
          ),
          namesWithAtMostOneClose(
            ordinary,
            closing,
            choice(ordinary, duplicate),
          ),
        ),
        seq(
          leadingAttribute($, $._close_attribute),
          namesWithAtMostOneClose(
            choice(constant, unknown, absentName($)),
            choice(plain, closing),
            choice(
              constant,
              unknown,
              duplicate,
              absentName($),
              issue($, "duplicate_implicit_close"),
            ),
          ),
        ),
      );
    },
    _global_attribute: ($) =>
      leadingAttribute(
        $,
        $._const_attribute,
        $._disallowed_attribute,
        $._unknown_attribute,
      ),
    _global_names: ($) =>
      seq(
        optional($._global_attribute),
        separated(
          choice(
            absentName($),
            alias($._plain_name, $.attributed_name),
            alias($._const_name, $.attributed_name),
            alias($._disallowed_close_name, $.attributed_name),
            alias($._unknown_attribute_name, $.attributed_name),
          ),
          ",",
        ),
      ),
    _plain_name: ($) => withTrailingIssues($, nameField($, "name")),
    _const_name: ($) => attributedName($, $._const_attribute),
    _close_name: ($) => attributedName($, $._close_attribute),
    _duplicate_close_name: ($) => attributedName($, $._duplicate_attribute),
    _disallowed_close_name: ($) => attributedName($, $._disallowed_attribute),
    _unknown_attribute_name: ($) => attributedName($, $._unknown_attribute),
    _const_attribute: ($) =>
      attribute(
        $,
        choice(
          field("name", alias("const", $.identifier)),
          issue($, "partial_const"),
        ),
      ),
    _close_attribute: ($) =>
      attribute(
        $,
        choice(
          field("name", alias("close", $.identifier)),
          issue($, "partial_close"),
        ),
      ),
    _duplicate_attribute: ($) =>
      attribute($, issue($, "duplicate_close_attribute")),
    _disallowed_attribute: ($) =>
      attribute($, issue($, "disallowed_attribute")),
    _unknown_attribute: ($) =>
      attribute($, choice(issue($, "unknown_attribute"), absent($, "name"))),
    function_declaration: ($) =>
      prec.dynamic(
        1,
        seq(
          choice(
            seq(
              "function",
              choice(
                field("name", $.function_name),
                seq(
                  field("name", alias($._method_name, $.function_name)),
                  repeat1(issue($, "invalid_function_name")),
                ),
                absentName($),
              ),
            ),
            seq(
              field("scope", choice("local", "global")),
              optional($._lexical_issues),
              alias($._scoped_function, "function"),
              withTrailingIssues($, $._required_name),
              repeat(issue($, "invalid_function_name")),
            ),
          ),
          field("body", $.function_body),
        ),
      ),
    function_name: ($) =>
      withTrailingIssues(
        $,
        choice(
          nameField($, "name"),
          seq(repeat1(functionNamePrefix($)), requiredName($, "name")),
          $._method_name,
        ),
      ),
    _method_name: ($) =>
      seq(
        repeat(functionNamePrefix($)),
        functionNameTable($),
        optional($._lexical_issues),
        ":",
        $._required_method,
      ),
    function_expression: ($) =>
      seq(
        "function",
        optional($._lexical_issues),
        field("body", $.function_body),
      ),
    function_body: ($) =>
      seq(
        choice(field("parameters", $.parameters), absent($, "parameters")),
        $._end_body,
      ),
    parameters: ($) =>
      delimited(
        $,
        "(",
        choice(
          seq(
            field("names", alias($._parameter_names, $.name_list)),
            optional(
              seq(
                choice(
                  alias($._vararg_comma, ","),
                  issue($, "parameter_separator"),
                ),
                optional($._lexical_issues),
                varargParameters($),
              ),
            ),
          ),
          varargParameters($),
        ),
        choice($._expect_parenthesis, issue($, "parameters_before_clause")),
      ),
    _parameter_names: ($) =>
      seq(
        choice(listedName($), issue($, "leading_name")),
        repeat(
          choice(
            seq(",", nextName($, listedName($))),
            seq(
              issue($, "parameter_separator"),
              withTrailingIssues($, $.identifier),
            ),
          ),
        ),
      ),
    vararg_parameter: ($) =>
      seq(
        $._before_parameter_ellipsis,
        "...",
        optional($._lexical_issues),
        optional(
          withTrailingIssues(
            $,
            choice(
              seq($._vararg_name_start, field("name", $.identifier)),
              $._reserved_in_name,
            ),
          ),
        ),
      ),
    return_statement: ($) =>
      prec.right(
        seq(
          "return",
          optional($._lexical_issues),
          optional(field("values", alias($._return_values, $.expression_list))),
          optional(";"),
        ),
      ),
    _return_values: ($) =>
      choice(
        expressions($, ",", $._reserved_operator_value),
        seq(
          $._return_break_start,
          issue($, "reserved_name"),
          optional($._lexical_issues),
          repeat1(nextExpression($, ",")),
        ),
      ),
    expression_list: ($) => expressions($, ","),
    _expression: ($) =>
      choice(prec(1, $._prefix_expression), $._value_expression),
    _value_expression: ($) =>
      choice(
        $.unary_expression,
        $.binary_expression,
        withTrailingIssues($, $._value_atom),
      ),
    _value_atom: ($) =>
      choice(
        seq($.number, $._number_end),
        seq(
          choice(
            $.table_constructor,
            $.vararg_expression,
            $.function_expression,
            $.short_string,
            $.long_string,
            $.nil,
            $.true,
            $.false,
          ),
          $._literal_end,
        ),
      ),
    unary_expression: ($) =>
      prec(
        unaryLevel,
        seq(
          field("operator", choice("-", "not", "#", "~")),
          operand($, "operand"),
        ),
      ),
    binary_expression: ($) =>
      choice(
        ...binaryLevels($).map(({ level, right, operator }) =>
          (right ? prec.right : prec.left)(
            level,
            seq(
              choice(
                field("left", $._expression),
                issue($, "operand_at_operator"),
              ),
              field("operator", operator),
              operand($, "right"),
            ),
          ),
        ),
      ),
    vararg_expression: () => "...",
    _prefix_expression: ($) =>
      choice($._variable, $._group_with_issues, $._call_with_issues),
    _group_with_issues: ($) =>
      withTrailingIssues($, $.parenthesized_expression),
    _call_with_issues: ($) => withTrailingIssues($, $.function_call),
    _variable: ($) =>
      withTrailingIssues(
        $,
        choice($.identifier, $.field_expression, $.index_expression),
      ),
    parenthesized_expression: ($) =>
      seq(
        "(",
        required($, $._expression, $._absent_expression),
        choice($._expect_parenthesis, issue($, "group_close")),
      ),
    field_expression: ($) =>
      prec.left(
        prefixLevel,
        seq(
          field("table", $._prefix_expression),
          alias($._field_dot, "."),
          $._required_field,
        ),
      ),
    index_expression: ($) =>
      prec.left(
        prefixLevel,
        seq(
          field("table", $._prefix_expression),
          alias($._index_open, "["),
          $._required_index,
          $._expect_bracket,
        ),
      ),
    function_call: ($) =>
      prec.left(
        prefixLevel,
        seq(
          field("function", $._prefix_expression),
          choice(
            field("arguments", $.arguments),
            seq(
              ":",
              $._required_method,
              optional($._lexical_issues),
              choice(field("arguments", $.arguments), absent($, "arguments")),
            ),
          ),
        ),
      ),
    _argument_list: ($) =>
      expressions(
        $,
        choice(",", issue($, "boundary_separator")),
        $._reserved_operator_value,
      ),
    arguments: ($) =>
      choice(
        delimited(
          $,
          "(",
          alias($._argument_list, $.expression_list),
          $._expect_parenthesis,
        ),
        $.table_constructor,
        $.short_string,
        $.long_string,
      ),
    table_constructor: ($) => delimited($, "{", $.field_list, $._expect_brace),
    field_list: ($) =>
      seq(
        separated(
          choice($.table_field, issue($, "missing_table_field")),
          seq(
            choice(",", ";", issue($, "boundary_separator")),
            optional($._lexical_issues),
          ),
        ),
        optional(seq(choice(",", ";"), optional($._lexical_issues))),
      ),
    table_field: ($) =>
      choice(
        $._reserved_operator_value,
        field("value", $._expression),
        seq(
          withTrailingIssues(
            $,
            choice(
              field("key", $.identifier),
              issue($, "expression_keyword_key"),
              seq($._reserved_key_start, reservedName($)),
            ),
          ),
          alias($._assignment_sign, "="),
          $._required_value,
        ),
        seq(
          alias($._index_open, "["),
          $._required_key,
          $._expect_bracket,
          optional($._lexical_issues),
          choice(
            alias($._assignment_sign, "="),
            absent($, "assignment"),
            issue($, "assignment_before_field_separator"),
          ),
          $._required_value,
        ),
      ),
    identifier: () => /[a-zA-Z_][a-zA-Z0-9_]*/,
    nil: () => "nil",
    true: () => "true",
    false: () => "false",
    number: ($) =>
      seq(
        choice(
          seq(
            mantissa(
              $,
              alias(/[0-9]+/, $.decimal_digits),
              $.decimal_digits,
              ".",
            ),
            optional($.exponent_part),
          ),
          seq(
            choice("0x", "0X"),
            choice(
              mantissa(
                $,
                $.hex_digits,
                $.hex_digits,
                alias($._leading_hex_point, "."),
              ),
              ...missingDigits($),
            ),
            optional(alias($._hex_exponent_part, $.exponent_part)),
          ),
        ),
        optional(issue($, "invalid_number_suffix")),
      ),
    exponent_part: ($) =>
      exponent(
        $,
        choice(
          alias($._exponent_lower_e, "e"),
          alias($._exponent_upper_e, "E"),
        ),
      ),
    _hex_exponent_part: ($) =>
      exponent(
        $,
        choice(
          alias($._exponent_lower_p, "p"),
          alias($._exponent_upper_p, "P"),
        ),
      ),
    short_string: ($) =>
      choice(quoted($, "'", $._single_text), quoted($, '"', $._double_text)),
    _escape: ($) =>
      choice(alias($._simple_escape, $.escape_sequence), $.escape_sequence),
    escape_sequence: ($) =>
      choice(
        seq(
          alias($._unicode_escape_start, "\\u"),
          token.immediate("{"),
          choice(
            repeat1(
              choice(
                field("value", $.code_point),
                issue($, "code_point_out_of_range"),
                issue($, "invalid_code_point_character"),
                issue($, "invalid_encoding"),
              ),
            ),
            issue($, "missing_digits"),
            issue($, "invalid_missing_code_point"),
          ),
          choice(
            alias($._unicode_close, "}"),
            issue($, "missing_brace"),
            issue($, "invalid_missing_brace"),
          ),
        ),
        seq(
          choice(
            alias($._escape_backslash, "\\"),
            alias($._undecodable_escape_start, $.escape_prefix),
          ),
          issue($, "invalid_encoding"),
        ),
      ),
    long_string: ($) =>
      choice(
        issue($, "partial_long_open"),
        issue($, "invalid_long_open"),
        longBracketed($, $.long_bracket_open, $.string_content),
      ),
    long_comment: ($) =>
      longBracketed($, $.long_comment_open, $.comment_content),
    _broken_hash_line: ($) =>
      lineWithEncodingIssues(
        $,
        $._broken_hash_open,
        $._hash_line_text,
        $.hash_line_content,
      ),
    short_comment: ($) =>
      choice(
        $._short_comment,
        lineWithEncodingIssues(
          $,
          $._broken_short_open,
          $._short_line_text,
          $.comment_content,
        ),
      ),
    ...diagnosticRules,
  },
});
