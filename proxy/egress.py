"""Where the egress proxy may connect (no mitmproxy here, so it is tested with plain python3).

The sandboxes' bridge is locked away from the LAN by the host's firewall, and so is this proxy's
leg on it. In production the proxy has a second leg on Traefik's network, which is not locked: so
it decides here, for every upstream connection, what that leg may be used for.

- A run's internal services (Bubble agents 076: granted to its agent by an owner with the «dev» flag)
  go where the backend says: their target (host or IP, optional port), or, for a web service on
  80/443 without one, Traefik (AGENTS_PROXY_INTERNAL_UPSTREAM); otherwise the host as it resolves.
  Only the exact host and port granted to that run.
- Anything else must resolve only to public addresses, and the proxy connects to the address it
  checked (no second lookup for a DNS rebinding to slip through). Traefik's network, the other
  containers on it, the LAN, the tailnet, loopback and link-local stay out.
"""

import ipaddress

WEB_PORTS = (80, 443)


def normalize_host(host: str) -> str:
    return host.lower().rstrip(".")


def find_service(host: str, port: int, services):
    """The run's granted service for exactly this host and port, or None."""
    h = normalize_host(host)
    for s in services or ():
        if isinstance(s, dict) and normalize_host(str(s.get("host", ""))) == h and s.get("port") == port:
            return s
    return None


def service_target(service: dict, upstream: str | None) -> tuple[str, int]:
    """Where to connect for a granted service: its target, Traefik for a plain web one, or its own host."""
    port = int(service["port"])
    target = (service.get("target") or "").strip()
    if target:
        host, _, p = target.partition(":")
        return (host, int(p) if p else port)
    if service.get("kind") == "web" and port in WEB_PORTS and upstream:
        return (upstream, port)
    return (normalize_host(service["host"]), port)


def is_public(address: str) -> bool:
    """Only globally routable unicast addresses: not private, CGNAT (the tailnet), loopback, link-local…"""
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


def pick_public(addresses: list[str]) -> str | None:
    """The address to connect to, IPv4 first; None if there is none or any of them is not public.

    All of them must be public: a name that answers with one public and one private address is
    refused, not half-used.
    """
    unique = list(dict.fromkeys(addresses))
    if not unique or not all(is_public(a) for a in unique):
        return None
    v4 = [a for a in unique if ":" not in a]
    return (v4 or unique)[0]
