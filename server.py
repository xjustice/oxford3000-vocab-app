#!/usr/bin/env python3
"""
Lightweight local static server for Oxford 3000 Vocab Studio.
Serves index.html, data/oxford3000.json, and audio/us/*.mp3 with clean MIME types.
"""

import argparse
import http.server
import os
import socketserver
from pathlib import Path

ROOT = Path(__file__).resolve().parent


class VocabHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        # Allow local audio playback and prevent stale cache during development
        if self.path.endswith(".mp3"):
            self.send_header("Cache-Control", "public, max-age=86400")
        else:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format, *args):
        # Quiet clean logging
        pass


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


def main():
    parser = argparse.ArgumentParser(description="Run Oxford 3000 Vocab Studio server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    args = parser.parse_args()

    os.chdir(ROOT)
    with ReusableTCPServer((args.host, args.port), VocabHTTPRequestHandler) as httpd:
        print(f"Oxford 3000 Vocab Studio running at http://{args.host}:{args.port}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nServer stopped.")


if __name__ == "__main__":
    main()
