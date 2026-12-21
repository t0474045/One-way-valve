"""單向閥 操作台：電腦版啟動器。
提供 App 同一份畫面（www/），並代為向 Yahoo 抓資料（瀏覽器不允許網頁直接跨網域連 Yahoo）。
只轉送到 Yahoo Finance 的兩個網域，其他網址一律拒絕。用法：python server.py
"""
import os, sys, threading, time, urllib.parse, urllib.request, webbrowser
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

HERE = os.path.dirname(os.path.abspath(__file__))
WWW = os.path.normpath(os.path.join(HERE, "..", "www"))
ALLOWED = ("query1.finance.yahoo.com", "query2.finance.yahoo.com")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Accept": "application/json"}
PORT = int(os.environ.get("NSPH_PORT", "8765"))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa: BLE001
    pass


def fetch(url):
    """可在測試時替換。"""
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=10) as r:
        return r.status, r.read()


class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=WWW, **k)

    def log_message(self, *a): pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store"); super().end_headers()

    def do_GET(self):
        if not self.path.startswith("/proxy?"):
            return super().do_GET()
        url = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get("u", [""])[0]
        host = urllib.parse.urlsplit(url).hostname or ""
        if not url.startswith("https://") or host not in ALLOWED:
            self.send_error(403, "only Yahoo Finance is allowed"); return
        try:
            code, body = fetch(url)
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read()
        except Exception as e:  # noqa: BLE001
            code, body = 502, str(e).encode("utf-8")
        self.send_response(code); self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)


def main():
    url = f"http://127.0.0.1:{PORT}/"
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    except OSError:
        print(f"埠 {PORT} 已被占用：程式可能已經在執行，直接開啟 {url}")
        if "--no-browser" not in sys.argv: webbrowser.open(url)
        return
    print(f"單向閥 操作台已啟動：{url}（關閉這個視窗即結束程式）")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
