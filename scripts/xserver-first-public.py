#!/usr/bin/env python3
"""Stage, launch, or return the accepted XServer canary to private."""

import argparse
import fcntl
import importlib.util
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
import secrets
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
PUBLIC_HOOK_RECORD = '.public-telegram-confirmed.json'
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


def compose_environment(args, release, private, signup=False):
    env = {key: os.environ[key] for key in ('PATH', 'HOME') if key in os.environ}
    env.update(
        RCG_IMAGE=args.image, RCG_IMAGE_SOURCE_SHA=args.source,
        RCG_XSERVER_PUBLIC_SIGNUP='true' if signup else 'false', RCG_API_HOST=args.api, RCG_SITE_HOST=args.site,
        RCG_XSERVER_INGRESS_IPV4=args.guest_ip,
    )
    with checkpoint.open_input(release / '.private-canary-webhook-secret', private=True) as handle:
        secret = handle.read(66).strip().decode('ascii')
    if not re.fullmatch(r'[a-f0-9]{64}', secret):
        raise Refused('the recorded private canary webhook secret is invalid')
    if private:
        env.update(
            RCG_PRIVATE_CANARY_ORIGIN=args.origin, RCG_PRIVATE_CANARY_SOURCE_SHA=args.source,
            RCG_PRIVATE_CANARY_VERSION=re.fullmatch(checkpoint.IMAGE, args.image)[1],
            RCG_PRIVATE_CANARY_WEBHOOK_SECRET=secret,
        )
    else:
        env['RCG_XSERVER_OFFICE_WEBHOOK_SECRET'] = secret
    return env


def compose_runner(args, release, private, signup=False):
    shared_host = args.root / 'shared/compose.shared-host.yaml'
    files = [release / 'docker-compose.yml', release / 'deploy/xserver/compose.yaml']
    if shared_host.is_file():
        files.append(shared_host)
    if private:
        files.append(release / 'deploy/xserver/private-canary.compose.yaml')
    else:
        files.append(release / 'deploy/xserver/public-office.compose.yaml')
    command = [
        'docker', 'compose', '--project-directory', str(release),
        '--env-file', str(args.root / 'shared/production.env'),
    ]
    for file in files:
        command += ['-f', str(file)]
    env = compose_environment(args, release, private, signup)

    def compose(*options, timeout=25):
        return run(*command, *options, environment=env, timeout=timeout)

    return compose


def validate_profiles(args, private, public):
    def egress(profile):
        services = profile['services']
        for service, network in (('gateway', 'gateway-egress'), ('caddy', 'edge-egress')):
            attachments = services[service].get('networks', {})
            spec = profile.get('networks', {}).get(network, {})
            if (set(attachments) != {'default', network}
                    or attachments[network].get('gw_priority') != 1
                    or spec.get('driver') != 'bridge'
                    or spec.get('internal') is True
                    or spec.get('driver_opts', {}).get('com.docker.network.driver.mtu') != '1400'):
                raise Refused('the accepted XServer egress network or MTU changed')
        for service in DEPENDENCIES:
            if set(services[service].get('networks', {'default': None})) != {'default'}:
                raise Refused('a retained service must stay on the original network')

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
    egress(private)
    egress(public)
    if private.get('networks') != public.get('networks'):
        raise Refused('a first public stage must not change the production Compose networks')
    private_env = private['services']['gateway']['environment']
    public_env = public['services']['gateway']['environment']
    for key in ('RCG_OFFICE_TRIAL_ENABLED', 'RCG_OFFICE_TRIAL_MODEL',
                'RCG_OFFICE_TELEGRAM_USERNAME', 'RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET'):
        if not private_env.get(key) or private_env[key] != public_env.get(key):
            raise Refused('the public Office and Telegram settings must match the accepted canary')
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


def atomic_write(path, contents, *, replace=False):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as handle:
        staged = Path(handle.name)
        try:
            handle.write(contents)
            handle.flush()
            os.fsync(handle.fileno())
            if replace:
                os.replace(staged, path)
            else:
                os.link(staged, path)
        finally:
            staged.unlink(missing_ok=True)


def journal_write(path, data, *, replace=False):
    atomic_write(path, json.dumps(data, sort_keys=True), replace=replace)


def identity(args):
    return {key: getattr(args, key) for key in ('commit', 'source', 'image', 'origin', 'api', 'site', 'guest_ip')}


def registered_public_hook(args, release, saved):
    try:
        with checkpoint.open_input(release / PUBLIC_HOOK_RECORD, private=True) as handle:
            hook = json.load(handle)
    except (OSError, ValueError, checkpoint.Refused):
        raise Refused('Telegram has not confirmed the public webhook for this exact stage') from None
    if (hook.get('stage_id') != saved['stage_id'] or hook.get('image') != args.image
            or hook.get('url') != f'https://{args.site}/hooks/office/telegram'):
        raise Refused('Telegram has not confirmed the public webhook for this exact stage')


def replace_gateway(compose):
    compose('up', '-d', '--no-deps', '--no-build', '--pull', 'never',
            '--wait', '--wait-timeout', '120', 'gateway', timeout=310)


def runtime_signup(expected):
    output = run('docker', 'inspect', '--format',
                 '{{range .Config.Env}}{{if eq (index (split . "=") 0) "RCG_CONSOLE_REGISTRATION_ENABLED"}}{{println .}}{{end}}{{end}}',
                 f'{PROJECT}-gateway-1').strip()
    if output != f'RCG_CONSOLE_REGISTRATION_ENABLED={expected}':
        raise Refused('the Gateway signup state is not the one requested')


def launch_profiles_differ_only_by_signup(staged, launched):
    # Compare the complete resolved models in memory without logging them.
    staged['services']['gateway']['environment']['RCG_CONSOLE_REGISTRATION_ENABLED'] = 'true'
    if staged != launched:
        raise Refused('opening signup would change more than the signup flag')


def same_launch_edge(saved):
    caddy = checkpoint.inspect_container('caddy')
    if saved['launch_caddy'] != {key: caddy[key] for key in ('id', 'started')}:
        raise Refused('Caddy changed during the signup-only operation')


def close_signup(args, release, journal, saved, edge, local_image, public_compose):
    try:
        replace_gateway(public_compose)
        runtime_signup('false')
        same_launch_edge(saved)
        verify_public_stage(args, edge, local_image, saved)
    except (Refused, checkpoint.Refused, OSError, ValueError):
        # If restoration itself fails, do not leave the unconfirmed signup
        # process available behind Caddy. Never stop an unrelated container.
        recognize_staged_gateway(args, release, local_image)
        public_compose('stop', 'gateway', timeout=100)
        running = run('docker', 'ps', '--format', '{{.Names}}').splitlines()
        if f'{PROJECT}-gateway-1' in running:
            raise Refused('the staged Gateway is still running; operator intervention is required')
        raise Refused('the Gateway was stopped to keep signup closed; retry the protected cancellation') from None
    journal_write(journal, {**saved, 'state': 'staged'}, replace=True)


def recognize_staged_gateway(args, release, local_image):
    # Recovery needs to work even if container startup failed. Never adopt or
    # replace an unrelated Gateway with the expected Compose service name.
    names = set(run('docker', 'ps', '-a', '--format', '{{.Names}}').splitlines())
    if f'{PROJECT}-gateway-1' in names:
        item = checkpoint.inspect_container('gateway')
        if (item['directory'] != str(release) or item['image'] != args.image
                or item['image_id'] != local_image or item['ports'] not in ({}, None)):
            raise Refused('refusing to restart an unrecognized public Gateway')


def managed_release(args, release):
    contents = (f'RCG_IMAGE={args.image}\nRCG_IMAGE_SOURCE_SHA={args.source}\n'
                f'RCG_XSERVER_INGRESS_IPV4={args.guest_ip}\nRCG_XSERVER_PUBLIC_SIGNUP=true\n'
                'RCG_XSERVER_PUBLIC_OFFICE=true\n')
    record = release / '.deployment.env'
    if record.exists() or record.is_symlink():
        with checkpoint.open_input(record, private=True) as handle:
            if handle.read().decode('utf-8') != contents:
                raise Refused('an incompatible managed release record already exists')
    else:
        atomic_write(record, contents)
    current = args.root / 'current'
    if current.is_symlink() and current.resolve(strict=True) == release:
        return
    current.symlink_to(release)  # Atomic, refuses to replace any current deployment.


def transition_signup(args, release, journal, saved, baseline, edge, staged_model, public_compose):
    local_image = baseline['gateway']['image_id']
    if saved['identity'] != identity(args):
        raise Refused('the public stage belongs to a different release')
    if args.operation == 'cancel-launch':
        if saved['state'] == 'staged':
            runtime_signup('false')
            verify_public_stage(args, edge, local_image, saved)
            return
        if saved['state'] != 'opening' or (args.root / 'current').is_symlink():
            raise Refused('there is no uncommitted signup operation to cancel')
        recognize_staged_gateway(args, release, local_image)
        close_signup(args, release, journal, saved, edge, local_image, public_compose)
        return

    approval_passes(read_approval(), args)
    registered_public_hook(args, release, saved)
    verify_public_stage(args, edge, local_image, saved)
    if args.operation == 'confirm-launch':
        if saved['state'] not in ('opening', 'launched'):
            raise Refused('public signup has not been prepared for confirmation')
        same_launch_edge(saved)
        runtime_signup('true')
        managed_release(args, release)
        journal_write(journal, {**saved, 'state': 'launched'}, replace=True)
        return

    if saved['state'] != 'staged':
        raise Refused('only a verified staged release may open signup')
    runtime_signup('false')
    launched_compose = compose_runner(args, release, False, signup=True)
    launched_model = json.loads(launched_compose('config', '--format', 'json'))
    launch_profiles_differ_only_by_signup(staged_model, launched_model)
    caddy = checkpoint.inspect_container('caddy')
    opening = {**saved, 'state': 'opening', 'launch_caddy': {key: caddy[key] for key in ('id', 'started')}}
    journal_write(journal, opening, replace=True)
    try:
        replace_gateway(launched_compose)
        runtime_signup('true')
        same_launch_edge(opening)
        verify_public_stage(args, edge, local_image, opening)
    except (Exception, KeyboardInterrupt):
        recognize_staged_gateway(args, release, local_image)
        close_signup(args, release, journal, opening, edge, local_image, public_compose)
        raise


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
    private_model, staged_model = (json.loads(compose('config', '--format', 'json'))
                                   for compose in (private_compose, public_compose))
    edge = validate_profiles(args, private_model, staged_model)

    if args.operation == 'rollback':
        with checkpoint.open_input(journal, private=True) as handle:
            saved = json.load(handle)
        if saved['identity'] != identity(args) or saved['state'] not in ('armed', 'staged'):
            raise Refused('there is no matching public stage to roll back')
        switch_back(args, release, journal, saved, edge, private_compose, public_compose)
        return
    if args.operation != 'stage':
        with checkpoint.open_input(journal, private=True) as handle:
            saved = json.load(handle)
        transition_signup(args, release, journal, saved, baseline, edge, staged_model, public_compose)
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
    saved = {'identity': identity(args), 'state': 'armed', 'stage_id': secrets.token_hex(16), 'retained': retained,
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
    parser.add_argument('operation', choices=['stage', 'rollback', 'launch', 'confirm-launch', 'cancel-launch'])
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
        current = args.root / 'current'
        permitted_current = (args.operation == 'confirm-launch' and current.is_symlink()
                             and current.resolve(strict=True) == release)
        if release.resolve(strict=True) != release or ((current.exists() or current.is_symlink()) and not permitted_current):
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
    print(f'first_public_operation={args.operation}; DNS unchanged')
    return 0


if __name__ == '__main__':
    sys.exit(main())
