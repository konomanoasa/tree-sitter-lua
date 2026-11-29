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

function mantissa(integer, digits) {
  return choice(
    seq(integer, optional(seq(".", optional(digits)))),
    seq(".", digits),
  );
}

function exponent(marker, digits) {
  return seq(marker, optional(choice("+", "-")), digits);
}

function quoted($, quote, text) {
  return seq(
    quote,
    repeat(choice(alias(text, $.string_content), $._escape)),
    quote,
  );
}

function namesWithAtMostOneClose(ordinary, closing) {
  return seq(
    repeat(seq(ordinary, ",")),
    choice(ordinary, seq(closing, repeat(seq(",", ordinary)))),
  );
}

function attribute($, name) {
  return seq(
    "<",
    field("name", alias(name, $.identifier)),
    alias($._greater, ">"),
  );
}

function body($) {
  return optional(field("body", $.block));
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
    ],
  },
  conflicts: ($) => [[$.name_list]],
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
    $._number_end,
    $.short_comment,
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
    $._greater,
    $._file_start,
    $.hash_line,
    $._error_sentinel,
  ],
  rules: {
    chunk: ($) => seq(choice($._file_start, $.hash_line), optional($._block)),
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
      seq(
        field("variables", $.variable_list),
        "=",
        field("values", $.expression_list),
      ),
    variable_list: ($) => separated($._variable, ","),
    label_statement: ($) => seq("::", field("name", $.identifier), "::"),
    break_statement: () => "break",
    goto_statement: ($) => seq("goto", field("name", $.identifier)),
    do_statement: ($) => seq("do", body($), "end"),
    while_statement: ($) =>
      seq("while", field("condition", $._expression), "do", body($), "end"),
    repeat_statement: ($) =>
      seq("repeat", body($), "until", field("condition", $._expression)),
    if_statement: ($) =>
      seq(
        "if",
        field("condition", $._expression),
        "then",
        body($),
        repeat($.elseif_clause),
        optional($.else_clause),
        "end",
      ),
    elseif_clause: ($) =>
      seq("elseif", field("condition", $._expression), "then", body($)),
    else_clause: ($) => seq("else", body($)),
    numeric_for_statement: ($) =>
      seq(
        "for",
        field("name", $.identifier),
        "=",
        field("start", $._expression),
        ",",
        field("limit", $._expression),
        optional(seq(",", field("step", $._expression))),
        "do",
        body($),
        "end",
      ),
    generic_for_statement: ($) =>
      seq(
        "for",
        field("names", $.name_list),
        "in",
        field("values", $.expression_list),
        "do",
        body($),
        "end",
      ),
    name_list: ($) => separated($.identifier, ","),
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
            optional(
              field("attribute", alias($._const_attribute, $.attribute)),
            ),
            field("all", "*"),
          ),
        ),
      ),
    _initializer: ($) => seq("=", field("values", $.expression_list)),
    attribute_name_list: ($) => {
      const plain = alias($._plain_name, $.attributed_name);
      const constant = alias($._const_name, $.attributed_name);
      const closing = alias($._close_name, $.attributed_name);
      return choice(
        seq(
          optional(field("attribute", alias($._const_attribute, $.attribute))),
          namesWithAtMostOneClose(choice(plain, constant), closing),
        ),
        seq(
          field("attribute", alias($._close_attribute, $.attribute)),
          namesWithAtMostOneClose(constant, choice(plain, closing)),
        ),
      );
    },
    _global_names: ($) =>
      seq(
        optional(field("attribute", alias($._const_attribute, $.attribute))),
        separated(
          choice(
            alias($._plain_name, $.attributed_name),
            alias($._const_name, $.attributed_name),
          ),
          ",",
        ),
      ),
    _plain_name: ($) => field("name", $.identifier),
    _const_name: ($) =>
      seq(
        field("name", $.identifier),
        field("attribute", alias($._const_attribute, $.attribute)),
      ),
    _close_name: ($) =>
      seq(
        field("name", $.identifier),
        field("attribute", alias($._close_attribute, $.attribute)),
      ),
    _const_attribute: ($) => attribute($, "const"),
    _close_attribute: ($) => attribute($, "close"),
    function_declaration: ($) =>
      seq(
        choice(
          seq("function", field("name", $.function_name)),
          seq(
            field("scope", choice("local", "global")),
            "function",
            field("name", $.identifier),
          ),
        ),
        field("body", $.function_body),
      ),
    function_name: ($) =>
      seq(
        repeat(seq(field("table", $.identifier), ".")),
        choice(
          field("name", $.identifier),
          seq(field("table", $.identifier), ":", field("method", $.identifier)),
        ),
      ),
    function_expression: ($) => seq("function", field("body", $.function_body)),
    function_body: ($) =>
      seq(field("parameters", $.parameters), body($), "end"),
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
    vararg_parameter: ($) => seq("...", optional(field("name", $.identifier))),
    return_statement: ($) =>
      seq(
        "return",
        optional(field("values", $.expression_list)),
        optional(";"),
      ),
    expression_list: ($) => separated($._expression, ","),
    _expression: ($) =>
      choice(
        $._prefix_expression,
        $.unary_expression,
        $.binary_expression,
        $.table_constructor,
        $.vararg_expression,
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
        ...binaryLevels($).map(({ level, right, operator }) =>
          (right ? prec.right : prec.left)(
            level,
            seq(
              field("left", $._expression),
              field("operator", operator),
              field("right", $._expression),
            ),
          ),
        ),
      ),
    vararg_expression: () => "...",
    _prefix_expression: ($) =>
      prec(
        prefixLevel,
        choice($._variable, $.parenthesized_expression, $.function_call),
      ),
    _variable: ($) =>
      choice($.identifier, $.field_expression, $.index_expression),
    parenthesized_expression: ($) => seq("(", $._expression, ")"),
    field_expression: ($) =>
      prec.left(
        prefixLevel,
        seq(
          field("table", $._prefix_expression),
          ".",
          field("field", $.identifier),
        ),
      ),
    index_expression: ($) =>
      prec.left(
        prefixLevel,
        seq(
          field("table", $._prefix_expression),
          "[",
          field("index", $._expression),
          "]",
        ),
      ),
    function_call: ($) =>
      prec.left(
        prefixLevel,
        seq(
          field("function", $._prefix_expression),
          optional(seq(":", field("method", $.identifier))),
          field("arguments", $.arguments),
        ),
      ),
    arguments: ($) =>
      choice(
        seq("(", optional($.expression_list), ")"),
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
              field("key", $.identifier),
              seq("[", field("key", $._expression), "]"),
            ),
            "=",
          ),
        ),
        field("value", $._expression),
      ),
    identifier: () => /[a-zA-Z_][a-zA-Z0-9_]*/,
    nil: () => "nil",
    true: () => "true",
    false: () => "false",
    number: ($) =>
      seq(
        choice(
          seq(
            mantissa(alias(/[0-9]+/, $.decimal_digits), $.decimal_digits),
            optional($.exponent_part),
          ),
          seq(
            choice("0x", "0X"),
            mantissa($.hex_digits, $.hex_digits),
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
    _escape: ($) =>
      choice(alias($._simple_escape, $.escape_sequence), $.escape_sequence),
    escape_sequence: ($) =>
      seq(
        alias($._unicode_escape_start, "\\u"),
        token.immediate("{"),
        field("value", $.code_point),
        token.immediate("}"),
      ),
    long_string: ($) =>
      seq(
        $.long_bracket_open,
        optional(alias($._long_content, $.string_content)),
        $.long_bracket_close,
      ),
    long_comment: ($) =>
      seq(
        $.long_comment_open,
        optional(alias($._long_content, $.comment_content)),
        $.long_bracket_close,
      ),
  },
});
