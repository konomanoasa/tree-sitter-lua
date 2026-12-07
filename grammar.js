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
    alias(quote === "'" ? $._single_open : $._double_open, quote),
    repeat(choice(alias(text, $.string_content), $._escape)),
    alias(quote === "'" ? $._single_close : $._double_close, quote),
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

const patternLexemes = {
  character: "pattern_character",
  any: ".",
  percent: "%",
  class_name: "pattern_class_name",
  quoted: "pattern_character",
  digit: "pattern_digit",
  balance: "b",
  frontier: "f",
  balance_open: "pattern_character",
  balance_close: "pattern_character",
  open: "(",
  close: ")",
  set_open: "[",
  set_close: "]",
  set_character: "pattern_character",
  negate: "^",
  range: "-",
  star: "*",
  plus: "+",
  minus: "-",
  question: "?",
  start: "^",
  end: "$",
};

function patternExternals($) {
  return Object.keys(patternLexemes).flatMap((name) =>
    ["_pat_", "_pat_escape_", "_pat_unicode_"].map(
      (prefix) => $[prefix + name],
    ),
  );
}

function patternUnit($, names, fieldName) {
  const unit = choice(
    ...names.flatMap((name) => {
      const visible = patternLexemes[name];
      return [
        alias(
          $[`_pat_${name}`],
          visible.startsWith("pattern_") ? $[visible] : visible,
        ),
        alias($[`_pat_escape_${name}`], $.escape_sequence),
        alias($[`_unicode_${name}`], $.escape_sequence),
      ];
    }),
  );
  return seq(
    fieldName ? field(fieldName, unit) : unit,
    repeat(alias($._pattern_skip, $.escape_sequence)),
  );
}

function patternBody($, mode) {
  return mode === "gmatch"
    ? alias($._unanchored_pattern, $.pattern)
    : $.pattern;
}

function setElement($, fieldName) {
  const escaped = choice($.pattern_class_escape, $.pattern_quoted_character);
  return choice(
    patternUnit($, ["set_character"], fieldName),
    fieldName ? field(fieldName, escaped) : escaped,
  );
}

const patternFunctions = {
  match: ["match", "gsub"],
  gmatch: ["gmatch"],
  find: ["find"],
};

function literalNames($, names) {
  return choice(...names.map((name) => alias(name, $.identifier)));
}

function patternCalls($) {
  return Object.keys(patternFunctions)
    .flatMap((kind) => [
      seq(
        field("function", alias($[`_field_${kind}`], $.field_expression)),
        field("arguments", alias($[`_direct_args_${kind}`], $.arguments)),
      ),
      seq(
        field("function", $._prefix_expression),
        ":",
        field("method", $[`_method_${kind}`]),
        field("arguments", alias($[`_method_args_${kind}`], $.arguments)),
      ),
    ])
    .map((rule) => prec.dynamic(1, rule));
}

const patternCallRules = {};
for (const [kind, names] of Object.entries(patternFunctions)) {
  patternCallRules[`_method_${kind}`] = ($) => literalNames($, names);
  patternCallRules[`_field_${kind}`] = ($) =>
    seq(
      field("table", alias("string", $.identifier)),
      ".",
      field("field", $[`_method_${kind}`]),
    );
  const mode = kind === "gmatch" ? "gmatch" : "match";
  for (const style of ["direct", "method"]) {
    const list = `_${style}_list_${kind}`;
    patternCallRules[list] = ($) => {
      const tail =
        kind === "find"
          ? optional(
              choice(
                seq(",", $._single_expression),
                seq(
                  ",",
                  $._expression,
                  ",",
                  choice($.false, $.nil),
                  repeat(seq(",", $._expression)),
                ),
              ),
            )
          : repeat(seq(",", $._expression));
      const value = $[`_pattern_value_${mode}`];
      return style === "direct"
        ? seq($._expression, ",", value, tail)
        : seq(value, tail);
    };
    patternCallRules[`_${style}_args_${kind}`] = ($) => {
      const args = seq("(", alias($[list], $.expression_list), ")");
      return style === "direct"
        ? args
        : choice(args, $[`_pattern_literal_${mode}`]);
    };
  }
}

for (const mode of ["match", "gmatch"]) {
  patternCallRules[`_pattern_value_${mode}`] = ($) =>
    choice(
      $[`_pattern_literal_${mode}`],
      alias($[`_pattern_group_${mode}`], $.parenthesized_expression),
    );
  patternCallRules[`_pattern_group_${mode}`] = ($) =>
    seq("(", $[`_pattern_value_${mode}`], ")");
  patternCallRules[`_pattern_literal_${mode}`] = ($) =>
    choice(
      alias($[`_pattern_short_${mode}`], $.short_string),
      alias($[`_pattern_long_${mode}`], $.long_string),
    );
  patternCallRules[`_pattern_short_${mode}`] = ($) =>
    choice(
      ...[
        ["single", "'"],
        ["double", '"'],
      ].map(([style, quote]) =>
        seq(
          alias($[`_${style}_open`], quote),
          repeat(alias($._pattern_skip, $.escape_sequence)),
          field("pattern", patternBody($, mode)),
          alias($[`_${style}_close`], quote),
        ),
      ),
    );
  patternCallRules[`_pattern_long_${mode}`] = ($) =>
    seq(
      $.long_bracket_open,
      optional(alias($._pattern_initial_newline, $.string_content)),
      field("pattern", patternBody($, mode)),
      $.long_bracket_close,
    );
}

for (const name of Object.keys(patternLexemes)) {
  patternCallRules[`_unicode_${name}`] = ($) =>
    seq(alias($[`_pat_unicode_${name}`], "\\u"), $._unicode_value);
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
  conflicts: ($) => [
    [$._field_match, $._field_gmatch, $._field_find, $._name],
    [$._method_name, $._method_find],
    [$._method_name, $._method_gmatch],
    [$._method_name, $._method_match],
    [$.name_list],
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
    $._single_open,
    $._double_open,
    $._single_close,
    $._double_close,
    $._pattern_initial_newline,
    $._pattern_skip,
    ...patternExternals($),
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
    label_statement: ($) => seq("::", field("name", $._name), "::"),
    break_statement: () => "break",
    goto_statement: ($) => seq("goto", field("name", $._name)),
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
        field("name", $._name),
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
    _plain_name: ($) => field("name", $._name),
    _const_name: ($) =>
      seq(
        field("name", $._name),
        field("attribute", alias($._const_attribute, $.attribute)),
      ),
    _close_name: ($) =>
      seq(
        field("name", $._name),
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
            field("name", $._name),
          ),
        ),
        field("body", $.function_body),
      ),
    function_name: ($) =>
      seq(
        repeat(seq(field("table", $._name), ".")),
        choice(
          field("name", $._name),
          seq(field("table", $._name), ":", field("method", $._name)),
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
    vararg_parameter: ($) => seq("...", optional(field("name", $._name))),
    return_statement: ($) =>
      seq(
        "return",
        optional(field("values", $.expression_list)),
        optional(";"),
      ),
    expression_list: ($) => separated($._expression, ","),
    _expression: ($) =>
      choice($._prefix_expression, $.vararg_expression, $._value_expression),
    _single_expression: ($) =>
      choice($._variable, $.parenthesized_expression, $._value_expression),
    _value_expression: ($) =>
      choice(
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
    _variable: ($) => choice($._name, $.field_expression, $.index_expression),
    parenthesized_expression: ($) => seq("(", $._expression, ")"),
    field_expression: ($) =>
      prec.left(
        prefixLevel,
        seq(field("table", $._prefix_expression), ".", field("field", $._name)),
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
    _method_name: ($) =>
      choice(
        $.identifier,
        literalNames($, Object.values(patternFunctions).flat()),
      ),
    function_call: ($) =>
      prec.left(
        prefixLevel,
        choice(
          seq(
            field("function", $._prefix_expression),
            optional(seq(":", field("method", $._method_name))),
            field("arguments", $.arguments),
          ),
          ...patternCalls($),
        ),
      ),
    ...patternCallRules,
    pattern: ($) =>
      choice(
        seq(patternUnit($, ["start"]), optional($._unanchored_pattern)),
        $._unanchored_pattern,
      ),
    _unanchored_pattern: ($) =>
      choice(
        seq($._pattern_items, optional(patternUnit($, ["end"]))),
        patternUnit($, ["end"]),
      ),
    _pattern_items: ($) =>
      repeat1(
        choice(
          $.pattern_capture,
          $.pattern_position_capture,
          $.pattern_item,
          $.pattern_reference,
          $.pattern_balance,
          $.pattern_frontier,
        ),
      ),
    pattern_capture: ($) =>
      seq(
        patternUnit($, ["open"]),
        alias($._pattern_items, $.pattern),
        patternUnit($, ["close"]),
      ),
    pattern_position_capture: ($) =>
      seq(patternUnit($, ["open"]), patternUnit($, ["close"])),
    pattern_item: ($) =>
      seq(
        choice(
          patternUnit($, ["character", "any"], "class"),
          field(
            "class",
            choice(
              $.pattern_class_escape,
              $.pattern_quoted_character,
              $.pattern_set,
            ),
          ),
        ),
        optional(
          patternUnit($, ["star", "plus", "minus", "question"], "quantifier"),
        ),
      ),
    pattern_class_escape: ($) =>
      seq(patternUnit($, ["percent"]), patternUnit($, ["class_name"])),
    pattern_quoted_character: ($) =>
      seq(patternUnit($, ["percent"]), patternUnit($, ["quoted"])),
    pattern_reference: ($) =>
      seq(patternUnit($, ["percent"]), patternUnit($, ["digit"])),
    pattern_balance: ($) =>
      seq(
        patternUnit($, ["percent"]),
        patternUnit($, ["balance"]),
        patternUnit($, ["balance_open"], "open"),
        patternUnit($, ["balance_close"], "close"),
      ),
    pattern_frontier: ($) =>
      seq(
        patternUnit($, ["percent"]),
        patternUnit($, ["frontier"]),
        $.pattern_set,
      ),
    pattern_set: ($) =>
      seq(
        patternUnit($, ["set_open"]),
        optional(patternUnit($, ["negate"])),
        repeat1(choice(setElement($), $.pattern_range)),
        patternUnit($, ["set_close"]),
      ),
    pattern_range: ($) =>
      seq(
        setElement($, "start"),
        patternUnit($, ["range"]),
        setElement($, "end"),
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
              field("key", $._name),
              seq("[", field("key", $._expression), "]"),
            ),
            "=",
          ),
        ),
        field("value", $._expression),
      ),
    _name: ($) => choice($.identifier, literalNames($, ["global", "string"])),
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
      seq(alias($._unicode_escape_start, "\\u"), $._unicode_value),
    _unicode_value: ($) =>
      seq(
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
