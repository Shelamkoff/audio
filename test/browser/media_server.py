"""Local deterministic WAV fixture with HTTP byte-range support."""
import re
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit


def serve_wav(encoded):
    """Serve the exact supplied WAV bytes without a dependency on external media."""
    return serve_audio(encoded, 'audio/wav', ('/voice.wav', '/second.wav'))


@contextmanager
def serve_audio(encoded, content_type, paths, *, document_body=None, http_version='HTTP/1.0', requests=None):
    """Serve a generated audio fixture with HTTP byte ranges and its correct MIME type."""
    if not isinstance(encoded, bytes) or not encoded:
        raise ValueError('Expected non-empty audio bytes')

    if http_version not in ('HTTP/1.0', 'HTTP/1.1'):
        raise ValueError('Unsupported HTTP fixture protocol')

    class Handler(BaseHTTPRequestHandler):
        protocol_version = http_version

        def log_message(self, *_):
            pass

        def do_GET(self):
            self.serve(send_body=True)

        def do_HEAD(self):
            self.serve(send_body=False)

        def serve(self, send_body):
            path = urlsplit(self.path).path
            if path == '/':
                body = document_body if document_body is not None else b'<!doctype html><meta charset="utf-8"><title>Audio fixture</title>'
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                if send_body:
                    self.wfile.write(body)
                return
            if path not in paths:
                self.send_error(404)
                return

            size = len(encoded)
            start, end = 0, size - 1
            requested = self.headers.get('Range') if send_body else None
            if requested is not None:
                match = re.fullmatch(r'bytes=(\d*)-(\d*)', requested)
                valid = bool(match and any(match.groups()))
                if valid:
                    left, right = match.groups()
                    if left:
                        start = int(left)
                        if right:
                            end = min(end, int(right))
                    else:
                        start = max(0, size - int(right))
                    valid = 0 <= start <= end < size
                if not valid:
                    self.send_response(416)
                    self.send_header('Content-Range', f'bytes */{size}')
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
            status = 206 if requested is not None else 200
            if requests is not None:
                requests.append({'method': self.command, 'path': path, 'range': requested,
                                 'status': status, 'start': start, 'end': end, 'size': size})
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(end - start + 1))
            self.send_header('Accept-Ranges', 'bytes')
            if requested is not None:
                self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(encoded[start:end + 1])
                except (BrokenPipeError, ConnectionResetError):
                    # A media seek or source change may abort an in-flight request.
                    pass

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f'http://127.0.0.1:{server.server_port}'
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
