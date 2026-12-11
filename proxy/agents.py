"""mitmproxy addon: the egress proxy of a person's API keys (#24, Bubble agents).

Every CONNECT (and plain-HTTP request) must carry the run's credential (Proxy-Authorization:
Basic run:<token>); without a live run behind it the answer is 407. For that run the backend lists
which placeholders stand for which values towards which domains (GET /internal/proxy/rules, with
this proxy's own secret: a run's token alone never reads a value). Only connections to those
domains are opened (TLS with Agents' CA); everything else passes through as a plain tunnel.

Each run may also reach the internal services its agent was granted (egress.py): web ones as plain
tunnels, tcp and ssh ones as raw TCP, never inspected. Every open connection to one is checked again
every few seconds: an owner losing the «dev» flag (or the grant), or the run ending, closes even an
idle session within the cache's seconds. With
AGENTS_PROXY_INTERNAL_UPSTREAM (production: a second leg on Traefik's network, which reaches the LAN)
anything else must be public.
"""

import asyncio
import json
import os
import socket
import threading
import time
import urllib.request

from mitmproxy import ctx, http, tls
from mitmproxy.proxy import layer, layers
from mitmproxy.proxy.server_hooks import ServerConnectionHookData

from egress import find_service, pick_public, service_target
from swap import intercept, run_token, swap_headers

BACKEND = os.environ["AGENTS_BACKEND_URL"].rstrip("/")
SECRET = os.environ["AGENTS_PROXY_SECRET"]
UPSTREAM = os.environ.get("AGENTS_PROXY_INTERNAL_UPSTREAM", "").strip() or None
TTL = 20  # seconds a run's rules (and internal services) are reused before asking again

_cache: dict[str, tuple[float, list | None, list]] = {}
_lock = threading.Lock()
_tokens: dict[str, str] = {}  # client connection id -> run token (from its CONNECT)
_open: dict[str, tuple[str, str, int]] = {}  # client connection id -> (run token, host, port) of an internal service
SWEEP = 5  # seconds between checks of the open internal connections


def _view(token: str):
    """(rules, internal services) of a live run; (None, []) when it is not one."""
    now = time.time()
    with _lock:
        hit = _cache.get(token)
        if hit and hit[0] > now:
            return hit[1], hit[2]
    request = urllib.request.Request(
        f"{BACKEND}/internal/proxy/rules",
        headers={"x-agents-proxy-secret": SECRET, "x-agents-run-token": token},
    )
    internal: list = []
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            payload = json.load(response)
        rules = payload["rules"]
        internal = [s for s in payload.get("internal") or [] if isinstance(s, dict)]
    except Exception:
        rules = None  # not a live run, or the backend is unreachable: no keys, no proxying, nothing internal
    with _lock:
        _cache[token] = (now + (TTL if rules is not None else 3), rules, internal)
    return rules, internal


def rules_for(token: str):
    return _view(token)[0]


def internal_for(token: str | None):
    return _view(token)[1] if token else []


def _deny(flow: http.HTTPFlow):
    flow.response = http.Response.make(407, b"", {"Proxy-Authenticate": 'Basic realm="agents"'})


class Agents:
    def http_connect(self, flow: http.HTTPFlow):
        token = run_token(flow.request.headers.get("Proxy-Authorization"))
        if not token or rules_for(token) is None:
            return _deny(flow)
        _tokens[flow.client_conn.id] = token
        flow.request.headers.pop("Proxy-Authorization", None)

    def tls_clienthello(self, data: tls.ClientHelloData):
        token = _tokens.get(data.context.client.id)
        host = data.client_hello.sni or (data.context.server.address or ("",))[0]
        if not token or not intercept(rules_for(token), host):
            data.ignore_connection = True  # a plain tunnel: not opened, not touched

    def requestheaders(self, flow: http.HTTPFlow):
        token = _tokens.get(flow.client_conn.id)
        if token is None:  # plain HTTP through the proxy: the credential comes with each request
            token = run_token(flow.request.headers.get("Proxy-Authorization"))
            if not token or rules_for(token) is None:
                return _deny(flow)
        flow.request.headers.pop("Proxy-Authorization", None)
        swapped = swap_headers(list(flow.request.headers.items(multi=True)), flow.request.pretty_host, rules_for(token))
        for name in {k for k, _ in swapped}:
            del flow.request.headers[name]
        for name, value in swapped:
            flow.request.headers.add(name, value)

    def next_layer(self, nextlayer: layer.NextLayer):
        # A granted tcp or ssh service: raw TCP, passed through uninspected (never taken for TLS or HTTP).
        # The built-in NextLayer keeps what an addon set.
        context = nextlayer.context
        if nextlayer.layer or not context.server.address:
            return
        token = _tokens.get(context.client.id)
        service = find_service(context.server.address[0], int(context.server.address[1]), internal_for(token))
        if service and service.get("kind") in ("tcp", "ssh"):
            nextlayer.layer = layers.TCPLayer(context, ignore=True)

    def running(self):
        self._sweeper = asyncio.get_running_loop().create_task(self._sweep())

    async def _sweep(self):
        # The run ended, the grant went away or its owner lost the «dev» flag: its open sessions close too.
        # mitmproxy closes a connection by cancelling its client's handler (as on a timeout); a flow's kill()
        # does nothing on a tunnel.
        while True:
            await asyncio.sleep(SWEEP)
            for client_id, (token, host, port) in list(_open.items()):
                services = await asyncio.to_thread(internal_for, token)
                if find_service(host, port, services):
                    continue
                _open.pop(client_id, None)
                handler = ctx.master.addons.get("proxyserver").connections.get(client_id)
                for transport in list(getattr(handler, "transports", {}).values()):
                    if transport.handler is not None:
                        transport.handler.cancel("acceso interno retirado")

    async def server_connect(self, data: ServerConnectionHookData):
        if not data.server.address:
            return
        host, port = data.server.address[0], int(data.server.address[1])
        token = _tokens.get(data.client.id)
        service = find_service(host, port, internal_for(token))
        if service:
            _open[data.client.id] = (token, host, port)
            data.server.address = service_target(service, UPSTREAM)
            if data.server.sni is None and data.server.address[0] != host:
                data.server.sni = host
            return
        # Only with a leg on Traefik's network; on the locked bridge alone the host's firewall decides.
        if not UPSTREAM:
            return
        try:
            infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError as err:
            data.server.error = f"no se pudo resolver {host}: {err}"
            return
        address = pick_public([info[4][0] for info in infos])
        if address is None:
            data.server.error = f"destino no público bloqueado: {host}:{port} (no es un servicio interno de este agente)"
            return
        target = (address, port)
        # TLS towards it (when a key opens it) still names the host the sandbox asked for.
        if data.server.sni is None and target[0] != host:
            data.server.sni = host
        data.server.address = target

    def client_disconnected(self, client):
        _tokens.pop(client.id, None)
        _open.pop(client.id, None)


addons = [Agents()]
