"""probe.py against fake servers on 127.0.0.1: what it recognizes, from the first bytes each protocol answers."""

import socket
import sys
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from probe import probe_tcp, web_tech  # noqa: E402


def serve(answer):
    """A one-port server: answer(first bytes received or b'') -> bytes to send back (b'' says nothing)."""
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(8)

    def loop():
        while True:
            try:
                conn, _ = srv.accept()
            except OSError:
                return
            with conn:
                greeting = answer(None)
                if greeting:
                    conn.sendall(greeting)
                conn.settimeout(2)
                try:
                    data = conn.recv(512)
                except OSError:
                    continue
                reply = answer(data)
                if reply:
                    conn.sendall(reply)

    threading.Thread(target=loop, daemon=True).start()
    return srv, ("127.0.0.1", srv.getsockname()[1])


class Tcp(unittest.TestCase):
    def check(self, answer, kind="tcp"):
        srv, address = serve(answer)
        try:
            return probe_tcp(address, "svc.lan", address[1], kind)
        finally:
            srv.close()

    def test_postgres(self):
        got = self.check(lambda d: b"N" if d and d.startswith(bytes.fromhex("00000008")) else b"")
        self.assertEqual((got["ok"], got["tech"]), (True, "postgresql"))

    def test_mqtt(self):
        got = self.check(lambda d: b"\x20\x02\x00\x00" if d and d[:1] == b"\x10" else b"")
        self.assertEqual(got["tech"], "mqtt")

    def test_redis(self):
        got = self.check(lambda d: b"-NOAUTH Authentication required.\r\n" if d == b"PING\r\n" else b"")
        self.assertEqual(got["tech"], "redis")

    def test_ssh_speaks_first(self):
        got = self.check(lambda d: b"SSH-2.0-OpenSSH_9.6\r\n" if d is None else b"", kind="ssh")
        self.assertTrue(got["ok"])
        self.assertIn("OpenSSH_9.6", got["detail"])

    def test_mysql_speaks_first_and_is_flagged(self):
        greeting = b"\x4a\x00\x00\x00\x0a8.0.36\x00" + b"\x00" * 40
        got = self.check(lambda d: greeting if d is None else b"")
        self.assertEqual(got["tech"], "mysql")
        self.assertIn("warning", got)

    def test_unknown(self):
        got = self.check(lambda d: b"")
        self.assertEqual((got["ok"], got["tech"]), (True, None))


class Web(unittest.TestCase):
    def test_products(self):
        self.assertEqual(web_tech({"server": "MinIO"}, ""), ("minio", "MinIO (S3)"))
        self.assertEqual(web_tech({"x-amz-request-id": "1"}, ""), (None, "S3"))
        self.assertEqual(web_tech({}, "<title>Synology DiskStation</title>")[0], "synology")
        self.assertEqual(web_tech({"server": "nginx/1.27"}, "<title>Panel</title>")[0], "nginx")
        self.assertEqual(web_tech({}, "<title>Panel</title>"), (None, None))


if __name__ == "__main__":
    unittest.main()
