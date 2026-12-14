import importlib.util
from pathlib import Path
import unittest


path = Path(__file__).with_name('verify-xserver-public-ingress.py')
spec = importlib.util.spec_from_file_location('verify_public_ingress', path)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

UPLINK = '172.16.0.8'
TAILNET = '100.64.0.8'
ROUTES = [{'dst': 'default', 'dev': 'eth0'}]


def interfaces():
    return [
        {'ifname': name, 'flags': ['UP'], 'addr_info': [
            {'family': 'inet', 'local': address, 'scope': 'global'},
        ]}
        for name, address in [('eth0', UPLINK), ('tailscale0', TAILNET)]
    ]


def ports(address=UPLINK):
    return [
        {'host_ip': address, 'protocol': protocol, 'target': port, 'published': str(port)}
        for port, protocol in sorted(tool.PUBLIC_PORTS)
    ]


def docker_binding(project, address, port=443, protocol='tcp'):
    return (project, 'caddy', {f'{port}/{protocol}': [{'HostIp': address, 'HostPort': str(port)}]})


class DesiredIngress(unittest.TestCase):
    def test_accepts_only_the_exact_caddy_port_set(self):
        desired = ports()
        self.assertEqual(tool.candidate_address(desired), UPLINK)
        for invalid in (
            [], desired[:1], desired + [desired[0]],
            [{**desired[0], 'target': 8080}, *desired[1:]],
            [{**desired[0], 'host_ip': TAILNET}, *desired[1:]],
            [desired[0], {**desired[1], 'published': 8443}],
            [*desired, {**desired[1], 'protocol': 'udp'}],
        ):
            with self.subTest(invalid=invalid), self.assertRaises(tool.Refused):
                tool.candidate_address(invalid)

    def test_never_uses_wildcard_loopback_ipv6_or_link_local(self):
        for address in ('0.0.0.0', '127.0.0.1', '::', '169.254.0.8'):
            with self.subTest(address=address), self.assertRaises(ValueError):
                tool.candidate_address(ports(address))

    def test_requires_local_ipv4_on_default_route_not_public_nat_or_tailnet(self):
        tool.check_uplink(UPLINK, ROUTES, interfaces())
        for address in (TAILNET, '203.0.113.8'):
            with self.subTest(address=address), self.assertRaisesRegex(tool.Refused, 'default-route'):
                tool.check_uplink(address, ROUTES, interfaces())


class ExistingIngress(unittest.TestCase):
    def test_allows_current_private_tailnet_bindings_on_other_addresses(self):
        sockets = tool.listening_sockets(
            f'tcp LISTEN 0 4096 {TAILNET}%tailscale0:443 0.0.0.0:*\n'
            'tcp LISTEN 0 4096 [fd7a:115c::8%tailscale0]:443 [::]:*\n'
            'tcp LISTEN 0 4096 [fd7a:115c::8]%tailscale0:443 [::]:*\n'
        )
        tool.check_owners(UPLINK, sockets, tool.docker_ports([
            (tool.PROJECT, 'caddy', {'443/tcp': None}),
            ('other-service', 'app', {'3456/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '3456'}]}),
        ]))

    def test_refuses_matching_wildcard_and_mapped_socket_bindings(self):
        for address in (UPLINK, '0.0.0.0', '*', '[::]', f'[::ffff:{UPLINK}]'):
            with self.subTest(address=address), self.assertRaisesRegex(tool.Refused, 'host listener'):
                socket = f'tcp LISTEN 0 4096 {address}:443 0.0.0.0:*'
                tool.check_owners(UPLINK, tool.listening_sockets(socket), [])

    def test_refuses_other_container_even_when_no_userland_socket_exists(self):
        for address in ('', '0.0.0.0', UPLINK):
            with self.subTest(address=address), self.assertRaisesRegex(tool.Refused, 'Docker already publishes'):
                tool.check_owners(UPLINK, [], tool.docker_ports([docker_binding('other', address)]))

    def test_allows_redeploy_of_own_exact_caddy_binding_but_not_wildcard(self):
        socket = tool.Binding(UPLINK, 443, 'tcp')
        own = list(tool.docker_ports([docker_binding(tool.PROJECT, UPLINK)]))
        tool.check_owners(UPLINK, [socket], own)
        with self.assertRaisesRegex(tool.Refused, 'Docker already publishes'):
            tool.check_owners(UPLINK, [], tool.docker_ports([docker_binding(tool.PROJECT, '0.0.0.0')]))
        with self.assertRaisesRegex(tool.Refused, 'host listener'):
            tool.check_owners(UPLINK, [tool.Binding('[::]', 443, 'tcp')], own)

    def test_checks_http_but_leaves_existing_udp_service_alone(self):
        with self.assertRaises(tool.Refused):
            tool.check_owners(UPLINK, [tool.Binding(UPLINK, 80, 'tcp')], [])
        tool.check_owners(UPLINK, [tool.Binding(UPLINK, 443, 'udp')], [])


if __name__ == '__main__':
    unittest.main()
