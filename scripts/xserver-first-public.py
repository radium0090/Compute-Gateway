#!/usr/bin/env python3
"""Stage the accepted XServer canary on public Caddy, or return it to private."""

import argparse
import fcntl
import importlib.util
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile


spec = importlib.util.spec_from_file_location(
    'canary_checkpoint', Path(__file__).with_name('xserver-canary-checkpoint.py'),
)
checkpoint = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checkpoint)

PROJECT = checkpoint.PROJECT
JOURNAL = '.first-public-stage.json'
APPROVAL = Path('/var/lib/rax-gateway-deploy/first-public-approval.json')
COHOSTED = ('ai-office', 'ai-office-codex-codex-runner-1')
DEPENDENCIES = ('postgres', 'redis', 'otel-collector')
GATES = {
    'ordinary_customer_trial', 'resend_delivery_and_verification', 'desktop', 'mobile',
    'web_leader', 'telegram_leader', 'openai', 'claude', 'gemini', 'cohosted_ai_office',
}


class Refused(Exception):
    pass


def run(*args, environment=None, input_text=None, timeout=25):
    try:
        return subprocess.run(
            args, env=environment, input=input_text, timeout=timeout, check=True,
            text=True, capture_output=True,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        raise Refused(f'{args[0]} could not complete a first-public operation') from None


def approval_passes(approval, args):
    if (approval.get('schema') != 1 or approval.get('environment') != 'xserver-production'
            or approval.get('image') != args.image or approval.get('source') != args.source
            or approval.get('commit') != args.commit):
        raise Refused('operator approval does not identify this exact production canary')
    checks = approval.get('evidence')
    if not isinstance(checks, dict) or set(checks) != GATES or any(
        not isinstance(ref, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/-]{7,159}', ref)
        for ref in checks.values()
    ):
        raise Refused('a complete acceptance evidence index is required before public staging')


def read_approval(path=APPROVAL):
    # Only the operator can issue the approval; automation may read, not edit it.
    with checkpoint.open_input(path, private=False) as handle:
        details = os.fstat(handle.fileno())
        if details.st_uid != 0 or stat.S_IMODE(details.st_mode) != 0o640:
            raise Refused('the acceptance approval must be root-owned with mode 0640')
        return json.load(handle)


def retained_state():
    result = {}
    for name in DEPENDENCIES:
        item = checkpoint.inspect_container(name)
        if item['running'] is not True or item['ports'] not in ({}, None):
            raise Refused(f'{name} must remain running with no host ports')
        result[name] = {key: item[key] for key in ('id', 'started', 'image_id', 'directory')}
    for name in COHOSTED:
        raw = run('docker', 'inspect', '--format',
                  '{{.Id}} {{.State.StartedAt}} {{.State.Running}}', name).strip()
        if not re.fullmatch(r'[a-f0-9]{64} [A-Za-z0-9:.+-]+ true', raw):
            raise Refused('the co-hosted AI Office services must remain running')
        result[name] = raw
    return result


def compose_environment(args, release, private):
    env = {key: os.environ[key] for key in ('PATH', 'HOME') if key in os.environ}
    env.update(
        RCG_IMAGE=args.image, RCG_IMAGE_SOURCE_SHA=args.source,
        RCG_XSERVER_PUBLIC_SIGNUP='false', RCG_API_HOST=args.api, RCG_SITE_HOST=args.site,
        RCG_XSERVER_INGRESS_IPV4=args.guest_ip,
    )
    if private:
        with checkpoint.open_input(release / '.private-canary-webhook-secret', private=True) as handle:
            secret = handle.read(66).strip().decode('ascii')
        if not re.fullmatch(r'[a-f0-9]{64}', secret):
            raise Refused('the recorded private canary webhook secret is invalid')
        env.update(
            RCG_PRIVATE_CANARY_ORIGIN=args.origin, RCG_PRIVATE_CANARY_SOURCE_SHA=args.source,
            RCG_PRIVATE_CANARY_VERSION=re.fullmatch(checkpoint.IMAGE, args.image)[1],
            RCG_PRIVATE_CANARY_WEBHOOK_SECRET=secret,
        )
    return env


def compose_runner(args, release, private):
    shared_host = args.root / 'shared/compose.shared-host.yaml'
    files = [release / 'docker-compose.yml', release / 'deploy/xserver/compose.yaml']
    if shared_host.is_file():
        files.append(shared_host)
    if private:
        files.append(release / 'deploy/xserver/private-canary.compose.yaml')
    command = [
        'docker', 'compose', '--project-directory', str(release),
        '--env-file', str(args.root / 'shared/production.env'),
    ]
    for file in files:
        command += ['-f', str(file)]
    env = compose_environment(args, release, private)

    def compose(*options, timeout=25):
        return run(*command, *options, environment=env, timeout=timeout)

    return compose


def validate_profiles(args, private, public):
    def gateway(profile, private_mode):
        services = profile['services']
        app = services['gateway']
        expected_ports = ([{'target': 8080, 'published': '18194', 'host_ip': '127.0.0.1'}]
                          if private_mode else [])
        ports = [{key: port[key] for key in ('target', 'published', 'host_ip')}
                 for port in app.get('ports', [])]
        env = app['environment']
        if (profile['name'] != PROJECT or app['image'] != args.image or ports != expected_ports
                or any(services[name].get('ports') for name in DEPENDENCIES)
                or env['RCG_CONSOLE_REGISTRATION_ENABLED'] != ('true' if private_mode else 'false')
                or env['RCG_CONSOLE_ORIGIN'] != (args.origin if private_mode else f'https://{args.site}')
                or env['RCG_ADMIN_ORIGIN'] != (args.origin if private_mode else f'https://{args.api}')):
            raise Refused('a rendered Compose profile would change the accepted topology')

    gateway(private, True)
    gateway(public, False)
    if private.get('networks') != public.get('networks'):
        raise Refused('a first public stage must not change the production Compose networks')
    public_caddy = public['services']['caddy']
    private_caddy = private['services']['caddy']
    edge_env = public_caddy['environment']
    if (private_caddy.get('ports') or private_caddy['image'] != public_caddy['image']
            or private_caddy.get('networks') != public_caddy.get('networks')
            or not re.fullmatch(r'caddy:[a-zA-Z0-9.-]+@sha256:[a-f0-9]{64}', public_caddy['image'])
            or edge_env['RCG_XSERVER_RELEASE_SOURCE_SHA'] != args.source
            or edge_env['RCG_API_HOST'] != args.api or edge_env['RCG_SITE_HOST'] != args.site):
        raise Refused('the Caddy profiles do not preserve a private rollback and intended public hosts')
    return public_caddy


def journal_write(path, data, *, replace=False):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as handle:
        staged = Path(handle.name)
        try:
            json.dump(data, handle, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
            if replace:
                os.replace(staged, path)
            else:
                os.link(staged, path)
        finally:
            staged.unlink(missing_ok=True)


def identity(args):
    return {key: getattr(args, key) for key in ('commit', 'source', 'image', 'origin', 'api', 'site', 'guest_ip')}


def rollback_scope(args, release, saved, edge):
    names = set(run('docker', 'ps', '-a', '--format', '{{.Names}}').splitlines())
    for name in ('gateway', 'caddy'):
        full_name = f'{PROJECT}-{name}-1'
        # An interrupted recreation can leave no container. Do not adopt an
        # unexpected existing container, even if it uses the expected name.
        if full_name not in names:
            continue
        item = checkpoint.inspect_container(name)
        if name == 'caddy' and item['id'] == saved['old_caddy']:
            continue
        expected_image = args.image if name == 'gateway' else edge['image']
        if item['directory'] != str(release) or item['image'] != expected_image:
            raise Refused(f'will not replace an unrecognized {name} during rollback')


def switch_back(args, release, journal, saved, edge, private_compose, public_compose):
    rollback_scope(args, release, saved, edge)
    # Close the public ingress first, before restoring anything behind it.
    public_compose('stop', 'caddy', timeout=100)
    private_compose('up', '-d', '--no-deps', '--no-build', '--pull', 'never',
                    '--wait', '--wait-timeout', '120', 'gateway', 'caddy', timeout=310)
    app = checkpoint.inspect_container('gateway')
    caddy = checkpoint.inspect_container('caddy')
    if (app['image'] != args.image or app['health'] != 'healthy' or app['ports'] != checkpoint.PRIVATE_PORT
            or caddy['ports'] not in ({}, None) or caddy['running'] is not True):
        raise Refused('same-image rollback did not restore the private listeners')
    ready = run('curl', '-q', '--noproxy', '*', '--fail', '--silent', '--max-time', '8',
                'http://127.0.0.1:18194/health/ready')
    if json.loads(ready).get('status') != 'ready' or retained_state() != saved['retained']:
        raise Refused('rollback needs operator attention: retained services or readiness changed')
    journal_write(journal, {**saved, 'state': 'rolled_back'}, replace=True)


def verify_public_stage(args, edge, local_image, saved):
    app = checkpoint.inspect_container('gateway')
    caddy = checkpoint.inspect_container('caddy')
    wanted = {f'{port}/tcp': [{'HostIp': args.guest_ip, 'HostPort': str(port)}] for port in (80, 443)}
    if (app['image'] != args.image or app['image_id'] != local_image or app['health'] != 'healthy'
            or app['ports'] not in ({}, None) or caddy['image'] != edge['image']
            or caddy['ports'] != wanted or caddy['health'] != 'healthy'
            or retained_state() != saved['retained']):
        raise Refused('the staged edge, signed Gateway or retained services do not match the approved plan')
    # Caddy can serve its HTTP redirect before public DNS/ACME issuance. The
    # separate public verifier still requires trusted TLS and the actual DNS.
    for hostname in (args.api, args.site):
        redirect = run('curl', '-q', '--noproxy', '*', '--silent', '--max-time', '8',
                       '--resolve', f'{hostname}:80:{args.guest_ip}', '--output', '/dev/null',
                       '--write-out', '%{http_code} %{redirect_url}', f'http://{hostname}/')
        if redirect != f'308 https://{hostname}/':
            raise Refused('the staged Caddy did not return the expected HTTPS redirect')


def execute(args, release):
    journal = release / JOURNAL
    with checkpoint.open_input(release / checkpoint.CHECKPOINT, private=True) as handle:
        baseline = json.load(handle)
    for key, attr in (('release', 'commit'), ('image', 'image'), ('source', 'source'), ('private_origin', 'origin')):
        if baseline[key] != getattr(args, attr):
            raise Refused('the existing rollback checkpoint belongs to another deployment')
    if baseline['inputs_sha256'] != checkpoint.fingerprints(args.root, release):
        raise Refused('the reviewed canary deployment inputs changed after acceptance')
    private_compose = compose_runner(args, release, True)
    public_compose = compose_runner(args, release, False)
    # Full resolution is necessary to verify the actual Console origins from
    # the runtime env file. The resolved model stays in memory and is not logged.
    edge = validate_profiles(args, *(json.loads(compose('config', '--format', 'json'))
                                     for compose in (private_compose, public_compose)))

    if args.operation == 'rollback':
        with checkpoint.open_input(journal, private=True) as handle:
            saved = json.load(handle)
        if saved['identity'] != identity(args) or saved['state'] not in ('armed', 'staged'):
            raise Refused('there is no matching public stage to roll back')
        switch_back(args, release, journal, saved, edge, private_compose, public_compose)
        return

    approval_passes(read_approval(), args)
    if baseline != checkpoint.snapshot(args.root, args.commit, args.image, args.source, args.origin):
        raise Refused('the private canary no longer matches the accepted rollback checkpoint')
    retained = retained_state()
    if any(retained[name] != baseline['retained'][name] for name in DEPENDENCIES):
        raise Refused('production dependencies changed before staging')
    local_image = run('docker', 'image', 'inspect', '--format', '{{.Id}}', args.image).strip()
    if local_image != baseline['gateway']['image_id']:
        raise Refused('the verified signed image is not available locally')
    run('docker', 'image', 'inspect', '--format', '{{.Id}}', edge['image'])
    actual_ip = run(sys.executable, '-B', str(release / 'scripts/verify-xserver-public-ingress.py'),
                    input_text=json.dumps(edge['ports'])).strip()
    if actual_ip != args.guest_ip:
        raise Refused('Caddy would not bind to the approved guest uplink IPv4')
    saved = {'identity': identity(args), 'state': 'armed', 'retained': retained,
             'old_caddy': baseline['retained']['caddy']['id']}
    journal_write(journal, saved)
    try:
        public_compose('up', '-d', '--no-deps', '--no-build', '--pull', 'never',
                       '--wait', '--wait-timeout', '120', 'gateway', 'caddy', timeout=310)
        verify_public_stage(args, edge, local_image, saved)
        journal_write(journal, {**saved, 'state': 'staged'}, replace=True)
    except (Exception, KeyboardInterrupt):
        switch_back(args, release, journal, saved, edge, private_compose, public_compose)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['stage', 'rollback'])
    parser.add_argument('root', type=Path)
    for name in ('commit', 'image', 'source', 'origin', 'api', 'site', 'guest_ip'):
        parser.add_argument(name)
    args = parser.parse_args()
    try:
        if os.geteuid() == 0 or not re.fullmatch(r'/opt/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*', str(args.root)):
            raise Refused('run as the protected non-root deployment account with a normalized /opt root')
        if (not re.fullmatch(checkpoint.SHA, args.commit) or not re.fullmatch(checkpoint.SHA, args.source)
                or not re.fullmatch(checkpoint.IMAGE, args.image) or not re.fullmatch(checkpoint.PRIVATE_ORIGIN, args.origin)
                or args.api == args.site or any(not re.fullmatch(r'[a-z0-9][a-z0-9.-]+\.[a-z]+', host)
                                              for host in (args.api, args.site))):
            raise Refused('invalid signed release or Console hosts')
        if str(IPv4Address(args.guest_ip)) != args.guest_ip:
            raise Refused('invalid guest uplink IPv4')
        release = args.root / 'releases' / args.commit
        if release.resolve(strict=True) != release or (args.root / 'current').exists() or (args.root / 'current').is_symlink():
            raise Refused('first staging requires the reviewed release and no managed current pointer')
        lock = args.root / 'shared/.private-canary.lock'
        fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        with os.fdopen(fd, 'w') as handle:
            details = os.fstat(fd)
            if not stat.S_ISREG(details.st_mode) or details.st_uid != os.geteuid() or stat.S_IMODE(details.st_mode) != 0o600:
                raise Refused('the production canary lock must be an operator-owned mode-0600 file')
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            execute(args, release)
    except (Refused, checkpoint.Refused) as error:
        print(f'XServer first public stage: {error}', file=sys.stderr)
        return 1
    except (ValueError, OSError, KeyError, TypeError, AttributeError, KeyboardInterrupt):
        print('XServer first public stage could not complete; inspect the journal before retrying', file=sys.stderr)
        return 1
    print(f'first_public_stage={args.operation}; DNS and signup unchanged')
    return 0


if __name__ == '__main__':
    sys.exit(main())
