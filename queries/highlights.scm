((identifier) @variable
  (#not-eq? @variable ""))

([
  "0x"
  "0X"
  (decimal_digits)
  (hex_digits)
] @number
  (#not-eq? @number ""))

([
  (true)
  (false)
] @boolean
  (#not-eq? @boolean ""))

((nil) @constant.builtin
  (#not-eq? @constant.builtin ""))

([
  (comment_marker)
  (comment_content)
] @comment
  (#not-eq? @comment ""))

(long_comment_open
  [
    "--"
    "["
    (bracket_level)
  ] @comment
  (#not-eq? @comment ""))

(long_comment
  (long_bracket_close
    [
      "]"
      (bracket_level)
    ] @comment)
  (#not-eq? @comment ""))

([
  "'"
  "\""
] @punctuation.delimiter
  (#not-eq? @punctuation.delimiter ""))

((string_content) @string
  (#not-eq? @string ""))

(long_bracket_open
  [
    "["
    (bracket_level)
  ] @punctuation.delimiter
  (#not-eq? @punctuation.delimiter ""))

(long_string
  (long_bracket_close
    [
      "]"
      (bracket_level)
    ] @punctuation.delimiter)
  (#not-eq? @punctuation.delimiter ""))

([
  (escape_sequence
    !value)
  (escape_digits)
  (code_point)
] @string.escape
  (#not-eq? @string.escape ""))

([
  "do"
  "end"
  "global"
  "goto"
  "local"
  (break_statement)
] @keyword
  (#not-eq? @keyword ""))

([
  "else"
  "elseif"
  "if"
  "then"
] @keyword.conditional
  (#not-eq? @keyword.conditional ""))

([
  "for"
  "in"
  "repeat"
  "until"
  "while"
] @keyword.repeat
  (#not-eq? @keyword.repeat ""))

("function" @keyword.function
  (#not-eq? @keyword.function ""))

("return" @keyword.return
  (#not-eq? @keyword.return ""))

([
  "and"
  "not"
  "or"
] @keyword.operator
  (#not-eq? @keyword.operator ""))

([
  "+"
  "-"
  "*"
  "/"
  "//"
  "%"
  "^"
  "#"
  "&"
  "|"
  "~"
  "<<"
  ">>"
  ".."
  "<"
  ">"
  "<="
  ">="
  "~="
  "=="
  "="
] @operator
  (#not-eq? @operator ""))

([
  "("
  ")"
  "{"
  "}"
] @punctuation.bracket
  (#not-eq? @punctuation.bracket ""))

([
  (index_expression
    [
      "["
      "]"
    ] @punctuation.bracket)
  (table_field
    [
      "["
      "]"
    ] @punctuation.bracket)
]
  (#not-eq? @punctuation.bracket ""))

([
  ","
  ";"
  "."
  ":"
  "::"
] @punctuation.delimiter
  (#not-eq? @punctuation.delimiter ""))

(if_statement
  "end" @keyword.conditional
  (#not-eq? @keyword.conditional ""))

([
  (generic_for_statement
    [
      "do"
      "end"
    ] @keyword.repeat)
  (numeric_for_statement
    [
      "do"
      "end"
    ] @keyword.repeat)
  (while_statement
    [
      "do"
      "end"
    ] @keyword.repeat)
]
  (#not-eq? @keyword.repeat ""))

(function_body
  "end" @keyword.function
  (#not-eq? @keyword.function ""))

(number
  "." @number
  (#not-eq? @number ""))

(exponent_part
  [
    "e"
    "E"
    "p"
    "P"
    "+"
    "-"
  ] @number
  (#not-eq? @number ""))

(escape_sequence
  [
    "\\"
    "\\x"
    "\\u"
    "{"
    "}"
  ] @string.escape
  (#not-eq? @string.escape ""))

(attribute
  [
    "<"
    ">"
  ] @punctuation.bracket
  (#not-eq? @punctuation.bracket ""))

(attribute
  name: (identifier) @attribute
  (#not-eq? @attribute ""))

(vararg_expression
  "..." @variable.builtin
  (#not-eq? @variable.builtin ""))

(vararg_parameter
  "..." @punctuation.special
  (#not-eq? @punctuation.special ""))

(global_declaration
  all: "*" @punctuation.special
  (#not-eq? @punctuation.special ""))

(parameters
  names: (name_list
    (identifier) @variable.parameter)
  (#not-eq? @variable.parameter ""))

(vararg_parameter
  name: (identifier) @variable.parameter
  (#not-eq? @variable.parameter ""))

(field_expression
  field: (identifier) @variable.member
  (#not-eq? @variable.member ""))

(table_field
  key: (identifier) @property
  (#not-eq? @property ""))

(table_field
  "["
  key: (identifier) @variable
  (#not-eq? @variable ""))

(label_statement
  name: (identifier) @label
  (#not-eq? @label ""))

(goto_statement
  name: (identifier) @label
  (#not-eq? @label ""))

(function_declaration
  name: (identifier) @function
  (#not-eq? @function ""))

(function_name
  name: (identifier) @function
  (#not-eq? @function ""))

(function_name
  method: (identifier) @function.method
  (#not-eq? @function.method ""))

(function_call
  !method
  function: [
    (identifier) @function.call
    (field_expression
      field: (identifier) @function.call)
  ]
  (#not-eq? @function.call ""))

(function_call
  method: (identifier) @function.method.call
  (#not-eq? @function.method.call ""))
