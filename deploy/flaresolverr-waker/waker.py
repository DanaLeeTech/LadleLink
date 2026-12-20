#!/usr/bin/env python3
"""On-demand FlareSolverr listener for the helper container.

Listens on 0.0.0.0:8191 inside the container. While idle only this listener
runs. The first connection starts FlareSolverr on 127.0.0.1:8192 (via HOST
and PORT), waits until it accepts connections, then proxies TCP bytes in both
directions. After WAKER_IDLE_SECONDS with no active connections the child
process group is stopped and reaped.
"""

import os
import select
import signal
import socket
import socketserver
import subprocess
import sys
import threading
import time

DEFAULT_LISTEN_HOST = "0.0.0.0"
DEFAULT_LISTEN_PORT = 8191
DEFAULT_CHILD_PORT = 8192
DEFAULT_IDLE_SECONDS = 300.0
DEFAULT_READY_TIMEOUT_SECONDS = 60.0
DEFAULT_STOP_GRACE_SECONDS = 5.0
DEFAULT_CHILD_CMD = ["/usr/local/bin/python", "-u", "/app/flaresolverr.py"]


def _env_number(name, default, kind=float):
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return kind(raw)


class Waker:
    def __init__(
        self,
        listen_host=DEFAULT_LISTEN_HOST,
        listen_port=DEFAULT_LISTEN_PORT,
        child_port=DEFAULT_CHILD_PORT,
        child_cmd=None,
        idle_seconds=DEFAULT_IDLE_SECONDS,
        ready_timeout=DEFAULT_READY_TIMEOUT_SECONDS,
        stop_grace=DEFAULT_STOP_GRACE_SECONDS,
        log=None,
    ):
        self.listen_host = listen_host
        self.listen_port = int(listen_port)
        self.child_port = int(child_port)
        self.child_cmd = list(child_cmd) if child_cmd is not None else list(DEFAULT_CHILD_CMD)
        self.idle_seconds = float(idle_seconds)
        self.ready_timeout = float(ready_timeout)
        self.stop_grace = float(stop_grace)
        self._log_fn = log
        self._start_lock = threading.Lock()
        self._cond = threading.Condition()
        self._child = None
        self._active = 0
        self._last_activity = time.monotonic()
        self._stop_event = threading.Event()
        self._server = None
        self._threads = []
        self.port = None

    def log(self, message):
        line = f"[waker] {message}"
        if self._log_fn is not None:
            self._log_fn(line)
        else:
            print(line, flush=True)

    @property
    def stop_requested(self):
        return self._stop_event.is_set()

    def request_stop(self):
        self._stop_event.set()

    def start(self):
        self._server = _ProxyServer((self.listen_host, self.listen_port), self)
        self.port = self._server.server_address[1]
        self.log(
            f"listening on {self.listen_host}:{self.port} "
            f"(child 127.0.0.1:{self.child_port}, idle {self.idle_seconds:g}s)"
        )
        listener = threading.Thread(
            target=self._server.serve_forever,
            kwargs={"poll_interval": 0.2},
            daemon=True,
            name="waker-listener",
        )
        idle = threading.Thread(target=self._idle_loop, daemon=True, name="waker-idle")
        self._threads = [listener, idle]
        listener.start()
        idle.start()
        return self.port

    def stop(self):
        self._stop_event.set()
        server = self._server
        self._server = None
        if server is not None:
            try:
                server.shutdown()
            except Exception:
                pass
            try:
                server.server_close()
            except Exception:
                pass
        child = None
        with self._start_lock:
            with self._cond:
                child = self._child
                self._child = None
            if child is not None:
                self.log(f"stopping child pid={child.pid}")
                self._stop_child(child)
        deadline = time.monotonic() + 2.0
        with self._cond:
            while self._active > 0 and time.monotonic() < deadline:
                self._cond.wait(0.1)
        current = threading.current_thread()
        for thread in self._threads:
            if thread is not current:
                thread.join(timeout=1.0)

    def handle_client(self, client):
        with self._cond:
            self._active += 1
            self._last_activity = time.monotonic()
        try:
            child = self._ensure_child()
            if child is None:
                self._send_bad_gateway(client)
                return
            self._proxy(client)
        finally:
            with self._cond:
                self._active -= 1
                self._last_activity = time.monotonic()
                self._cond.notify_all()

    def _ensure_child(self):
        with self._start_lock:
            stale = None
            with self._cond:
                if self._child is not None:
                    if self._child.poll() is None:
                        return self._child
                    stale = self._child
                    self._child = None
            if stale is not None:
                self.log(f"child exited unexpectedly (exit code {stale.returncode}); restarting")
                self._stop_child(stale)
            if self._stop_event.is_set():
                return None
            return self._start_child()

    def _start_child(self):
        env = os.environ.copy()
        env["HOST"] = "127.0.0.1"
        env["PORT"] = str(self.child_port)
        started = time.monotonic()
        try:
            proc = subprocess.Popen(self.child_cmd, env=env, start_new_session=True)
        except Exception as exc:
            self.log(f"failed to start child: {exc}")
            return None
        self.log(f"starting FlareSolverr pid={proc.pid}")
        deadline = started + self.ready_timeout
        while not self._stop_event.is_set():
            code = proc.poll()
            if code is not None:
                self.log(f"child failed to start (exit code {code})")
                self._stop_child(proc)
                return None
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            if self._port_ready():
                elapsed = time.monotonic() - started
                self.log(f"child ready in {elapsed:.1f} s")
                with self._cond:
                    self._child = proc
                    self._last_activity = time.monotonic()
                    self._cond.notify_all()
                return proc
            time.sleep(min(0.1, remaining))
        if self._stop_event.is_set():
            self.log("stopping during child start")
        else:
            self.log(f"child failed to start within {self.ready_timeout:g}s")
        self._stop_child(proc)
        return None

    def _port_ready(self):
        try:
            with socket.create_connection(("127.0.0.1", self.child_port), timeout=0.2):
                return True
        except OSError:
            return False

    def _proxy(self, client):
        try:
            upstream = socket.create_connection(("127.0.0.1", self.child_port), timeout=5.0)
        except OSError as exc:
            self.log(f"could not connect to child: {exc}")
            self._send_bad_gateway(client)
            return
        readable = [client, upstream]
        client_done_at = None
        try:
            while readable and not self._stop_event.is_set():
                timeout = 0.5
                if client_done_at is not None:
                    remaining = 5.0 - (time.monotonic() - client_done_at)
                    if remaining <= 0:
                        break
                    timeout = min(timeout, remaining)
                try:
                    ready, _, exceptional = select.select(readable, [], readable, timeout)
                except (OSError, ValueError):
                    break
                if exceptional:
                    break
                upstream_closed = False
                for sock in ready:
                    peer = upstream if sock is client else client
                    try:
                        data = sock.recv(65536)
                    except OSError:
                        readable = []
                        break
                    if data:
                        try:
                            peer.sendall(data)
                        except OSError:
                            readable = []
                            break
                    elif sock is client:
                        readable.remove(client)
                        client_done_at = time.monotonic()
                        try:
                            upstream.shutdown(socket.SHUT_WR)
                        except OSError:
                            pass
                    else:
                        try:
                            client.shutdown(socket.SHUT_WR)
                        except OSError:
                            pass
                        upstream_closed = True
                        break
                if upstream_closed:
                    break
        finally:
            for sock in (client, upstream):
                try:
                    sock.close()
                except OSError:
                    pass
            with self._cond:
                child = self._child
            if child is not None and child.poll() is not None and not self._stop_event.is_set():
                self.log(f"child crashed during request (exit code {child.returncode})")

    def _send_bad_gateway(self, client):
        try:
            client.sendall(
                b"HTTP/1.1 502 Bad Gateway\r\n"
                b"Content-Type: text/plain\r\n"
                b"Content-Length: 0\r\n"
                b"Connection: close\r\n\r\n"
            )
        except OSError:
            pass

    def _idle_loop(self):
        interval = max(0.05, min(1.0, self.idle_seconds / 10.0)) if self.idle_seconds > 0 else 0.05
        while not self._stop_event.wait(interval):
            with self._cond:
                if self._active > 0 or self._child is None:
                    continue
                if time.monotonic() - self._last_activity < self.idle_seconds:
                    continue
            with self._start_lock:
                with self._cond:
                    if self._active > 0 or self._child is None:
                        continue
                    if time.monotonic() - self._last_activity < self.idle_seconds:
                        continue
                    child = self._child
                    self._child = None
                self.log(f"idle for {self.idle_seconds:g}s, stopping child pid={child.pid}")
                self._stop_child(child)
                self.log("child stopped")

    def _stop_child(self, proc):
        pgid = proc.pid
        self._signal_group(pgid, signal.SIGTERM)
        deadline = time.monotonic() + max(0.0, self.stop_grace)
        while time.monotonic() < deadline:
            proc.poll()
            if proc.returncode is not None and not self._group_exists(pgid):
                break
            time.sleep(0.05)
        if self._group_exists(pgid):
            self._signal_group(pgid, signal.SIGKILL)
            time.sleep(0.05)
        try:
            proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            self._signal_group(pgid, signal.SIGKILL)
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                pass

    @staticmethod
    def _signal_group(pgid, sig):
        try:
            os.killpg(pgid, sig)
        except ProcessLookupError:
            pass
        except PermissionError:
            pass

    @staticmethod
    def _group_exists(pgid):
        try:
            os.killpg(pgid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True


class _ProxyHandler(socketserver.BaseRequestHandler):
    def handle(self):
        self.server.waker.handle_client(self.request)


class _ProxyServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    block_on_close = False
    request_queue_size = 64

    def __init__(self, address, waker):
        self.waker = waker
        super().__init__(address, _ProxyHandler)


def waker_from_env():
    return Waker(
        listen_host=os.environ.get("WAKER_HOST", DEFAULT_LISTEN_HOST),
        listen_port=_env_number("WAKER_PORT", DEFAULT_LISTEN_PORT, int),
        child_port=_env_number("WAKER_CHILD_PORT", DEFAULT_CHILD_PORT, int),
        idle_seconds=_env_number("WAKER_IDLE_SECONDS", DEFAULT_IDLE_SECONDS),
        ready_timeout=_env_number("WAKER_READY_TIMEOUT_SECONDS", DEFAULT_READY_TIMEOUT_SECONDS),
        stop_grace=_env_number("WAKER_STOP_GRACE_SECONDS", DEFAULT_STOP_GRACE_SECONDS),
    )


def main(waker=None):
    waker = waker or waker_from_env()

    def handle_signal(signum, _frame):
        name = signal.Signals(signum).name
        waker.log(f"received {name}, shutting down")
        waker.request_stop()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)
    waker.start()
    while not waker.stop_requested:
        time.sleep(0.2)
    waker.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
