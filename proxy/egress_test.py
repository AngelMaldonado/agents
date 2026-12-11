import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from egress import find_service, is_public, pick_public, service_target  # noqa: E402

SERVICES = [
    {"host": "sonos.cubytest.space", "port": 443, "kind": "web", "target": None},
    {"host": "nas.cubytest.space", "port": 5001, "kind": "web", "target": "192.168.20.40"},
    {"host": "pg-erp.lan", "port": 5432, "kind": "tcp", "target": "192.168.20.30:15432"},
    {"host": "Builder.Cubytest.Space", "port": 22, "kind": "ssh", "target": None},
]


class Internal(unittest.TestCase):
    def test_only_the_exact_granted_host_and_port(self):
        self.assertIs(find_service("SONOS.cubytest.space.", 443, SERVICES), SERVICES[0])
        self.assertIs(find_service("builder.cubytest.space", 22, SERVICES), SERVICES[3])
        self.assertIsNone(find_service("sonos.cubytest.space", 80, SERVICES))
        self.assertIsNone(find_service("sonos.cubytest.space", 22, SERVICES))
        self.assertIsNone(find_service("evilsonos.cubytest.space", 443, SERVICES))
        self.assertIsNone(find_service("sonos.cubytest.space.evil.com", 443, SERVICES))
        self.assertIsNone(find_service("pg-erp.lan", 5432, []))
        self.assertIsNone(find_service("pg-erp.lan", 5432, None))

    def test_where_each_goes(self):
        self.assertEqual(service_target(SERVICES[0], "traefik"), ("traefik", 443))  # web on 443: Traefik
        self.assertEqual(service_target(SERVICES[0], None), ("sonos.cubytest.space", 443))  # dev: as it resolves
        self.assertEqual(service_target(SERVICES[1], "traefik"), ("192.168.20.40", 5001))  # its target, its port
        self.assertEqual(service_target(SERVICES[2], "traefik"), ("192.168.20.30", 15432))  # target with a port
        self.assertEqual(service_target(SERVICES[3], "traefik"), ("builder.cubytest.space", 22))  # not web: no Traefik


class Public(unittest.TestCase):
    def test_public_addresses(self):
        for a in ["77.42.16.34", "1.1.1.1", "2606:4700:4700::1111"]:
            self.assertTrue(is_public(a), a)

    def test_everything_else_is_refused(self):
        for a in [
            "192.168.20.247",  # the LAN (Traefik on reko-5)
            "172.16.1.2",  # Traefik's Docker network
            "10.0.0.1",
            "100.64.0.27",  # the tailnet (CGNAT)
            "127.0.0.1",
            "169.254.169.254",  # cloud metadata
            "0.0.0.0",
            "224.0.0.1",
            "::1",
            "fe80::1%eth0",
            "fd00::1",
            "::ffff:192.168.20.247",
            "not-an-ip",
        ]:
            self.assertFalse(is_public(a), a)

    def test_pick_public(self):
        self.assertEqual(pick_public(["2606:4700::1", "104.16.0.1", "104.16.0.1"]), "104.16.0.1")
        self.assertEqual(pick_public(["2606:4700::1"]), "2606:4700::1")
        self.assertIsNone(pick_public([]))
        # One private answer is enough to refuse the name (no half-trusted rebinding).
        self.assertIsNone(pick_public(["104.16.0.1", "192.168.20.247"]))


if __name__ == "__main__":
    unittest.main()
