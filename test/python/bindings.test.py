import unittest
from importlib.resources import files
from types import CapsuleType

import tree_sitter_lua

from tree_sitter import Language, Parser, Query, QueryCursor


class BindingsTest(unittest.TestCase):
    def test_long_string_function_has_a_name_capture(self):
        capsule = tree_sitter_lua.language()
        self.assertIsInstance(capsule, CapsuleType)
        language = Language(capsule)
        self.assertEqual(language.name, "lua")
        source = b"function sample(s) return s:match [=[(%d+)]=] end"
        root = Parser(language).parse(source).root_node
        self.assertEqual(root.type, "chunk")
        self.assertEqual(root.text, source)
        self.assertFalse(root.has_error)
        package = files(tree_sitter_lua)
        self.assertTrue(package.joinpath("binding.pyi").is_file())
        self.assertTrue(package.joinpath("py.typed").is_file())
        query = Query(language, tree_sitter_lua.HIGHLIGHTS_QUERY)
        captures = QueryCursor(query).captures(root)
        self.assertEqual(
            [node.text for node in captures["function"]], [b"sample"]
        )
        self.assertEqual([node.text for node in captures["string"]], [b"(%d+)"])


if __name__ == "__main__":
    unittest.main()
