const binaryLevels = [
  { level: 1, operator: "or" },
  { level: 2, operator: "and" },
  { level: 3, operator: choice("<", ">", "<=", ">=", "~=", "==") },
  { level: 4, operator: "|" },
  { level: 5, operator: "~" },
  { level: 6, operator: "&" },
  { level: 7, operator: choice("<<", ">>") },
  { level: 8, right: true, operator: "..", longer: "..." },
  { level: 9, operator: choice("+", "-") },
  { level: 10, operator: choice("*", "/", "//", "%") },
  { level: 12, right: true, operator: "^" },
];
const unaryLevel = 11;
const prefixLevel = 13;

function separated(rule, separator) {
  return seq(rule, repeat(seq(separator, rule)));
}

function rejected($, spelling) {
  return optional(seq(spelling, $._unmatchable));
}

function valueAfter($, symbol) {
  return seq(
    symbol,
    choice($._value_follows, seq($._value_missing, $._unmatchable)),
  );
}

function continuation(rule) {
  return token.immediate(prec(-1, rule));
}

function mantissa(integer, point, digits) {
  return choice(
    seq(integer, optional(seq(continuation("."), optional(digits)))),
    seq(point, digits),
  );
}

function exponent(marker, digits) {
  return seq(
    marker,
    optional(choice(continuation("+"), continuation("-"))),
    digits,
  );
}

function quoted($, quote, text) {
  return seq(
    quote,
    repeat(
      choice(
        alias(text, $.string_content),
        alias($._simple_escape, $.escape_sequence),
        $.escape_sequence,
      ),
    ),
    continuation(quote),
  );
}

function lineComment($, marker, content) {
  return seq(
    alias(marker, $.comment_marker),
    choice(alias(content, $.comment_content), $._empty_content),
  );
}

function attribute($, name) {
  return seq(
    "<",
    field("name", alias(name, $.identifier)),
    rejected($, choice(">=", ">>")),
    ">",
  );
}

function attributeField($, rule) {
  return field("attribute", alias(rule, $.attribute));
}

function localAttribute($) {
  return choice(
    attributeField($, $.const_attribute),
    attributeField($, $.close_attribute),
  );
}

function prefixExpression($) {
  return choice($._variable, $.parenthesized_expression, $.function_call);
}

function body($) {
  return optional(field("body", $.block));
}

function functionBody($) {
  return seq(field("parameters", $.parameters), body($), "end");
}

export default grammar({
  name: "lua",
  reserved: {
    global: ($) => [
      "and",
      $.break_statement,
      "do",
      "else",
      "elseif",
      "end",
      $.false,
      "for",
      "function",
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
    ],
  },
  // Inlining _initializer or _statement makes repeated broken lines quadratic.
  inline: ($) => [$._variable],
  conflicts: ($) => [[$.name_list]],
  word: ($) => $.identifier,
  extras: ($) => [/[ \t\n\v\f\r]/, $.short_comment, $.long_comment],
  externals: ($) => [
    $._leading_point,
    $._hex_prefix_lower,
    $._hex_prefix_upper,
    $.decimal_digits,
    $.hex_digits,
    $._exponent_lower_e,
    $._exponent_upper_e,
    $._exponent_lower_p,
    $._exponent_upper_p,
    $._number_end,
    $._comment_prefix,
    $._short_comment_start,
    $._short_content,
    $._long_comment_start,
    $._long_bracket_open,
    $._long_string_content,
    $._long_comment_content,
    $._long_bracket_close,
    $._single_text,
    $._double_text,
    $._simple_escape,
    $._decimal_escape_start,
    $._hex_escape_start,
    $._unicode_escape_start,
    $.code_point,
    $._anonymous_function,
    $._value_follows,
    $._value_missing,
    $._file_start,
    $._hash_line_open,
    $._hash_content,
    $._empty_content,
    $._error_sentinel,
  ],
  rules: {
    chunk: ($) =>
      choice(
        seq(
          choice($._file_start, $.hash_line),
          repeat($._statement),
          optional($.return_statement),
        ),
        seq($._unmatchable, $._block),
      ),
    hash_line: ($) => lineComment($, $._hash_line_open, $._hash_content),
    _block: ($) =>
      choice(
        seq(repeat1($._statement), optional($.return_statement)),
        $.return_statement,
      ),
    block: ($) => $._block,
    _statement: ($) =>
      choice(
        $.empty_statement,
        $.assignment_statement,
        $.function_call,
        $.label_statement,
        $.break_statement,
        $.goto_statement,
        $.do_statement,
        $.while_statement,
        $.repeat_statement,
        $.if_statement,
        $.numeric_for_statement,
        $.generic_for_statement,
        $.function_declaration,
        $.local_declaration,
        $.global_declaration,
      ),
    empty_statement: () => ";",
    assignment_statement: ($) =>
      seq(field("variables", $.variable_list), $._initializer),
    variable_list: ($) => separated($._variable, ","),
    label_statement: ($) => seq("::", field("name", $._name), "::"),
    break_statement: () => "break",
    goto_statement: ($) => seq("goto", field("name", $._name)),
    do_statement: ($) => seq("do", body($), "end"),
    while_statement: ($) => seq($._while_header, body($), "end"),
    _while_header: ($) => seq("while", field("condition", $._expression), "do"),
    repeat_statement: ($) =>
      seq("repeat", body($), "until", field("condition", $._expression)),
    if_statement: ($) =>
      seq(
        $._if_header,
        body($),
        repeat($.elseif_clause),
        optional($.else_clause),
        "end",
      ),
    _if_header: ($) => seq("if", field("condition", $._expression), "then"),
    elseif_clause: ($) => seq($._elseif_header, body($)),
    _elseif_header: ($) =>
      seq("elseif", field("condition", $._expression), "then"),
    else_clause: ($) => seq("else", body($)),
    numeric_for_statement: ($) => seq($._numeric_for_header, body($), "end"),
    _numeric_for_header: ($) =>
      seq(
        "for",
        field("name", $._name),
        "=",
        field("start", $._expression),
        ",",
        field("limit", $._expression),
        optional(seq(",", field("step", $._expression))),
        "do",
      ),
    generic_for_statement: ($) => seq($._generic_for_header, body($), "end"),
    _generic_for_header: ($) =>
      seq(
        "for",
        field("names", $.name_list),
        "in",
        field("values", $.expression_list),
        "do",
      ),
    name_list: ($) => separated($._name, ","),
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
            field(
              "names",
              alias($.global_attribute_name_list, $.attribute_name_list),
            ),
            optional($._initializer),
          ),
          seq(
            optional(attributeField($, $.const_attribute)),
            field("all", "*"),
          ),
        ),
      ),
    _initializer: ($) => seq("=", field("values", $.expression_list)),
    attribute_name_list: ($) =>
      seq(optional(localAttribute($)), separated($.attributed_name, ",")),
    global_attribute_name_list: ($) =>
      seq(
        optional(attributeField($, $.const_attribute)),
        separated(alias($.global_attributed_name, $.attributed_name), ","),
      ),
    attributed_name: ($) =>
      seq(field("name", $._name), optional(localAttribute($))),
    global_attributed_name: ($) =>
      seq(
        field("name", $._name),
        optional(attributeField($, $.const_attribute)),
      ),
    const_attribute: ($) => attribute($, "const"),
    close_attribute: ($) => attribute($, "close"),
    function_declaration: ($) =>
      seq(
        choice(
          seq("function", field("name", $.function_name)),
          seq(
            field("scope", choice("local", "global")),
            "function",
            field("name", $._name),
          ),
        ),
        field("body", alias($.declaration_body, $.function_body)),
      ),
    function_name: ($) =>
      seq(
        repeat(seq(field("table", $._name), ".")),
        choice(
          field("name", $._name),
          seq(field("table", $._name), ":", field("method", $._name)),
        ),
      ),
    function_expression: ($) =>
      seq(
        alias($._anonymous_function, "function"),
        field("body", $.function_body),
      ),
    function_body: ($) => functionBody($),
    // Separate declaration states to allow reuse after end.
    declaration_body: ($) => functionBody($),
    parameters: ($) =>
      seq(
        "(",
        optional(
          choice(
            seq(
              field("names", $.name_list),
              optional(seq(",", field("vararg", $.vararg_parameter))),
            ),
            field("vararg", $.vararg_parameter),
          ),
        ),
        ")",
      ),
    vararg_parameter: ($) => seq("...", optional(field("name", $._name))),
    return_statement: ($) =>
      seq(
        "return",
        optional(field("values", alias($.return_list, $.expression_list))),
        optional(";"),
      ),
    expression_list: ($) => separated($._expression, valueAfter($, ",")),
    argument_list: ($) => separated($._expression, valueAfter($, ",")),
    return_list: ($) => separated($._expression, valueAfter($, ",")),
    _expression: ($) =>
      choice(
        prefixExpression($),
        $.vararg_expression,
        $.unary_expression,
        $.binary_expression,
        $.table_constructor,
        $.function_expression,
        $.number,
        $.short_string,
        $.long_string,
        $.nil,
        $.true,
        $.false,
      ),
    unary_expression: ($) =>
      prec(
        unaryLevel,
        seq(
          field("operator", choice("-", "not", "#", "~")),
          field("operand", $._expression),
        ),
      ),
    binary_expression: ($) =>
      choice(
        ...binaryLevels.map(({ level, right, operator, longer }) =>
          (right ? prec.right : prec.left)(
            level,
            seq(
              field("left", $._expression),
              longer ? rejected($, longer) : blank(),
              field("operator", operator),
              field("right", $._expression),
            ),
          ),
        ),
      ),
    vararg_expression: () => "...",
    _unmatchable: () => /[^\s\S]/,
    _prefix_expression: ($) => prec(prefixLevel, prefixExpression($)),
    _variable: ($) => choice($._name, $.field_expression, $.index_expression),
    parenthesized_expression: ($) => seq("(", $._expression, ")"),
    field_expression: ($) =>
      seq(field("table", $._prefix_expression), ".", field("field", $._name)),
    index_expression: ($) =>
      seq($._index_open, field("index", $._expression), "]"),
    _index_open: ($) => seq(field("table", $._prefix_expression), "["),
    function_call: ($) =>
      prec(
        prefixLevel,
        seq(
          field("function", $._prefix_expression),
          optional(seq(":", field("method", $._name))),
          field("arguments", $.arguments),
        ),
      ),
    arguments: ($) =>
      choice(
        seq("(", optional(alias($.argument_list, $.expression_list)), ")"),
        $.table_constructor,
        $.short_string,
        $.long_string,
      ),
    table_constructor: ($) => seq("{", optional($.field_list), "}"),
    field_list: ($) =>
      seq(
        separated($.table_field, choice(",", ";")),
        optional(choice(",", ";")),
      ),
    table_field: ($) =>
      seq(
        optional(
          seq(
            choice(
              field("key", $._name),
              seq("[", field("key", $._expression), "]"),
            ),
            valueAfter($, "="),
          ),
        ),
        field("value", $._expression),
      ),
    _name: ($) => choice($.identifier, alias("global", $.identifier)),
    identifier: () => /[a-zA-Z_][a-zA-Z0-9_]*/,
    nil: () => "nil",
    true: () => "true",
    false: () => "false",
    number: ($) =>
      seq(
        choice(
          seq(
            mantissa(
              alias(/[0-9]+/, $.decimal_digits),
              alias($._leading_point, "."),
              $.decimal_digits,
            ),
            optional($.exponent_part),
          ),
          seq(
            choice(
              alias($._hex_prefix_lower, "0x"),
              alias($._hex_prefix_upper, "0X"),
            ),
            mantissa($.hex_digits, continuation("."), $.hex_digits),
            optional(alias($._hex_exponent_part, $.exponent_part)),
          ),
        ),
        $._number_end,
      ),
    exponent_part: ($) =>
      exponent(
        choice(
          alias($._exponent_lower_e, "e"),
          alias($._exponent_upper_e, "E"),
        ),
        $.decimal_digits,
      ),
    _hex_exponent_part: ($) =>
      exponent(
        choice(
          alias($._exponent_lower_p, "p"),
          alias($._exponent_upper_p, "P"),
        ),
        $.decimal_digits,
      ),
    short_string: ($) =>
      choice(quoted($, "'", $._single_text), quoted($, '"', $._double_text)),
    escape_sequence: ($) =>
      choice(
        seq(
          alias($._decimal_escape_start, "\\"),
          field("value", alias(continuation(/[0-9]{1,3}/), $.escape_digits)),
        ),
        seq(
          alias($._hex_escape_start, "\\x"),
          field(
            "value",
            alias(continuation(/[0-9a-fA-F]{2}/), $.escape_digits),
          ),
        ),
        seq(
          alias($._unicode_escape_start, "\\u"),
          continuation("{"),
          field("value", $.code_point),
          continuation("}"),
        ),
      ),
    bracket_level: () => continuation(/=+/),
    long_bracket_open: ($) =>
      seq(alias($._long_bracket_open, "["), $._long_open_tail),
    long_comment_open: ($) =>
      seq(alias($._comment_prefix, "--"), continuation("["), $._long_open_tail),
    _long_open_tail: ($) => seq(optional($.bracket_level), continuation("[")),
    long_bracket_close: ($) =>
      seq(
        alias($._long_bracket_close, "]"),
        optional($.bracket_level),
        continuation("]"),
      ),
    long_string: ($) =>
      seq(
        $.long_bracket_open,
        optional(alias($._long_string_content, $.string_content)),
        $.long_bracket_close,
      ),
    short_comment: ($) =>
      seq(
        $._short_comment_start,
        lineComment($, $._comment_prefix, $._short_content),
      ),
    long_comment: ($) =>
      seq(
        $._long_comment_start,
        $.long_comment_open,
        optional(alias($._long_comment_content, $.comment_content)),
        $.long_bracket_close,
      ),
  },
});
