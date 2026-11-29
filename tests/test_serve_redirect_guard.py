"""atlas/site/serve.py: a redirect target with a control character is refused (400), a normal one is sent as before."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'atlas' / 'site'))
import serve  # noqa: E402


class FakeHandler:
    """Records what _redirect sends; only the methods it calls."""

    def __init__(self):
        self.calls = []

    def send_response(self, code):
        self.calls.append(('response', code))

    def send_header(self, k, v):
        self.calls.append(('header', k, v))

    def end_headers(self):
        self.calls.append(('end',))

    def send_error(self, code):
        self.calls.append(('error', code))


class RedirectGuard(unittest.TestCase):
    def test_normal_target_is_redirected(self):
        h = FakeHandler()
        serve.H._redirect(h, '/atlas/', 301)
        self.assertIn(('response', 301), h.calls)
        self.assertIn(('header', 'Location', '/atlas/'), h.calls)
        self.assertNotIn(('error', 400), h.calls)

    def test_control_characters_are_refused(self):
        for bad in ('/a\r\nSet-Cookie: x=1', '/a\nb', '/a\rb', '/a\x00b', '/a\x7fb'):
            h = FakeHandler()
            self.assertIsNone(serve.H._redirect(h, bad, 302))
            self.assertEqual(h.calls, [('error', 400)], repr(bad))


if __name__ == '__main__':
    unittest.main()
