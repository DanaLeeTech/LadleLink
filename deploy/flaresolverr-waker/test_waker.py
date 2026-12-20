import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import waker  # noqa: E402

FAKE_CHILD_SOURCE = r'''
import os
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

spawn_log, grandchild_file, mode, marker = sys.argv[1:5]
with open(spawn_log, "a", encoding="utf-8") as fh:
    fh.write(str(os.getpid()) + "\n")

if grandchild_file != "-":
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(300)"])
    Path(grandchild_file).write_text(str(child.pid), encoding="utf-8")

if mode == "slow":
    time.sleep(0.4)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if mode == "crash-once" and not Path(marker).exists():
            Path(marker).write_text("crashed", encoding="utf-8")
            os._exit(7)
        if self.path == "/large":
            body = b"x" * 300000
        elif self.path == "/slow":
            time.sleep(0.8)
            body = b"slow"
        else:
            body = b"ok"
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Server(ThreadingHTTPServer):
    allow_reuse_address = True


server = Server((os.environ["HOST"], int(os.environ["PORT"])), Handler)
server.serve_forever()
'''


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def process_alive(pid):
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return False
    try:
        state = stat.rsplit(")", 1)[1].split()[0]
    except (IndexError, ValueError):
        return False
    return state not in ("Z", "X")


def wait_until(predicate, timeout=5.0, interval=0.05):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def read_http_response(sock):
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = sock.recv(65536)
        if not chunk:
            break
        buf += chunk
    if b"\r\n\r\n" not in buf:
        return buf.decode("utf-8", "replace"), b"", b""
    head, rest = buf.split(b"\r\n\r\n", 1)
    lines = head.decode("utf-8", "replace").split("\r\n")
    length = 0
    for line in lines[1:]:
        if line.lower().startswith("content-length:"):
            length = int(line.split(":", 1)[1].strip())
    while len(rest) < length:
        chunk = sock.recv(65536)
        if not chunk:
            break
        rest += chunk
    return lines[0], rest[:length], rest[length:]


def http_get(port, path="/", timeout=5.0):
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as sock:
        sock.sendall(
            f"GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n".encode()
        )
        status, body, _ = read_http_response(sock)
        return status, body


class WakerTest(unittest.TestCase):
    def write_fake_child(self, tmp):
        script = Path(tmp) / "fake_child.py"
        script.write_text(FAKE_CHILD_SOURCE, encoding="utf-8")
        return script

    def start_waker(self, tmp, mode="normal", idle_seconds=30.0, with_grandchild=False):
        script = self.write_fake_child(tmp)
        spawn_log = str(Path(tmp) / "spawn.log")
        grandchild_file = str(Path(tmp) / "grandchild.pid") if with_grandchild else "-"
        marker = str(Path(tmp) / "marker")
        logs = []
        listen_port = free_port()
        child_port = free_port()
        w = waker.Waker(
            listen_host="127.0.0.1",
            listen_port=listen_port,
            child_port=child_port,
            child_cmd=[
                sys.executable,
                "-u",
                str(script),
                spawn_log,
                grandchild_file,
                mode,
                marker,
            ],
            idle_seconds=idle_seconds,
            ready_timeout=5.0,
            stop_grace=0.5,
            log=logs.append,
        )
        w.start()
        return w, listen_port, child_port, spawn_log, grandchild_file, logs

    @staticmethod
    def spawn_count(spawn_log):
        path = Path(spawn_log)
        if not path.exists():
            return 0
        return len([line for line in path.read_text(encoding="utf-8").splitlines() if line.strip()])

    def test_idle_listener_only_then_proxies_keepalive_and_large_response(self):
        with tempfile.TemporaryDirectory() as tmp:
            w, listen_port, child_port, spawn_log, _, logs = self.start_waker(tmp)
            try:
                self.assertEqual(self.spawn_count(spawn_log), 0)
                with self.assertRaises(OSError):
                    socket.create_connection(("127.0.0.1", child_port), timeout=0.2)
                with socket.create_connection(("127.0.0.1", listen_port), timeout=5) as sock:
                    sock.sendall(
                        b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n"
                    )
                    status, body, extra = read_http_response(sock)
                    self.assertEqual(status, "HTTP/1.1 200 OK")
                    self.assertEqual(body, b"ok")
                    self.assertEqual(extra, b"")
                    sock.sendall(
                        b"GET /large HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
                    )
                    status, body, _ = read_http_response(sock)
                    self.assertEqual(status, "HTTP/1.1 200 OK")
                    self.assertEqual(body, b"x" * 300000)
                self.assertEqual(self.spawn_count(spawn_log), 1)
                self.assertTrue(any("starting FlareSolverr" in line for line in logs))
                self.assertTrue(any("child ready in" in line for line in logs))
            finally:
                w.stop()

    def test_concurrent_first_connections_start_only_one_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            w, listen_port, _, spawn_log, _, logs = self.start_waker(tmp, mode="slow")
            try:
                results = []
                errors = []
                lock = threading.Lock()

                def fetch():
                    try:
                        status, body = http_get(listen_port)
                        with lock:
                            results.append((status, body))
                    except Exception as exc:
                        with lock:
                            errors.append(exc)

                threads = [threading.Thread(target=fetch) for _ in range(6)]
                for thread in threads:
                    thread.start()
                for thread in threads:
                    thread.join(timeout=10)
                self.assertEqual(errors, [])
                self.assertEqual(len(results), 6)
                for status, body in results:
                    self.assertEqual(status, "HTTP/1.1 200 OK")
                    self.assertEqual(body, b"ok")
                self.assertEqual(self.spawn_count(spawn_log), 1)
                self.assertEqual(
                    sum("starting FlareSolverr" in line for line in logs),
                    1,
                )
            finally:
                w.stop()

    def test_idle_timeout_kills_child_process_group_and_later_request_restarts(self):
        with tempfile.TemporaryDirectory() as tmp:
            w, listen_port, _, spawn_log, grandchild_file, logs = self.start_waker(
                tmp, idle_seconds=0.4, with_grandchild=True
            )
            try:
                status, body = http_get(listen_port)
                self.assertEqual(status, "HTTP/1.1 200 OK")
                self.assertEqual(body, b"ok")
                child_pid = int(Path(spawn_log).read_text(encoding="utf-8").splitlines()[0])
                grandchild_pid = int(Path(grandchild_file).read_text(encoding="utf-8"))
                self.assertTrue(process_alive(child_pid))
                self.assertTrue(process_alive(grandchild_pid))

                self.assertTrue(
                    wait_until(
                        lambda: not process_alive(child_pid)
                        and not process_alive(grandchild_pid)
                        and any("child stopped" in line for line in logs),
                        timeout=5.0,
                    ),
                    "idle timer did not kill the child process group",
                )
                self.assertTrue(any("idle for 0.4s" in line for line in logs))

                status, body = http_get(listen_port)
                self.assertEqual(status, "HTTP/1.1 200 OK")
                self.assertEqual(body, b"ok")
                self.assertEqual(self.spawn_count(spawn_log), 2)
            finally:
                w.stop()

    def test_in_progress_request_is_not_cut_off_by_idle_timer(self):
        with tempfile.TemporaryDirectory() as tmp:
            w, listen_port, _, spawn_log, _, logs = self.start_waker(
                tmp, idle_seconds=0.2
            )
            try:
                result = {}

                def fetch_slow():
                    try:
                        result["response"] = http_get(listen_port, "/slow", timeout=5.0)
                    except Exception as exc:
                        result["error"] = exc

                thread = threading.Thread(target=fetch_slow)
                thread.start()
                self.assertTrue(
                    wait_until(lambda: self.spawn_count(spawn_log) == 1, timeout=3.0)
                )
                child_pid = int(
                    Path(spawn_log).read_text(encoding="utf-8").splitlines()[0]
                )
                time.sleep(0.5)
                self.assertTrue(process_alive(child_pid))
                self.assertFalse(any("idle for" in line for line in logs))
                thread.join(timeout=5.0)
                self.assertFalse(thread.is_alive())
                self.assertNotIn("error", result)
                self.assertEqual(result.get("response"), ("HTTP/1.1 200 OK", b"slow"))

                self.assertTrue(
                    wait_until(
                        lambda: not process_alive(child_pid)
                        and any("child stopped" in line for line in logs),
                        timeout=5.0,
                    )
                )
            finally:
                w.stop()

    def test_idle_seconds_env_configuration(self):
        old = os.environ.copy()
        try:
            os.environ.update(
                {
                    "WAKER_IDLE_SECONDS": "12",
                    "WAKER_PORT": "9001",
                    "WAKER_CHILD_PORT": "9002",
                }
            )
            w = waker.waker_from_env()
            self.assertEqual(w.idle_seconds, 12.0)
            self.assertEqual(w.listen_port, 9001)
            self.assertEqual(w.child_port, 9002)
        finally:
            os.environ.clear()
            os.environ.update(old)

    def test_child_crash_returns_error_and_next_request_restarts(self):
        with tempfile.TemporaryDirectory() as tmp:
            w, listen_port, _, spawn_log, _, logs = self.start_waker(tmp, mode="crash-once")
            try:
                status, body = http_get(listen_port)
                self.assertNotIn("200 OK", status)
                self.assertNotEqual(body, b"ok")
                child_pid = int(Path(spawn_log).read_text(encoding="utf-8").splitlines()[0])
                self.assertTrue(wait_until(lambda: not process_alive(child_pid), timeout=3.0))

                status, body = http_get(listen_port)
                self.assertEqual(status, "HTTP/1.1 200 OK")
                self.assertEqual(body, b"ok")
                self.assertEqual(self.spawn_count(spawn_log), 2)
                self.assertTrue(
                    any(
                        "crashed" in line or "exited unexpectedly" in line
                        for line in logs
                    )
                )
            finally:
                w.stop()

    def test_startup_timeout_returns_502_and_kills_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            pid_file = str(Path(tmp) / "child.pid")
            script = (
                "import os, time; "
                f"open({pid_file!r}, 'w').write(str(os.getpid())); "
                "time.sleep(60)"
            )
            logs = []
            listen_port = free_port()
            w = waker.Waker(
                listen_host="127.0.0.1",
                listen_port=listen_port,
                child_port=free_port(),
                child_cmd=[sys.executable, "-u", "-c", script],
                idle_seconds=30.0,
                ready_timeout=0.4,
                stop_grace=0.3,
                log=logs.append,
            )
            w.start()
            try:
                started = time.monotonic()
                status, _ = http_get(listen_port, timeout=5.0)
                elapsed = time.monotonic() - started
                self.assertTrue(status.startswith("HTTP/1.1 502"))
                self.assertGreaterEqual(elapsed, 0.3)
                self.assertTrue(
                    any("child failed to start within" in line for line in logs), logs
                )
                child_pid = int(Path(pid_file).read_text(encoding="utf-8"))
                self.assertTrue(
                    wait_until(lambda: not process_alive(child_pid), timeout=3.0)
                )
            finally:
                w.stop()

    def test_failed_start_returns_502_and_next_request_tries_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            logs = []
            listen_port = free_port()
            child_port = free_port()
            w = waker.Waker(
                listen_host="127.0.0.1",
                listen_port=listen_port,
                child_port=child_port,
                child_cmd=[sys.executable, "-c", "import sys; sys.exit(3)"],
                idle_seconds=30.0,
                ready_timeout=2.0,
                stop_grace=0.5,
                log=logs.append,
            )
            w.start()
            try:
                status, _ = http_get(listen_port)
                self.assertTrue(status.startswith("HTTP/1.1 502"))
                status, _ = http_get(listen_port)
                self.assertTrue(status.startswith("HTTP/1.1 502"))
                self.assertGreaterEqual(
                    sum("child failed to start" in line for line in logs),
                    2,
                )
            finally:
                w.stop()

    def test_sigterm_and_sigint_stop_child_tree(self):
        for sig in (signal.SIGTERM, signal.SIGINT):
            with self.subTest(signal=sig.name), tempfile.TemporaryDirectory() as tmp:
                script = self.write_fake_child(tmp)
                spawn_log = str(Path(tmp) / "spawn.log")
                grandchild_file = str(Path(tmp) / "grandchild.pid")
                marker = str(Path(tmp) / "marker")
                listen_port = free_port()
                child_port = free_port()
                child_cmd = [
                    sys.executable,
                    "-u",
                    str(script),
                    spawn_log,
                    grandchild_file,
                    "normal",
                    marker,
                ]
                runner = Path(tmp) / "run_waker.py"
                runner.write_text(
                    "import sys\n"
                    f"sys.path.insert(0, {json.dumps(str(HERE))})\n"
                    "import waker\n"
                    "w = waker.Waker(\n"
                    '    listen_host="127.0.0.1",\n'
                    f"    listen_port={listen_port},\n"
                    f"    child_port={child_port},\n"
                    f"    child_cmd={json.dumps(child_cmd)},\n"
                    "    idle_seconds=30.0,\n"
                    "    ready_timeout=5.0,\n"
                    "    stop_grace=0.5,\n"
                    ")\n"
                    "sys.exit(waker.main(w))\n",
                    encoding="utf-8",
                )
                proc = subprocess.Popen(
                    [sys.executable, "-u", str(runner)],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                )
                try:
                    self.assertTrue(
                        wait_until(
                            lambda: _port_accepts(listen_port),
                            timeout=5.0,
                        )
                    )
                    status, body = http_get(listen_port)
                    self.assertEqual(status, "HTTP/1.1 200 OK")
                    self.assertEqual(body, b"ok")
                    child_pid = int(
                        Path(spawn_log).read_text(encoding="utf-8").splitlines()[0]
                    )
                    grandchild_pid = int(Path(grandchild_file).read_text(encoding="utf-8"))
                    self.assertTrue(process_alive(child_pid))
                    self.assertTrue(process_alive(grandchild_pid))

                    proc.send_signal(sig)
                    output, _ = proc.communicate(timeout=5)
                    self.assertEqual(proc.returncode, 0, output)
                    self.assertIn(f"received {sig.name}", output)
                    self.assertTrue(
                        wait_until(
                            lambda: not process_alive(child_pid)
                            and not process_alive(grandchild_pid),
                            timeout=3.0,
                        ),
                        output,
                    )
                finally:
                    if proc.poll() is None:
                        proc.kill()
                        proc.wait(timeout=5)


def _port_accepts(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.2):
            return True
    except OSError:
        return False


if __name__ == "__main__":
    unittest.main()
