"""Check the rehearsal page and argument boundary without opening a browser."""

import os
import subprocess
import sys
import uuid
from html.parser import HTMLParser
from pathlib import Path


class Form(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, sorted(attrs)))


def main(binary):
    marker = str(uuid.uuid4())
    env = {"PATH": "/usr/bin:/bin", "OMO_ROUTINE_API_KEY": marker}

    def invoke(*args):
        result = subprocess.run(
            [binary, *args], env=env, capture_output=True, timeout=10, text=True
        )
        if marker in result.stdout + result.stderr:
            raise RuntimeError("Unexpected environment or argument disclosure")
        return result

    page = invoke("--fixture")
    if page.returncode or page.stderr:
        raise RuntimeError("Fixture generation failed")
    parser = Form()
    parser.feed(page.stdout)
    parser.close()
    policy = "default-src 'none'; base-uri 'none'; form-action 'none'"
    if parser.tags != [
        ("meta", [("charset", "utf-8")]),
        ("meta", [("content", policy), ("http-equiv", "Content-Security-Policy")]),
        ("title", []),
        ("h1", []),
        ("p", []),
        ("dialog", [("open", None)]),
        ("form", [("method", "dialog")]),
        ("label", []),
        ("input", [("autocomplete", "username"), ("required", None)]),
        ("label", []),
        ("input", [("autocomplete", "current-password"), ("required", None), ("type", "password")]),
        ("button", []),
    ]:
        raise RuntimeError("Unexpected rehearsal form or submission channel")
    print("PASS empty unnamed fields, dialog only, no script, network resource or form action")
    for args in [
        ["--fixture", marker], ["https://signin.invalid/login"], ["--profile", marker],
        ["--debug"], ["--autofill"], ["--allow", marker],
    ]:
        result = invoke(*args)
        if result.returncode != 64 or result.stdout or result.stderr:
            raise RuntimeError("Unexpected argument accepted or echoed")
    print("PASS unknown arguments rejected silently and canary absent from output")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
