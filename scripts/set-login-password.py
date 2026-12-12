#!/usr/bin/env python3
"""Set the preview's podcast password through stdin, using Python 3.9 stdlib."""

import base64
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unicodedata


ITERATIONS = 210_000
MAX_PASSWORD_LENGTH = 256
MAX_LINE_BYTES = MAX_PASSWORD_LENGTH * 4 + 2  # UTF-8 and optional CRLF


def write_login(password):
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS, 32)
    record = {
        "user": "podcast",
        "alg": "pbkdf2-sha256",
        "iterations": ITERATIONS,
        "salt": base64.b64encode(salt).decode("ascii"),
        "hash": base64.b64encode(digest).decode("ascii"),
    }

    directory = Path.home()
    for part in (".config", "jcv", "portfolio-dashboard"):
        directory /= part
        directory.mkdir(mode=0o700, exist_ok=True)

    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as file:
            temporary = Path(file.name)
            os.fchmod(file.fileno(), 0o600)
            json.dump(record, file, separators=(",", ":"))
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, directory / "login-podcast.json")
        temporary = None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def fail(reason):
    print(reason, file=sys.stderr)
    return 1


def main(argv):
    if argv not in ([], ["--user", "podcast"]):
        return fail("Usage: set-login-password.py [--user podcast]")

    try:
        raw = sys.stdin.buffer.readline(MAX_LINE_BYTES + 1)
    except OSError:
        return fail("Could not read password from stdin.")
    if len(raw) > MAX_LINE_BYTES:
        return fail("Password must have at most 256 characters.")
    try:
        line = raw.decode("utf-8")
    except UnicodeError:
        return fail("Password must be valid UTF-8.")

    password = line.removesuffix("\r\n") if line.endswith("\r\n") else line.removesuffix("\n")
    if len(password) < 4:
        return fail("Password must have at least 4 characters.")
    if len(password) > MAX_PASSWORD_LENGTH:
        return fail("Password must have at most 256 characters.")
    if any(unicodedata.category(character) == "Cc" for character in password):
        return fail("Password contains a control character.")

    try:
        write_login(password)
    except Exception:
        # Never report exception details that could include sensitive input or paths.
        return fail("Could not save the podcast login file.")
    print("OK", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
