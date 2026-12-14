#!/usr/bin/env python3
"""Record or revalidate the exact signed private canary before public handover."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile


PROJECT = 'rax-compute-gateway-production'
SHA = r'[0-9a-f]{40}'
IMAGE = r'ghcr\.io/radium0090/compute-gateway:(v\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}'
PRIVATE_ORIGIN = r'https://[a-z0-9][a-z0-9.-]+\.ts\.net:10000'
PRIVATE_PORT = {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '18194'}]}
RETAIN = ('postgres', 'redis', 'caddy', 'otel-collector')
CHECKPOINT = '.private-canary-rollback.json'


class Refused(Exception):
    pass


def inspect_container(service):
    # Do not inspect .Config.Env or return health command output.
    fields = {
        'id': '{{json .Id}}',
        'started': '{{json .State.StartedAt}}',
        'running': '{{json .State.Running}}',
        'health': '{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}',
        'image': '{{json .Config.Image}}',
        'image_id': '{{json .Image}}',
        'ports': '{{json .HostConfig.PortBindings}}',
        'directory': '{{json (index .Config.Labels "com.docker.compose.project.working_dir")}}',
        'revision': '{{json (index .Config.Labels "org.opencontainers.image.revision")}}',
        'version': '{{json (index .Config.Labels "org.opencontainers.image.version")}}',
    }
    template = '{' + ','.join(f'{json.dumps(k)}:{v}' for k, v in fields.items()) + '}'
    try:
        output = subprocess.run(
            ['docker', 'inspect', '--format', template, f'{PROJECT}-{service}-1'],
            check=True, capture_output=True, text=True, timeout=10,
        ).stdout
        return json.loads(output)
    except (OSError, subprocess.SubprocessError, ValueError):
        raise Refused(f'could not verify {service} metadata') from None


def open_input(path, private):
    if path.resolve(strict=True) != path:
        raise Refused(f'{path.name} must be a reviewed regular file, not a symlink')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    handle = os.fdopen(fd, 'rb')
    details = os.fstat(fd)
    if not stat.S_ISREG(details.st_mode) or (
        private and (stat.S_IMODE(details.st_mode) != 0o600 or details.st_uid != os.geteuid())
    ):
        handle.close()
        raise Refused(f'{path.name} has unsafe ownership or permissions')
    return handle


def fingerprints(root, release):
    # Hash only known inputs; do not store a resolved Compose model containing env values.
    paths = [
        release / 'docker-compose.yml',
        release / 'deploy/xserver/compose.yaml',
        release / 'deploy/xserver/private-canary.compose.yaml',
        release / 'deploy/xserver/public-office.compose.yaml',
        release / 'deploy/xserver/Caddyfile',
        release / 'deploy/compose/rax-compute-gateway.yaml',
    ]
    shared_host = root / 'shared/compose.shared-host.yaml'
    if shared_host.exists() or shared_host.is_symlink():
        paths.append(shared_host)
    runtime = root / 'shared/production.env'
    link = release / '.env'
    if not link.is_symlink() or link.resolve(strict=True) != runtime:
        raise Refused('the private Compose runtime link no longer points to the protected environment')
    private = [runtime, release / '.private-canary-webhook-secret']
    result = {}
    for path in paths + private:
        with open_input(path, path in private) as handle:
            result[str(path.relative_to(root))] = hashlib.file_digest(handle, 'sha256').hexdigest()
    return result


def snapshot(root, release_sha, image, source, origin):
    match = re.fullmatch(IMAGE, image)
    if not match or not re.fullmatch(SHA, release_sha) or not re.fullmatch(SHA, source):
        raise Refused('a reviewed deployment commit and immutable signed image are required')
    if not re.fullmatch(PRIVATE_ORIGIN, origin):
        raise Refused('a private HTTPS Console origin on port 10000 is required')
    release = root / 'releases' / release_sha
    if release.resolve(strict=True) != release:
        raise Refused('the release directory is not the expected reviewed directory')
    current = root / 'current'
    if current.exists() or current.is_symlink():
        raise Refused('a managed public release already exists')
    gateway = inspect_container('gateway')
    if (gateway['image'] != image or gateway['revision'] != source or gateway['version'] != match[1]
            or gateway['directory'] != str(release) or gateway['health'] != 'healthy'
            or gateway['running'] is not True or gateway['ports'] != PRIVATE_PORT
            or not re.fullmatch(r'sha256:[0-9a-f]{64}', gateway['image_id'])):
        raise Refused('the signed Gateway is not healthy on the dedicated private port')
    retained = {}
    for service in RETAIN:
        container = inspect_container(service)
        if container['running'] is not True or container['ports'] not in ({}, None):
            raise Refused(f'{service} must be running with no published ports')
        retained[service] = {k: container[k] for k in ('id', 'started', 'image_id', 'directory')}
    return {
        'schema': 1, 'kind': 'xserver-signed-private-canary', 'release': release_sha,
        'image': image, 'source': source, 'version': match[1], 'private_origin': origin,
        'gateway': {k: gateway[k] for k in ('id', 'started', 'image_id')},
        'retained': retained, 'inputs_sha256': fingerprints(root, release),
    }


def validate_or_record(path, data, record):
    if path.exists() or path.is_symlink():
        with open_input(path, private=True) as handle:
            if json.load(handle) != data:
                raise Refused('the rollback checkpoint does not match the live private canary')
        return
    if not record:
        raise Refused('the private rollback checkpoint is missing')
    # Publish only a complete file; link refuses to replace an earlier record.
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent) as handle:
        json.dump(data, handle, sort_keys=True)
        handle.write('\n')
        handle.flush()
        os.fsync(handle.fileno())
        os.link(handle.name, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['record', 'check'])
    parser.add_argument('root', type=Path)
    parser.add_argument('commit')
    parser.add_argument('image')
    parser.add_argument('source')
    parser.add_argument('private_origin')
    args = parser.parse_args()
    try:
        if not re.fullmatch(r'/opt/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*', str(args.root)):
            raise Refused('a normalized deployment root under /opt is required')
        data = snapshot(args.root, args.commit, args.image, args.source, args.private_origin)
        path = args.root / 'releases' / args.commit / CHECKPOINT
        validate_or_record(path, data, args.operation == 'record')
    except Refused as error:
        print(f'XServer canary checkpoint: {error}', file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
        print('XServer canary checkpoint: a required local input could not be verified', file=sys.stderr)
        return 1
    print('private_canary_rollback_checkpoint=verified; no_public_promotion')
    return 0


if __name__ == '__main__':
    sys.exit(main())
