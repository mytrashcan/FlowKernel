"""Read the installed file on every probe, accepting only the baseline."""
import hashlib
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


class Probe(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/health':
            return self.send_error(404)
        with Path('/pilot/worker').open('rb') as artifact:
            digest = hashlib.file_digest(artifact, 'sha256').hexdigest()
        status = 200 if digest == os.environ['BASELINE'] else 503
        print(status, digest, flush=True)
        self.send_response(status)
        self.send_header('X-FlowKernel-SHA256', digest)
        self.end_headers()


server = HTTPServer(('127.0.0.1', 8181), Probe)
print('Ready', flush=True)
server.serve_forever()
