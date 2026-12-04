#!/usr/bin/env python3
"""Tiny stand-in for api.klipy.com so the extension can be exercised offline.

Serves:
  GET  /api/v1/<key>/gifs/trending
  GET  /api/v1/<key>/gifs/search?q=...
  POST /api/v1/<key>/gifs/share/<slug>
  GET  /media/<n>-<size>.gif|.jpg   (generated with Pillow on first start)

Usage: mock_klipy.py [--port 8765] [--key testkey] [--count 40]
Then point the extension at it:
  gsettings set org.gnome.shell.extensions.klipy-gifs api-base-url 'http://127.0.0.1:8765'
  gsettings set org.gnome.shell.extensions.klipy-gifs api-key 'testkey'
"""
import argparse
import base64
import colorsys
import io
import json
import math
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from PIL import Image, ImageDraw

SIZES = {"hd": 400, "md": 300, "sm": 220, "xs": 90}
MEDIA = {}  # (index, size, fmt) -> bytes
TITLES = ["Hello", "Thumbs up", "Facepalm", "Dancing cat", "Mind blown", "Slow clap",
          "Nope", "Yes!", "Popcorn", "Shrug", "High five", "Eye roll", "Party", "Sleepy",
          "Confused", "Deal with it", "Excited", "Wave", "Applause", "Sad"]


def colour(i, l=0.5):
    r, g, b = colorsys.hls_to_rgb((i * 0.137) % 1.0, l, 0.8)
    return int(r * 255), int(g * 255), int(b * 255)


def make_gif(i, px, frames=12):
    imgs = []
    for f in range(frames):
        img = Image.new("RGB", (px, px), colour(i, 0.25))
        d = ImageDraw.Draw(img)
        angle = 2 * math.pi * f / frames
        cx, cy = px / 2 + math.cos(angle) * px / 4, px / 2 + math.sin(angle) * px / 4
        r = px / 6
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=colour(i, 0.7))
        d.text((6, 4), f"#{i}", fill=(255, 255, 255))
        imgs.append(img)
    buf = io.BytesIO()
    imgs[0].save(buf, "GIF", save_all=True, append_images=imgs[1:], duration=80, loop=0)
    return buf.getvalue()


def make_jpg(i, px):
    img = Image.new("RGB", (px, px), colour(i, 0.25))
    d = ImageDraw.Draw(img)
    r = px / 6
    d.ellipse([px / 2 - r, px / 2 - r, px / 2 + r, px / 2 + r], fill=colour(i, 0.7))
    d.text((6, 4), f"#{i}", fill=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=80)
    return buf.getvalue()


def build_media(count):
    for i in range(count):
        for size, px in SIZES.items():
            MEDIA[(i, size, "gif")] = make_gif(i, px)
            MEDIA[(i, size, "jpg")] = make_jpg(i, px)
        blur = Image.new("RGB", (16, 16), colour(i, 0.25))
        buf = io.BytesIO()
        blur.save(buf, "JPEG", quality=30)
        MEDIA[(i, "blur", "jpg")] = buf.getvalue()


def item(i, base):
    file = {}
    for size, px in SIZES.items():
        file[size] = {
            fmt: {"url": f"{base}/media/{i}-{size}.{fmt}", "width": px, "height": px,
                  "size": len(MEDIA[(i, size, fmt)])}
            for fmt in ("gif", "jpg")
        }
    blur = base64.b64encode(MEDIA[(i, "blur", "jpg")]).decode()
    return {
        "id": 8000000000000000 + i,
        "slug": f"{TITLES[i % len(TITLES)].lower().replace(' ', '-').replace('!', '')}-{i}",
        "title": TITLES[i % len(TITLES)],
        "file": file,
        "tags": [],
        "type": "gif",
        "blur_preview": f"data:image/jpeg;base64,{blur}",
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "mock-klipy/0.1"

    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _base(self):
        return f"http://{self.headers.get('Host', '127.0.0.1')}"

    def do_GET(self):
        url = urlparse(self.path)
        parts = url.path.strip("/").split("/")
        q = parse_qs(url.query)

        if parts[0] == "media" and len(parts) == 2:
            name, _, fmt = parts[1].rpartition(".")
            idx, _, size = name.partition("-")
            data = MEDIA.get((int(idx), size, fmt)) if idx.isdigit() else None
            if data is None:
                return self._json(404, {"result": False, "message": "no such media"})
            self.send_response(200)
            self.send_header("Content-Type", "image/gif" if fmt == "gif" else "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        # /api/v1/<key>/gifs/<endpoint>
        if len(parts) < 5 or parts[:2] != ["api", "v1"] or parts[3] != "gifs":
            return self._json(404, {"result": False, "message": "not found"})
        if parts[2] != self.server.api_key:
            return self._json(401, {"result": False, "message": "invalid app key"})

        endpoint = parts[4]
        page = max(1, int(q.get("page", ["1"])[0]))
        per_page = max(1, min(50, int(q.get("per_page", ["24"])[0])))
        count = self.server.count

        if endpoint == "search":
            query = q.get("q", [""])[0].strip().lower()
            indices = [i for i in range(count) if query and query in TITLES[i % len(TITLES)].lower()]
            if query == "everything":
                indices = list(range(count))
        elif endpoint == "trending":
            indices = list(range(count))
        else:
            return self._json(404, {"result": False, "message": f"unknown endpoint {endpoint}"})

        start = (page - 1) * per_page
        chunk = indices[start:start + per_page]
        base = self._base()
        self._json(200, {
            "result": True,
            "data": {
                "data": [item(i, base) for i in chunk],
                "current_page": page,
                "per_page": per_page,
                "has_next": start + per_page < len(indices),
            },
        })

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        sys.stderr.write(f"[mock-klipy] POST {self.path} body={body.decode(errors='replace')}\n")
        self._json(200, {"result": True})

    def log_message(self, fmt, *args):
        sys.stderr.write(f"[mock-klipy] {fmt % args}\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--key", default="testkey")
    ap.add_argument("--count", type=int, default=40)
    args = ap.parse_args()
    build_media(args.count)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    srv.api_key = args.key
    srv.count = args.count
    sys.stderr.write(f"[mock-klipy] serving {args.count} fake GIFs on http://127.0.0.1:{args.port} (key={args.key})\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
