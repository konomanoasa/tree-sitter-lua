import unittest
from importlib.resources import files
from types import CapsuleType

import tree_sitter_lua as grammar

from tree_sitter import Language, Parser, Point, Query, QueryCursor, Range


class BindingsTest(unittest.TestCase):
    def test_long_string_function_has_a_name_capture(self):
        capsule = grammar.language()
        self.assertIsInstance(capsule, CapsuleType)
        language = Language(capsule)
        self.assertEqual(language.name, "lua")
        source = b"function sample() return [=[text]=] end"
        root = Parser(language).parse(source).root_node
        self.assertEqual(root.type, "chunk")
        self.assertEqual(root.text, source)
        self.assertFalse(root.has_error)
        query = Query(language, grammar.HIGHLIGHTS_QUERY)
        names = QueryCursor(query).captures(root)["function"]
        self.assertEqual([node.text for node in names], [b"sample"])

    def test_package_contains_python_type_files(self):
        package = files(grammar)
        for filename in ("binding.pyi", "py.typed"):
            with self.subTest(filename=filename):
                self.assertTrue(package.joinpath(filename).is_file())

    def test_truncated_utf8_and_a_real_replacement_character_after_edits(self):
        language = Language(grammar.language())
        parser = Parser(language)
        query = Query(
            language,
            "(short_string issue: (syntax_issue (invalid_syntax (invalid_encoding))) @bad)",
        )
        prefix = b"\xef\xbb\xbfreturn '"
        source = prefix + b"\xef\xbf\xbd'"
        start = len(prefix)
        tree = parser.parse(source)
        for old, new, invalid in [
            (b"\xef\xbf\xbd", b"\xe9\x9b", True),
            (b"\xe9\x9b", b"\xe9\x9b\xaa", False),
            (b"\xe9\x9b\xaa", b"\x00", False),
        ]:
            end = start + len(new)
            tree.edit(
                start,
                start + len(old),
                end,
                Point(0, start),
                Point(0, start + len(old)),
                Point(0, end),
            )
            source = prefix + new + b"'"
            tree = parser.parse(source, tree)
            fresh = parser.parse(source)
            for root in [tree.root_node, fresh.root_node]:
                self.assertFalse(root.has_error)
                issues = QueryCursor(query).captures(root).get("bad", [])
                self.assertEqual(
                    [n.byte_range for n in issues],
                    [(start, end)] if invalid else [],
                )
            self.assertEqual(str(tree.root_node), str(fresh.root_node))

    def test_invalid_bytes_in_code_preserve_the_owner_and_real_delimiters_after_edits(
        self,
    ):
        language = Language(grammar.language())
        parser = Parser(language)
        query = Query(language, "(_ issue: (syntax_issue (_) @outcome)) @owner")
        for before, original, after, owner, missing in [
            (b"f(", b"", b") x=1", "arguments", []),
            (b"local a<", b"const", b"> x=1", "attribute", ["missing_name"]),
            (b"a", b"", b"=1", "variable_list", []),
        ]:
            start = len(before)
            tree = parser.parse(before + original + after)
            current = original
            for new in [b"\xff\xfe", original]:
                end = start + len(new)
                tree.edit(
                    start,
                    start + len(current),
                    end,
                    Point(0, start),
                    Point(0, start + len(current)),
                    Point(0, end),
                )
                source = before + new + after
                tree = parser.parse(source, tree)
                current = new
                fresh = parser.parse(source)
                self.assertEqual(str(tree.root_node), str(fresh.root_node))
                expected = (
                    [(owner, "invalid_encoding", (start, end))]
                    + [(owner, reason, (end, end)) for reason in missing]
                    if new != original
                    else []
                )
                for root in [tree.root_node, fresh.root_node]:
                    self.assertFalse(root.has_error, source)
                    actual = [
                        (nodes["owner"][0].type, reason.type, reason.byte_range)
                        for _, nodes in QueryCursor(query).matches(root)
                        for reason in nodes["outcome"][0].named_children
                    ]
                    self.assertEqual(actual, expected, source)

    def test_bad_bytes_before_a_comma_belong_to_the_assignment_targets(self):
        parser = Parser(Language(grammar.language()))
        source = b"f() \xff\xfe --[[gap]] ,"
        root = parser.parse(source).root_node
        self.assertFalse(root.has_error)
        (assignment,) = root.named_children
        self.assertEqual(assignment.type, "assignment_statement")
        targets = assignment.child_by_field_name("variables")
        assert targets is not None
        self.assertEqual(
            [
                (reason.type, reason.byte_range)
                for issue in targets.children_by_field_name("issue")
                for reason in issue.named_children[0].named_children
            ],
            [
                ("invalid_assignment_target", (0, 3)),
                ("invalid_encoding", (4, 6)),
                ("missing_assignment_target", (len(source), len(source))),
            ],
        )

    def test_undecodable_escape_preserves_its_prefix_across_repairs(self):
        language = Language(grammar.language())
        parser = Parser(language)
        escapes = Query(language, "(escape_sequence) @escape")
        for prefix, prefix_type, repair in [
            (b"\\", "\\", b"n"),
            (b"\\u", "escape_prefix", b"{41}"),
            (b"\\x", "escape_prefix", b"41"),
            (b"\\xA", "escape_prefix", b"0"),
        ]:
            before = b"return 'a" + prefix
            after = b"b'"
            start = len(before)
            invalid = b"\xff\xfe"
            current = repair
            tree = parser.parse(before + current + after)
            for new in [invalid, repair]:
                end = start + len(new)
                tree.edit(
                    start,
                    start + len(current),
                    end,
                    Point(0, start),
                    Point(0, start + len(current)),
                    Point(0, end),
                )
                source = before + new + after
                tree = parser.parse(source, tree)
                fresh = parser.parse(source)
                for root in [tree.root_node, fresh.root_node]:
                    self.assertFalse(root.has_error, source)
                    (escape,) = QueryCursor(escapes).captures(root)["escape"]
                    self.assertEqual(
                        escape.byte_range, (start - len(prefix), end)
                    )
                    if new == invalid:
                        leaf, issue = escape.children
                        self.assertEqual(leaf.type, prefix_type)
                        self.assertEqual(leaf.is_named, prefix_type != "\\")
                        self.assertEqual(leaf.child_count, 0)
                        self.assertEqual(
                            leaf.byte_range, (escape.start_byte, start)
                        )
                        self.assertEqual(
                            escape.child_by_field_name("issue"), issue
                        )
                        (outcome,) = issue.named_children
                        (reason,) = outcome.named_children
                        self.assertEqual(reason.type, "invalid_encoding")
                        self.assertEqual(reason.byte_range, (start, end))
                    elif prefix == b"\\u":
                        self.assertEqual(
                            [node.type for node in escape.children],
                            ["\\u", "{", "code_point", "}"],
                        )
                    else:
                        self.assertEqual(escape.child_count, 0)
                self.assertEqual(str(tree.root_node), str(fresh.root_node))
                current = new

    def test_missing_end_uses_the_last_included_byte_boundary(self):
        parser = Parser(Language(grammar.language()))
        source = b"__do IGN x=1__"
        parser.included_ranges = [
            Range(Point(0, 2), Point(0, 5), 2, 5),
            Range(Point(0, 9), Point(0, 12), 9, 12),
        ]
        tree = parser.parse(source)
        statement = tree.root_node.named_children[0]
        self.assertEqual(statement.type, "do_statement")
        (issue,) = statement.children_by_field_name("issue")
        self.assertEqual(issue.type, "syntax_issue")
        self.assertEqual(issue.byte_range, (12, 12))
        (outcome,) = issue.named_children
        self.assertEqual(outcome.type, "incomplete_syntax")
        self.assertEqual(outcome.named_children[0].type, "missing_end")

        tree.edit(12, 12, 16, Point(0, 12), Point(0, 12), Point(0, 16))
        parser.included_ranges = [
            parser.included_ranges[0],
            Range(Point(0, 9), Point(0, 16), 9, 16),
        ]
        repaired = source[:12] + b" end" + source[12:]
        edited = parser.parse(repaired, tree).root_node
        self.assertEqual(str(edited), str(parser.parse(repaired).root_node))
        self.assertEqual(
            edited.named_children[0].children_by_field_name("issue"), []
        )
        self.assertEqual(edited.end_byte, 16)


if __name__ == "__main__":
    unittest.main()
