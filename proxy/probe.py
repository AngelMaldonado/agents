"""«Probar conexión» of an internal service (Bubble agents 076), run by the backend in a throwaway container that
shares this proxy's network: it reaches exactly what the agents would reach, by the same route (egress.py).

    python3 probe.py '{"host": "pg.lan", "port": 5432, "kind": "tcp", "target": "192.168.20.30"}'

Prints one JSON line: {"ok", "tech", "detail", "warning"?}. `tech` is a logo slug (server/logos) or null:
the protocol it recognized (PostgreSQL, MQTT, Redis, AMQP, MySQL, SSH, HTTP and some products behind it).
It never authenticates and sends nothing but the protocols' own greetings.
"""

import json
import os
import re
import socket
import ssl
import sys

from egress import service_target

TIMEOUT = 4.0

PG_SSL_REQUEST = bytes.fromhex("0000000804d2162f")
# MQTT 3.1.1 CONNECT, clean session, client id "agents-probe", keepalive 10 s.
MQTT_CONNECT = bytes.fromhex("1018") + bytes.fromhex("00044d5154540402000a000c") + b"agents-probe"
AMQP_HEADER = b"AMQP\x00\x00\x09\x01"


def connect(address):
    return socket.create_connection(address, timeout=TIMEOUT)


def first_bytes(address, payload: bytes | None, wait: float = TIMEOUT) -> bytes:
    """What the server says first (payload None) or answers to payload; b'' when it says nothing in time."""
    with connect(address) as s:
        s.settimeout(wait)
        if payload:
            s.sendall(payload)
        try:
            return s.recv(512)
        except socket.timeout:
            return b""


def http(address, host: str, port: int, tls: bool):
    """(status, headers, body start) of GET / and whether its certificate is valid."""
    raw = connect(address)
    valid = None
    if tls:
        try:
            raw = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
            valid = True
        except ssl.SSLCertVerificationError:
            raw.close()
            raw = connect(address)
            insecure = ssl.create_default_context()
            insecure.check_hostname = False
            insecure.verify_mode = ssl.CERT_NONE
            raw = insecure.wrap_socket(raw, server_hostname=host)
            valid = False
    with raw:
        hostport = host if port in (80, 443) else f"{host}:{port}"
        raw.sendall(f"GET / HTTP/1.1\r\nHost: {hostport}\r\nUser-Agent: agents-probe\r\nConnection: close\r\n\r\n".encode())
        data = b""
        try:
            while len(data) < 65536:
                chunk = raw.recv(8192)
                if not chunk:
                    break
                data += chunk
        except socket.timeout:
            pass
    head, _, body = data.partition(b"\r\n\r\n")
    lines = head.decode("latin1").split("\r\n")
    m = re.match(r"HTTP/\d(?:\.\d)? (\d{3})", lines[0] if lines else "")
    if not m:
        return None
    headers = {k.strip().lower(): v.strip() for k, _, v in (line.partition(":") for line in lines[1:])}
    return int(m.group(1)), headers, body[:65536].decode("utf8", "replace"), valid


def web_tech(headers: dict, body: str):
    server = headers.get("server", "").lower()
    title = (re.search(r"<title[^>]*>(.*?)</title>", body, re.I | re.S) or [None, ""])[1].lower()
    text = f"{server} {title} {body[:4000].lower()}"
    if "minio" in server:
        return "minio", "MinIO (S3)"
    if any(k.startswith("x-amz-") for k in headers) or server == "amazons3":
        return None, "S3"
    for needle, slug, name in [
        ("synology", "synology", "Synology"),
        ("grafana", "grafana", "Grafana"),
        ("home assistant", "homeassistant", "Home Assistant"),
        ("node-red", "nodered", "Node-RED"),
        ("influxdb", "influxdb", "InfluxDB"),
        ("rabbitmq", "rabbitmq", "RabbitMQ"),
        ("elasticsearch", "elasticsearch", "Elasticsearch"),
    ]:
        if needle in text:
            return slug, name
    if "x-elastic-product" in headers:
        return "elasticsearch", "Elasticsearch"
    if server.startswith("nginx"):
        return "nginx", "nginx"
    return None, None


def probe_web(address, host, port):
    tls = port != 80
    try:
        got = http(address, host, port, tls)
    except ssl.SSLError:
        # Not TLS: a plain HTTP panel on another port.
        tls = False
        got = http(address, host, port, False)
    if not got:
        return {"ok": False, "tech": None, "detail": "Conecta, pero no responde como un servicio web (HTTP)."}
    status, headers, body, valid = got
    slug, name = web_tech(headers, body)
    out = {"ok": True, "tech": slug, "detail": f"{name or 'Web'} respondió HTTP {status}{'' if tls else ' (sin TLS)'}."}
    if valid is False:
        out["warning"] = "Su certificado no es válido para ese nombre: los clientes que lo verifican lo rechazan."
    elif not tls and port != 80:
        out["warning"] = "Responde sin TLS: los agentes lo usan con http:// (su navegador sólo abre los internos por https://)."
    return out


def probe_tcp(address, host, port, kind):
    # Some speak first (SSH, MySQL, SMTP): through the proxy the client must speak first, so that is flagged.
    hello = first_bytes(address, None, wait=1.0)
    if hello.startswith(b"SSH-"):
        banner = hello.split(b"\r\n")[0].decode("latin1")[:80]
        return {"ok": True, "tech": None, "detail": f"Servidor SSH ({banner})."}
    if hello:
        if len(hello) > 5 and hello[4] == 0x0A:
            name = "MariaDB" if b"MariaDB" in hello else "MySQL"
            return {
                "ok": True,
                "tech": name.lower(),
                "detail": f"{name} respondió.",
                "warning": f"{name} habla primero: por el proxy de los agentes todavía no funciona.",
            }
        return {
            "ok": True,
            "tech": None,
            "detail": f"Conecta; el servidor habla primero ({hello[:40]!r}).",
            "warning": "Los protocolos en los que habla primero el servidor todavía no pasan por el proxy de los agentes.",
        }
    if kind == "ssh":
        return {"ok": False, "tech": None, "detail": "Conecta, pero no responde como un servidor SSH."}
    # The usual suspect of its port first, then the rest; each on a fresh connection.
    tries = [
        ("postgresql", PG_SSL_REQUEST, lambda r: r[:1] in (b"S", b"N"), "PostgreSQL"),
        ("mqtt", MQTT_CONNECT, lambda r: r[:1] == b"\x20", "Broker MQTT"),
        ("redis", b"PING\r\n", lambda r: r.startswith((b"+PONG", b"-NOAUTH", b"-ERR")), "Redis"),
        ("rabbitmq", AMQP_HEADER, lambda r: r.startswith((b"AMQP", b"\x01\x00\x00")), "AMQP (RabbitMQ)"),
    ]
    hint = {5432: "postgresql", 1883: "mqtt", 6379: "redis", 5672: "rabbitmq"}.get(port)
    tries.sort(key=lambda t: t[0] != hint)
    for slug, payload, matches, name in tries:
        try:
            reply = first_bytes(address, payload, wait=1.5)
        except OSError:
            continue
        if reply and matches(reply):
            return {"ok": True, "tech": slug, "detail": f"{name} respondió."}
    try:
        got = probe_web(address, host, port)
        if got["ok"]:
            return got
    except (OSError, ssl.SSLError):
        pass
    return {"ok": True, "tech": None, "detail": "Conecta, pero no se reconoció el protocolo."}


def main():
    service = json.loads(sys.argv[1])
    upstream = os.environ.get("AGENTS_PROXY_INTERNAL_UPSTREAM", "").strip() or None
    address = service_target(service, upstream)
    host, port, kind = service["host"], int(service["port"]), service.get("kind", "tcp")
    try:
        connect(address).close()
    except OSError as err:
        print(json.dumps({"ok": False, "tech": None, "detail": f"No conecta con {address[0]}:{address[1]}: {err}."}))
        return
    try:
        result = probe_web(address, host, port) if kind == "web" else probe_tcp(address, host, port, kind)
    except (OSError, ssl.SSLError) as err:
        result = {"ok": False, "tech": None, "detail": f"Conecta, pero falló la prueba: {err}."}
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
