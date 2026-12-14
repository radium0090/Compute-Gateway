#!/usr/bin/env python3
"""Check the public Caddy bind without changing any network or Docker state."""

import argparse
from dataclasses import dataclass
from ipaddress import IPv4Address, IPv6Address, ip_address
import json
import subprocess
import sys


PROJECT = 'rax-compute-gateway-production'
PUBLIC_PORTS = {(80, 'tcp'), (443, 'tcp')}


class Refused(ValueError):
    pass


@dataclass(frozen=True)
class Binding:
    address: str
    port: int
    protocol: str

    @property
    def endpoint(self):
        return (self.port, self.protocol)

    def overlaps(self, address):
        # iproute2 puts the IPv6 zone inside or after the brackets depending
        # on its output mode. Neither spelling changes address ownership.
        raw = self.address.split('%', 1)[0].strip('[]')
        if raw in ('', '*'):
            return True
        bound = ip_address(raw)
        if isinstance(bound, IPv6Address) and bound.ipv4_mapped is not None:
            bound = bound.ipv4_mapped
        # A wildcard socket can also claim IPv4 through a dual-stack bind.
        return bound.is_unspecified or str(bound) == address


def candidate_address(ports):
    bindings = []
    for value in ports:
        address = IPv4Address(value['host_ip'])
        if address.is_unspecified or address.is_loopback or address.is_link_local:
            raise Refused('Caddy needs an explicit uplink IPv4, not a wildcard or local-only address')
        port = int(value['published'])
        if int(value['target']) != port:
            raise Refused('Caddy must map its existing HTTP and HTTPS ports one-to-one')
        bindings.append(Binding(str(address), port, value.get('protocol', 'tcp')))
    if len(bindings) != len(PUBLIC_PORTS) or {b.endpoint for b in bindings} != PUBLIC_PORTS:
        raise Refused('Caddy must publish exactly TCP 80 and 443')
    if len({b.address for b in bindings}) != 1:
        raise Refused('all Caddy ports must bind to the same explicit uplink IPv4')
    return bindings[0].address


def check_uplink(address, routes, interfaces):
    default_devices = {
        route['dev'] for route in routes if route.get('dst') == 'default' and 'dev' in route
    }
    for interface in interfaces:
        if interface['ifname'] in default_devices and 'UP' in interface['flags'] and any(
            entry.get('family') == 'inet' and entry.get('local') == address
            and entry.get('scope') == 'global' for entry in interface['addr_info']
        ):
            return
    raise Refused('Caddy bind must be a local IPv4 on the VPS default-route interface')


def listening_sockets(output):
    for line in output.splitlines():
        columns = line.split()
        addr, port = columns[4].rsplit(':', 1)
        yield Binding(addr, int(port), columns[0])


def docker_ports(containers):
    """Inspect published ports as well as sockets: Docker may use NAT alone."""
    for project, service, ports in containers:
        own = project == PROJECT and service == 'caddy'
        for target, mappings in (ports or {}).items():
            protocol = target.rsplit('/', 1)[-1]
            for mapping in mappings or []:
                host_port = mapping['HostPort']
                if host_port:
                    yield own, Binding(mapping['HostIp'], int(host_port), protocol)


def check_owners(address, sockets, published_ports):
    caddy = set()
    for own, binding in published_ports:
        if binding.endpoint not in PUBLIC_PORTS or not binding.overlaps(address):
            continue
        if not own or binding.address != address:
            raise Refused(f'Docker already publishes {binding.protocol}/{binding.port} on the requested address')
        caddy.add(binding.endpoint)
    for binding in sockets:
        if binding.endpoint not in PUBLIC_PORTS or not binding.overlaps(address):
            continue
        if binding.address != address or binding.endpoint not in caddy:
            raise Refused(f'{binding.protocol}/{binding.port} overlaps an existing host listener')


def command(*args):
    try:
        return subprocess.run(args, check=True, capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        raise Refused(f'could not inspect {args[0]} on the deployment host') from None


def observed_containers():
    ids = command('docker', 'ps', '-q').splitlines()
    if not ids:
        return []
    inspected = command(
        'docker', 'inspect', '--format',
        '[{{json (index .Config.Labels "com.docker.compose.project")}},'
        '{{json (index .Config.Labels "com.docker.compose.service")}},'
        '{{json .NetworkSettings.Ports}}]', *ids,
    )
    return [json.loads(line) for line in inspected.splitlines()]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--address', help='diagnose a candidate uplink IP; by default read resolved Caddy ports as JSON on stdin')
    options = parser.parse_args()
    try:
        desired = ([{'host_ip': options.address, 'protocol': proto, 'target': port, 'published': port}
                    for port, proto in PUBLIC_PORTS] if options.address is not None else json.load(sys.stdin))
        address = candidate_address(desired)
        routes = json.loads(command('ip', '-j', '-4', 'route', 'show', 'default'))
        interfaces = json.loads(command('ip', '-j', '-4', 'addr', 'show', 'scope', 'global'))
        check_uplink(address, routes, interfaces)
        # Request both transports so ss includes the Netid column. The port
        # policy above still checks only TCP; an unrelated UDP bind is safe.
        sockets = command('ss', '-H', '-lntu', '( sport = :80 or sport = :443 )')
        check_owners(address, listening_sockets(sockets), docker_ports(observed_containers()))
    except Refused as error:
        print(f'XServer public ingress: {error}', file=sys.stderr)
        return 1
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        print('XServer public ingress: could not verify an explicit uplink IPv4 and exact port mappings', file=sys.stderr)
        return 1
    print(address)
    return 0


if __name__ == '__main__':
    sys.exit(main())
