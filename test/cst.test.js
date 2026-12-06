import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import lua from "@konomanoasa/tree-sitter-lua";
import { buildParser, runTreeSitter } from "../scripts/tree-sitter.js";
import { createParser, hasSyntaxProblem, snapshot } from "./support/parser.js";

test("a file header preserves NUL and lone CR, and ends before CRLF or at EOF", () => {
  const parser = createParser();
  const header = "#雪\0a\rb";
  const source = `\uFEFF${header}\r\nreturn 1`;
  const root = parser.parse(source).rootNode;
  assert.equal(root.hasError, false);
  const [line, statement] = root.namedChildren;
  assert.deepEqual(
    [line.type, line.text, line.startIndex, line.endIndex],
    ["hash_line", header, 1, 1 + header.length],
  );
  assert.equal(statement.type, "return_statement");
  assert.equal(statement.startIndex, source.indexOf("return"));
  assert.deepEqual(statement.startPosition, { row: 1, column: 0 });

  const only = parser.parse(`${header}\r`).rootNode;
  assert.equal(only.hasError, false);
  assert.deepEqual(
    only.namedChildren.map((node) => [node.type, node.text]),
    [["hash_line", `${header}\r`]],
  );
});

test("each unterminated do statement owns one zero-width end issue at EOF", () => {
  for (const [source, owners] of Object.entries({
    "do x = 1": [0],
    "do do": [3, 0],
    "do do end": [0],
    "do do end end": [],
    "do x = 1 --尾\n": [0],
  })) {
    const root = createParser().parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const issues = root.descendantsOfType("syntax_issue");
    assert.deepEqual(
      issues.map((issue) => issue.parent?.startIndex),
      owners,
      source,
    );
    for (const issue of issues) {
      assert.ok(issue.parent);
      assert.equal(issue.parent.type, "do_statement");
      assert.equal(issue.parent.childForFieldName("issue")?.id, issue.id);
      const outcome = issue.namedChild(0);
      assert.ok(outcome);
      const reason = outcome.namedChild(0);
      assert.ok(reason);
      assert.equal(outcome.type, "incomplete_syntax");
      assert.equal(reason.type, "missing_end");
      for (const node of [issue, outcome, reason])
        assert.deepEqual(
          [node.startIndex, node.endIndex],
          [source.length, source.length],
        );
    }
  }
});

test("unfinished digits and invalid suffixes retain the number and have disjoint causes", () => {
  for (const { source, type, reason, text } of [
    {
      source: "return 0x",
      type: "incomplete_syntax",
      reason: "missing_digits",
      text: "",
    },
    {
      source: "return 0xG",
      type: "invalid_syntax",
      reason: "invalid_digits",
      text: "G",
    },
    {
      source: "return 1..2",
      type: "invalid_syntax",
      reason: "invalid_number_suffix",
      text: "..2",
    },
  ]) {
    const root = createParser().parse(source).rootNode;
    const issues = root.descendantsOfType("syntax_issue");
    assert.equal(issues.length, 1, source);
    const [issue] = issues;
    assert.equal(issue.parent?.type, "number");
    assert.equal(issue.namedChild(0)?.type, type);
    assert.equal(issue.namedChild(0)?.namedChild(0)?.type, reason);
    assert.equal(issue.text, text);
    assert.equal(issue.startIndex, source.length - text.length);
    assert.equal(issue.endIndex, source.length);
  }
});

test("invalid UTF-8 runs have byte ranges at code boundaries and inside literals, comments and the header", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "lua-encoding-"));
  const library = join(
    scratch.path,
    process.platform === "win32" ? "lua.dll" : "lua.so",
  );
  buildParser(library);
  const file = join(scratch.path, "bytes.lua");
  for (const [before, after, owner] of [
    ["", "", "chunk"],
    ["f(", ") x=1", "arguments"],
    ["return {", "}", "table_constructor"],
    ["local a<", "const>", "attribute"],
    ["x=a", "+b", "binary_expression"],
    ["for x, ", " y in t do end", "name_list"],
    ["::x ", "::", "label_statement"],
    ["#x", "\r\nreturn 1", "hash_line"],
    ["--x", "\nreturn 1", "short_comment"],
    ["--[=[x", "y]=]", "long_comment"],
    ["return [=[x", "y]=]", "long_string"],
    ["return '�\0", "y'", "short_string"],
    ["return '\\", "'", "escape_sequence"],
  ]) {
    writeFileSync(
      file,
      Buffer.concat([
        Buffer.from(before),
        Buffer.from([0xff, 0xff]),
        Buffer.from(after),
      ]),
    );
    const result = runTreeSitter([
      "parse",
      "--encoding",
      "utf8",
      "--lib-path",
      library,
      "--lang-name",
      "lua",
      file,
    ]);
    assert.equal(result.status, 0, result.stderr);
    const start = Buffer.byteLength(before);
    const range = `[0, ${start}] - [0, ${start + 2}]`;
    const lines = result.stdout.trimEnd().split("\n");
    const line = lines.findIndex((v) =>
      v.includes(`issue: (syntax_issue ${range}`),
    );
    assert.ok(line > 0, result.stdout);
    const indent = lines[line].indexOf("issue:");
    assert.ok(
      lines
        .slice(0, line)
        .reverse()
        .find((v) => v.length - v.trimStart().length < indent)
        ?.includes(`(${owner} `),
      result.stdout,
    );
    assert.ok(
      lines[line + 1].includes(`(invalid_syntax ${range}`),
      result.stdout,
    );
    assert.ok(
      lines[line + 2].includes(`(invalid_encoding ${range}`),
      result.stdout,
    );
    assert.equal(
      lines.filter((v) => v.includes("(syntax_issue ")).length,
      1,
      result.stdout,
    );
  }
});

test("semantic fields stay singular beside lexical issues in a call and binary expression", () => {
  const root = createParser().parse("x=f@(@a)+b!").rootNode;
  assert.equal(root.hasError, false);
  const [binary] = root.descendantsOfType("binary_expression");
  const [call] = binary.childrenForFieldName("left");
  assert.equal(call.type, "function_call");
  for (const { node, fields } of [
    { node: binary, fields: { left: ["f@(@a)"], right: ["b"], issue: ["!"] } },
    {
      node: call,
      fields: { function: ["f"], arguments: ["(@a)"], issue: ["@"] },
    },
  ]) {
    for (const [name, children] of Object.entries(fields)) {
      assert.deepEqual(
        node.childrenForFieldName(name).map((child) => child.text),
        children,
      );
    }
  }
});

test("a leading decimal point stays with its digits after a prefix expression", () => {
  const parser = createParser();
  for (const { source, value, number, reasons } of [
    {
      source: "x=t.1",
      value: "t",
      number: ".1",
      reasons: ["expression_statement"],
    },
    {
      source: "x=t. 1",
      value: "t. ",
      number: "1",
      reasons: ["missing_name", "expression_statement"],
    },
    { source: "x=t..1", value: "t..1", number: "1", reasons: [] },
    { source: "x=t.name", value: "t.name", reasons: [] },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const assignment = root.namedChild(0);
    assert.equal(
      assignment?.childForFieldName("values")?.namedChild(0)?.text,
      value,
      source,
    );
    assert.equal(root.descendantsOfType("number")[0]?.text, number, source);
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((issue) => issue.namedChild(0)?.namedChild(0)?.type),
      reasons,
      source,
    );
  }
});

test("fresh parses reproduce missing and erroneous structure with the same ranges", () => {
  for (const source of ["return 'x", "return [==[x]=]", "do return 1"]) {
    const first = createParser().parse(source).rootNode;
    const second = createParser().parse(source).rootNode;
    assert.ok(hasSyntaxProblem(first), source);
    assert.deepEqual(snapshot(first), snapshot(second), source);
  }
});

test("comments after unexpected tokens keep their end keyword inside the comment", () => {
  const parser = createParser();
  const assignment = 'x = "--[[ end ]]"';
  for (const [type, comment] of [
    ["short_comment", "-- end"],
    ["long_comment", "--[[ end ]]"],
    ["long_comment", "--[=[ end ]] ]=]"],
  ]) {
    const source = `do ) ) ) ${comment}\r\n${assignment} end`;
    const root = parser.parse(source).rootNode;
    assert.deepEqual(
      root.descendantsOfType("unexpected_delimiter").map((node) => node.text),
      [")", ")", ")"],
      source,
    );
    assert.deepEqual(
      root
        .descendantsOfType(["short_comment", "long_comment"])
        .map((n) => [n.type, n.text]),
      [[type, comment]],
      source,
    );
    const [statement] = root.descendantsOfType("do_statement");
    const body = statement.childForFieldName("body");
    assert.equal(
      body?.descendantsOfType("assignment_statement")[0]?.text,
      assignment,
      source,
    );
    assert.equal(
      body.descendantsOfType("string_content")[0]?.text,
      "--[[ end ]]",
      source,
    );
  }
});

test("an unclosed long comment after unexpected tokens covers the remaining input", () => {
  const source = "do ) ) ) --[=[ end ]] x = 1 end";
  const root = createParser().parse(source).rootNode;
  assert.equal(root.descendantsOfType("missing_long_bracket_close").length, 1);
  assert.equal(root.descendantsOfType("long_comment_open")[0]?.text, "--[=[");
  assert.equal(
    root.descendantsOfType(["end", "assignment_statement"]).length,
    0,
  );
});

test("a block owns stray delimiters and standalone strings without losing its following assignment", () => {
  const source = "do ) [[ end ]] x = 1 end";
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const statement = root.namedChild(0);
  const block = statement?.childForFieldName("body");
  assert.ok(block);
  assert.deepEqual(
    block.namedChildren.map((node) => [node.type, node.text]),
    [
      ["syntax_issue", ")"],
      ["syntax_issue", "[[ end ]]"],
      ["assignment_statement", "x = 1"],
    ],
  );
  assert.deepEqual(
    block
      .childrenForFieldName("issue")
      .map((node) => [
        node.namedChild(0)?.type,
        node.namedChild(0)?.namedChild(0)?.type,
        node.startIndex,
        node.endIndex,
      ]),
    [
      ["invalid_syntax", "unexpected_delimiter", 3, 4],
      ["invalid_syntax", "expression_statement", 5, 14],
    ],
  );
  assert.equal(block.descendantsOfType("string_content")[0]?.text, " end ");
  assert.equal(statement?.lastChild?.startIndex, 21);
});

test("a name position retains the keyword interpretation with the fewest issues", () => {
  const parser = createParser();
  for (const { source, statement, expected } of [
    {
      source: "return and",
      statement: "return_statement",
      expected: [
        ["expression_list", "incomplete_syntax", "reserved_name", 7, 10],
      ],
    },
    {
      source: "if or then end",
      statement: "if_statement",
      expected: [["if_statement", "invalid_syntax", "reserved_name", 3, 5]],
    },
    {
      source: "::end::",
      statement: "label_statement",
      expected: [["label_statement", "invalid_syntax", "reserved_name", 2, 5]],
    },
    {
      source: "::end",
      statement: "label_statement",
      expected: [
        ["label_statement", "incomplete_syntax", "reserved_name", 2, 5],
        ["label_statement", "incomplete_syntax", "missing_label_close", 5, 5],
      ],
    },
    {
      source: "for end",
      statement: "for_statement",
      expected: [
        ["for_statement", "incomplete_syntax", "reserved_name", 4, 7],
        ["for_statement", "incomplete_syntax", "missing_for_clause", 7, 7],
      ],
    },
    {
      source: "for end=1,2 do end",
      statement: "numeric_for_statement",
      expected: [
        ["numeric_for_statement", "invalid_syntax", "reserved_name", 4, 7],
      ],
    },
    {
      source: "do for end",
      statement: "do_statement",
      expected: [
        ["for_statement", "invalid_syntax", "missing_name", 7, 7],
        ["for_statement", "invalid_syntax", "missing_for_clause", 7, 7],
      ],
    },
    {
      source: "for in xs do end",
      statement: "generic_for_statement",
      expected: [["name_list", "invalid_syntax", "missing_name", 4, 4]],
    },
    {
      source: "for a,in in xs do end",
      statement: "generic_for_statement",
      expected: [["name_list", "invalid_syntax", "reserved_name", 6, 8]],
    },
    {
      source: "function f(end) end",
      statement: "function_declaration",
      expected: [["name_list", "invalid_syntax", "reserved_name", 11, 14]],
    },
    {
      source: "function a.end:m(...then) end",
      statement: "function_declaration",
      expected: [
        ["function_name", "invalid_syntax", "reserved_name", 11, 14],
        ["vararg_parameter", "invalid_syntax", "reserved_name", 20, 24],
      ],
    },
    {
      source: "function f(..., end) end",
      statement: "function_declaration",
      expected: [
        ["parameters", "invalid_syntax", "parameter_after_vararg", 16, 19],
        ["parameter_after_vararg", "invalid_syntax", "reserved_name", 16, 19],
      ],
    },
    {
      source: "local function f.end() end",
      statement: "function_declaration",
      expected: [
        [
          "function_declaration",
          "invalid_syntax",
          "invalid_function_name",
          16,
          20,
        ],
        ["invalid_function_name", "invalid_syntax", "reserved_name", 17, 20],
      ],
    },
    {
      source: "return {end --[=[key]=] = 1}",
      statement: "return_statement",
      expected: [["table_field", "invalid_syntax", "reserved_name", 8, 11]],
    },
    {
      source: "function f(end",
      statement: "function_declaration",
      expected: [
        ["parameters", "invalid_syntax", "missing_parenthesis", 11, 11],
      ],
    },
    {
      source: "local function",
      statement: "function_declaration",
      expected: [
        ["function_declaration", "incomplete_syntax", "missing_name", 14, 14],
        ["function_body", "incomplete_syntax", "missing_parameters", 14, 14],
        ["function_body", "incomplete_syntax", "missing_end", 14, 14],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.namedChildren.map((node) => node.type),
      [statement],
      source,
    );
    assert.deepEqual(
      root.descendantsOfType("syntax_issue").map((issue) => {
        const outcome = issue.namedChild(0);
        return [
          issue.parent?.type,
          outcome?.type,
          outcome?.namedChild(0)?.type,
          issue.startIndex,
          issue.endIndex,
        ];
      }),
      expected,
      source,
    );
  }
});

test("a reserved word in a name position keeps its keyword leaf", () => {
  const parser = createParser();
  for (const { keyword, named } of [
    { keyword: "break", named: false },
    { keyword: "while", named: false },
    { keyword: "nil", named: true },
  ]) {
    const root = parser.parse(`goto ${keyword}`).rootNode;
    const [reason] = root.descendantsOfType("reserved_name");
    assert.deepEqual(
      reason?.children.map((node) => [node.type, node.isNamed]),
      [[keyword, named]],
      keyword,
    );
  }
});

test("a scoped function keyword follows the next declaration token across comments", () => {
  const parser = createParser();
  const prefix = "global function -- = ignored\n--[=[, ignored]=] ";
  for (const [suffix, expected] of [
    [", x = 1, 2", "global_declaration"],
    ["= 1", "global_declaration"],
    ["", "function_declaration"],
    ["f() end", "function_declaration"],
    ["== 1", "function_declaration"],
    ["<= 1", "function_declaration"],
    ["<< 1", "function_declaration"],
  ]) {
    const root = parser.parse(prefix + suffix).rootNode;
    assert.equal(root.firstNamedChild?.type, expected, suffix);
    const issues = root.descendantsOfType("reserved_name");
    assert.deepEqual(
      issues.map((reason) => [reason.startIndex, reason.endIndex]),
      expected === "global_declaration" ? [[7, 15]] : [],
      suffix,
    );
  }
});

test("repeated ambiguous names keep sibling blocks and their real terminators", () => {
  const parser = createParser();
  for (const { line, reasons } of [
    { line: "do for end", reasons: ["missing_name", "missing_for_clause"] },
    { line: "do ::end:: end", reasons: ["reserved_name"] },
  ]) {
    const count = 32;
    const statements = `${line}\n`.repeat(count);
    const source = `function f()\n${statements}end\n${statements}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false);
    const body = root.firstNamedChild
      ?.childForFieldName("body")
      ?.childForFieldName("body");
    assert.ok(body);
    const topLevel = root.namedChildren.slice(1);
    assert.equal(body.namedChildCount, count, line);
    assert.equal(topLevel.length, count, line);
    for (const block of [...body.namedChildren, ...topLevel]) {
      assert.equal(block.type, "do_statement");
      assert.equal(block.text, line);
      assert.equal(block.lastChild?.type, "end");
      assert.deepEqual(
        block
          .descendantsOfType("syntax_issue")
          .map((issue) => issue.firstNamedChild?.firstNamedChild?.type),
        reasons,
      );
    }
    assert.equal(
      root.descendantsOfType("syntax_issue").length,
      2 * count * reasons.length,
    );
  }
});

test("source issues belong to their constructs and cover only their causes", () => {
  const parser = createParser();
  for (const [owner, reason, before, cause, after] of [
    ["assignment_statement", "missing_expression", "do x =", "", "end"],
    ["binary_expression", "missing_expression", "f=1,", "", "and x"],
    ["number", "missing_digits", "return 0x", "", "-1"],
    ["exponent_part", "missing_digits", "return 1e+", "", "+2"],
    ["short_string", "invalid_escape", "return '", "\\q", "'"],
    ["short_string", "escape_out_of_range", "return '", "\\256", "'"],
    ["short_string", "unescaped_line_break", "return 'a", "\r\n", "b'"],
    ["short_string", "missing_string_close", "return 'text", "", ""],
    [
      "escape_sequence",
      "invalid_code_point_character",
      "return '\\u{",
      "ZZ",
      "}'",
    ],
    [
      "escape_sequence",
      "escape_out_of_range",
      "return '\\u{",
      "80000000",
      "}'",
    ],
    ["long_string", "missing_long_bracket_close", "return [=[x]]", "", ""],
    ["if_statement", "missing_then", "if a ", "", "x=1 end"],
    ["do_statement", "missing_end", "if a then do x=1 ", "", "else end"],
    ["repeat_statement", "missing_until", "do repeat ", "", "end"],
    ["while_statement", "missing_do", "while x ", "", "return end"],
    ["generic_for_statement", "missing_in", "for a,b ", "", "t do end"],
    ["for_statement", "missing_for_clause", "for i", "", ""],
    ["parenthesized_expression", "missing_parenthesis", "return t[(x", "", "]"],
    ["index_expression", "missing_bracket", "return f(t[x", "", ")"],
    ["index_expression", "missing_bracket", "return t[x ", "", "y]"],
    ["table_constructor", "missing_brace", "f({k=1", "", ")"],
    ["attribute", "missing_attribute_close", "local x<const", "", "=1"],
    ["attribute", "incomplete_attribute_name", "local x<", "clo", ""],
    ["attribute", "invalid_attribute_close", "local x<const", ">=", "1"],
    ["label_statement", "missing_label_close", "::target ", "", "return"],
    ["function_call", "missing_arguments", "do f:m ", "", "end"],
    ["function_body", "missing_parameters", "function f ", "", "end"],
    ["expression_list", "missing_separator", "f(1 ", "", "2)"],
    ["field_list", "missing_table_field", "return {", "", ",x}"],
    ["table_field", "missing_assignment", "return {[k] ", "", "1}"],
    ["variable_list", "missing_assignment_target", "a,", "", "=1"],
    ["variable_list", "missing_assignment_target", "x,", "", ",y=a"],
    ["variable_list", "missing_assignment_target", "x, ", "", "local y"],
    ["variable_list", "missing_assignment_target", "x, ", "", "+ 1"],
    ["variable_list", "invalid_character", "x, ", "@", "y = 1"],
    ["parameters", "parameter_after_vararg", "function f(...,", "x", ") end"],
    [
      "parameters",
      "parameter_after_vararg",
      "function f(..., ",
      "and",
      ") end",
    ],
    ["name_list", "missing_name", "function f(a,", "", ") end"],
    ["function_name", "reserved_name", "function ", "if", "() end"],
    ["assignment_statement", "reserved_name", "x=", "global", ""],
    ["attribute_name_list", "missing_name", "do local ", "", "end"],
    ["attribute_name_list", "missing_name", "local a, @", "", ""],
    ["label_statement", "missing_name", "::@", "", "::"],
    ["function_declaration", "missing_name", "function @", "", "() end"],
    [
      "function_declaration",
      "invalid_function_name",
      "local function a",
      ".b",
      "() end",
    ],
    [
      "function_declaration",
      "invalid_function_name",
      "function t:m",
      ".x",
      "()",
    ],
    ["function_body", "missing_parameters", "x = function", "", ".y"],
    ["function_body", "missing_parameters", "x = function", "", ":m()"],
    ["attribute", "unknown_attribute", "local a<", "bad", ">"],
    ["attribute", "disallowed_attribute", "global a<", "close", ">"],
    [
      "attribute",
      "duplicate_close_attribute",
      "local a<close>, b<",
      "close",
      ">",
    ],
    ["variable_list", "reserved_name", "", "and", " = 1"],
    ["variable_list", "reserved_name", "x, ", "or", " --[[,]] , y = 1"],
    ["variable_list", "invalid_assignment_target", "", "f()", "=1"],
    ["chunk", "statement_after_return", "return; ", "x=1", ""],
    ["if_statement", "clause_after_else", "if x then else ", "else", " end"],
    ["block", "missing_statement_continuation", "do name ", "", "end"],
    ["chunk", "missing_statement_continuation", "f ", "", "::a::"],
    ["chunk", "missing_statement_continuation", "f ", "", "..."],
    ["function_call", "missing_arguments", "x = t:m ", "", "+ 1"],
    ["function_call", "missing_arguments", "x = t:m ", "", "-1"],
    ["binary_expression", "missing_expression", "if ", "", "== b then end"],
    ["if_statement", "missing_then", "if x ", "", "#t end"],
    ["function_call", "missing_name", "x = t:", "", "+ 1"],
    ["attribute", "missing_name", "local x<", "", "break"],
    ["attribute_name_list", "missing_name", "local ", "", "<= 1"],
    ["label_statement", "missing_label_close", "::a ", "", "+ 1"],
    ["attribute", "missing_attribute_close", "local x<const ", "", "-1"],
    ["if_statement", "missing_then", "if x ", "", ", y end"],
    ["if_statement", "missing_then", "if x ", "", ".5 then end"],
    ["goto_statement", "missing_name", "goto ", "", "1"],
    ["while_statement", "missing_do", "while x ", "", ") end"],
    [
      "numeric_for_statement",
      "missing_do",
      "for i = 1, 2, 3",
      "",
      ", 4 do end",
    ],
    ["generic_for_statement", "missing_in", "for x, y ", "", "= 1 do end"],
    ["for_statement", "missing_for_clause", "for x ", "", ")"],
    ["numeric_for_statement", "missing_separator", "for i = 1 ", "", "; end"],
    [
      "numeric_for_statement",
      "missing_separator",
      "for i = 1, 2 --[[c]] ",
      "",
      "3 do end",
    ],
    [
      "parenthesized_expression",
      "missing_parenthesis",
      "return (x ",
      "",
      ", y",
    ],
    ["index_expression", "missing_bracket", "return t[1 ", "", ":m()"],
    ["arguments", "missing_parenthesis", "f(x ", "", "= 1"],
    ["table_constructor", "missing_brace", "return {x ", "", "local y"],
    ["table_constructor", "missing_brace", "x = {", "", ":m()}"],
    ["assignment_statement", "missing_assignment", "x, y ", "", "local z"],
    ["function_body", "missing_parameters", "function f ", "", "= 1 end"],
    ["assignment_statement", "missing_expression", "x = ", "", ":m()"],
    ["expression_list", "reserved_name", "for x in ", "and", ", y do end"],
    ["chunk", "unexpected_keyword", "", "end", ""],
    ["chunk", "unexpected_token", "", "+", ""],
    ["chunk", "unexpected_token", "", "~=", " 1"],
    ["chunk", "unexpected_token", "local x ", "<=", " 1"],
    ["chunk", "invalid_character", "", "@", ""],
    ["chunk", "invalid_character", "e", "@", ""],
    ["block", "invalid_character", "do a", "!", " x=1 end"],
    ["parenthesized_expression", "invalid_character", "(", "@", ""],
    ["table_constructor", "invalid_character", "{", "@", ""],
    ["attribute", "missing_name", "local a<@", "", ">"],
    ["arguments", "invalid_character", "f(", "@", ")"],
    ["expression_list", "invalid_character", "f(x,", "@", "y)"],
    ["field_list", "invalid_character", "return {x;", "@", "y}"],
    ["field_expression", "invalid_character", "return a", "@", ".b"],
    ["variable_list", "invalid_character", "a", "@", ",b=1"],
    ["table_field", "invalid_character", "return {a", "@", "=1}"],
    ["binary_expression", "invalid_character", "return a", "@", "+b"],
    ["variable_list", "invalid_assignment_target", "", "f()", "@=1"],
    ["expression_list", "invalid_character", "return true ", "$", " , x"],
    ["chunk", "invalid_character", "true ", "$", ""],
    ["long_string", "invalid_long_bracket_open", "return ", "[=", ""],
  ]) {
    const source = before + cause + after;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const issues = root
      .descendantsOfType("syntax_issue")
      .filter(
        (node) =>
          node.parent?.type === owner &&
          node.namedChild(0)?.namedChild(0)?.type === reason,
      );
    assert.equal(issues.length, 1, source);
    const [issue] = issues;
    assert.ok(
      issue.parent
        ?.childrenForFieldName("issue")
        .some((child) => child.id === issue.id),
      source,
    );
    for (const node of [
      issue,
      issue.namedChild(0),
      issue.namedChild(0)?.namedChild(0),
    ]) {
      assert.ok(node);
      assert.deepEqual(
        [node.startIndex, node.endIndex],
        [before.length, before.length + cause.length],
        source,
      );
    }
  }
});

test("an invalid character between the tokens of a construct adds only its own issue", () => {
  const parser = createParser();
  for (const [owner, before, after] of [
    ["generic_for_statement", "for ", " x in t do end"],
    ["name_list", "for x, ", " y in t do end"],
    ["name_list", "for x ", ", y in t do end"],
    ["numeric_for_statement", "for x ", " = 1, 2 do end"],
    ["parameters", "function f(", " a) end"],
    ["name_list", "function f(a ", ", b) end"],
    ["vararg_parameter", "function f(... ", " x) end"],
    ["label_statement", "::x ", "::"],
    ["function_name", "function t ", ".x() end"],
    ["function_name", "function t.x ", "() end"],
    ["function_declaration", "local ", " function f() end"],
    ["function_declaration", "local function f ", "() end"],
    ["function_expression", "x = function ", "() end"],
    ["function_expression", "x = {function ", "() end}"],
    ["function_call", "a:m ", "()"],
    ["attributed_name", "local x ", " <const> = 1"],
    ["attribute_name_list", "local ", " <const> x"],
    ["global_declaration", "global <const> ", " *"],
    ["table_field", "x = {[1] ", " = 2}"],
  ]) {
    const source = `${before}@${after}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((node) => [
          node.parent?.type,
          node.namedChild(0)?.namedChild(0)?.type,
          node.startIndex,
          node.endIndex,
        ]),
      [[owner, "invalid_character", before.length, before.length + 1]],
      source,
    );
  }
});

test("comments and invalid characters after a recovered name keep its recovery", () => {
  const parser = createParser();
  for (const { source, issues } of [
    {
      source: "x = {end $ = 1}",
      issues: [
        ["table_field", "reserved_name"],
        ["table_field", "invalid_character"],
      ],
    },
    {
      source: "x = {not --[[c]] $ = 1}",
      issues: [
        ["table_field", "reserved_name"],
        ["table_field", "invalid_character"],
      ],
    },
    {
      source: "local function --[[c]] $, y = 1",
      issues: [
        ["attributed_name", "reserved_name"],
        ["attributed_name", "invalid_character"],
      ],
    },
    {
      source: "x = and --[[c]], 1",
      issues: [["expression_list", "reserved_name"]],
    },
    {
      source: "x = and $, 1",
      issues: [
        ["expression_list", "reserved_name"],
        ["expression_list", "invalid_character"],
      ],
    },
    {
      source: "x = 1 + for --c",
      issues: [["binary_expression", "reserved_name"]],
    },
    {
      source: "x = 1 + for $",
      issues: [
        ["binary_expression", "reserved_name"],
        ["binary_expression", "invalid_character"],
      ],
    },
    {
      source: "function $ .b() end",
      issues: [
        ["function_name", "invalid_character"],
        ["function_name", "missing_name"],
      ],
    },
    {
      source: "function $ :b() end",
      issues: [
        ["function_name", "invalid_character"],
        ["function_name", "missing_name"],
      ],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((node) => [
          node.parent?.type,
          node.namedChild(0)?.namedChild(0)?.type,
        ]),
      issues,
      source,
    );
  }
});

test("spaces and comments cannot separate parts of a numeral or Unicode escape", () => {
  const parser = createParser();
  for (const source of [
    "return 0x 1",
    "return 0x--missing digits\n1",
    "return .--[[gap]]5",
    "return 1 .2",
    "return 1 e+2",
    "return 0x1p +2",
    "return 1E+--[[gap]]2",
    "return '\\u {41}'",
    "return '\\u{--[[gap]]41}'",
    "return '\\u{ 41}'",
    "return '\\u{41 }'",
  ]) {
    assert.ok(hasSyntaxProblem(parser.parse(source).rootNode), source);
  }
});

test("NUL and noninitial BOM remain in string and comment leaves at their original positions", () => {
  for (const [source, type, text] of [
    ["return 'a\0b'", "string_content", "a\0b"],
    ["return [=[\uFEFF\0]=]", "string_content", "\uFEFF\0"],
    ["--[=[a\0b]=]\nreturn 1", "comment_content", "a\0b"],
    ["--a\0b\nreturn 1", "short_comment", "--a\0b"],
  ]) {
    const root = createParser().parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const [leaf] = root.descendantsOfType(type);
    assert.equal(leaf.text, text);
    assert.equal(leaf.startIndex, source.indexOf(text));
    assert.equal(leaf.endIndex, leaf.startIndex + text.length);
  }
  for (const source of ["return\0 1", "return 1;\0", "return \uFEFF1"]) {
    assert.ok(hasSyntaxProblem(createParser().parse(source).rootNode), source);
  }
});

test("a do statement missing its end has a zero-width issue at EOF", () => {
  const parser = createParser();
  const issue = parser
    .parse("do x=1")
    .rootNode.namedChild(0)
    ?.childForFieldName("issue");
  assert.ok(issue);
  assert.deepEqual(
    [
      issue.type,
      issue.namedChild(0)?.type,
      issue.namedChild(0)?.namedChild(0)?.type,
      issue.startIndex,
      issue.endIndex,
    ],
    ["syntax_issue", "incomplete_syntax", "missing_end", 6, 6],
  );
  assert.ok(
    lua.nodeTypeInfo.some((node) => node.type === "syntax_issue" && node.named),
  );
});

test("published node types distinguish singular expression fields, repeated names and issues", () => {
  const fields = new Map();
  for (const node of lua.nodeTypeInfo) {
    if (!("fields" in node)) continue;
    for (const [name, field] of Object.entries(node.fields)) {
      const path = `${node.type}.${name}`;
      assert.equal(
        field.types.some((child) => child.type === "syntax_issue"),
        name === "issue",
        path,
      );
      fields.set(path, field);
    }
  }
  for (const [path, required, multiple, child] of [
    ["binary_expression.left", false, false, "identifier"],
    ["binary_expression.right", false, false, "binary_expression"],
    ["function_call.function", true, false, "field_expression"],
    ["function_name.table", false, true, "identifier"],
    ["binary_expression.issue", false, true, "syntax_issue"],
  ]) {
    const field = fields.get(path);
    assert.ok(field);
    assert.equal(field.required, required);
    assert.equal(field.multiple, multiple);
    assert.ok(field.types.some((type) => type.named && type.type === child));
  }
});
