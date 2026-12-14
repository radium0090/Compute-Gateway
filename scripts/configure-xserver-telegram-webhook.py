#!/usr/bin/env python3
"""Register only the verified XServer production canary's Telegram webhook."""

import argparse
import getpass
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
import warnings


ROOT = Path('/opt/rax-compute-gateway')
GATEWAY = 'rax-compute-gateway-production-gateway-1'
BOT = 'rs_demo_helper_bot'
HOOK = '/hooks/office/telegram'
IMAGE = r'ghcr\.io/radium0090/compute-gateway:v\d+\.\d+\.\d+@sha256:[a-f0-9]{64}'
CANARY_PORTS = {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '18194'}]}
PROBE = {'update_id': 0}  # No message, so the Gateway does not create a task.


class Refused(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        # Do not forward a webhook secret or BotFather token to a redirect.
        return None


def command(*args):
    try:
        return subprocess.run(args, check=True, capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        raise Refused(f'{args[0]} could not validate the canary') from None


def canary_release(image):
    fields = (
        '.Config.Image',
        '.State.Health.Status',
        '.HostConfig.PortBindings',
        'index .Config.Labels "com.docker.compose.project.working_dir"',
    )
    template = '\n'.join('{{json ' + field + '}}' for field in fields)
    try:
        actual, health, ports, workdir = map(
            json.loads, command('docker', 'inspect', '--format', template, GATEWAY).splitlines()
        )
    except ValueError:
        raise Refused('the expected production Gateway could not be verified') from None
    if actual != image or health != 'healthy' or ports != CANARY_PORTS:
        raise Refused('the expected immutable image is not healthy on the private canary port')
    releases = ROOT / 'releases'
    if not isinstance(workdir, str):
        raise Refused('the Gateway has no verified release directory')
    release = Path(workdir)
    if release.parent != releases or not re.fullmatch(r'[a-f0-9]{40}', release.name):
        raise Refused('the Gateway is not running from a reviewed release directory')
    try:
        if release.resolve(strict=True) != release:
            raise Refused('the Gateway release directory must not be a symlink')
    except OSError:
        raise Refused('the Gateway release directory is unavailable') from None
    return release


def read_secret(release):
    path = release / '.private-canary-webhook-secret'
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as handle:
            details = os.fstat(handle.fileno())
            if not stat.S_ISREG(details.st_mode) or stat.S_IMODE(details.st_mode) != 0o600:
                raise Refused('the canary webhook secret must be a regular mode-0600 file')
            raw = handle.read(66)
    except OSError:
        raise Refused('the canary webhook secret is not readable by this operator') from None
    if not re.fullmatch(rb'[a-f0-9]{64}\n?', raw):
        raise Refused('the canary webhook secret has an invalid format')
    return raw.strip().decode('ascii')


def webhook_url():
    try:
        node = json.loads(command('tailscale', 'status', '--json'))['Self']['DNSName']
        if not isinstance(node, str):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise Refused('this host does not have a verified Tailscale DNS identity') from None
    node = node.removesuffix('.')
    label = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    if not re.fullmatch(rf'{label}\.{label}\.ts\.net', node):
        raise Refused('this host does not have a verified Tailscale DNS identity')
    host = f'{node}:8443'
    try:
        config = json.loads(command('tailscale', 'serve', 'status', '--json'))
        allowed = config['AllowFunnel'][host]
        handlers = config['Web'][host]['Handlers']
    except (ValueError, KeyError, TypeError):
        raise Refused('the Telegram-only HTTPS Funnel is not configured') from None
    if allowed is not True or handlers != {'/': {'Proxy': 'http://127.0.0.1:18195'}}:
        raise Refused('the HTTPS Funnel must target only the Telegram edge on port 18195')
    return f'https://{host}'


def request(url, payload=None, headers=None):
    # Use normal TLS verification, disallow redirects and avoid proxy env vars.
    opener = build_opener(ProxyHandler({}), NoRedirect())
    req = Request(
        url,
        data=None if payload is None else json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json', **(headers or {})},
    )
    try:
        with opener.open(req, timeout=12) as response:
            return response.status, response.read(65536)
    except HTTPError as error:
        error.close()
        return error.code, b''
    except (URLError, OSError, ValueError, HTTPException):
        # Never surface request URLs (the Bot API URL contains the token).
        raise Refused('an HTTPS endpoint was not reachable or failed TLS validation') from None


def check_edge(base, secret):
    for path in ('/', '/console/', '/metrics', '/health/ready', HOOK):
        if request(base + path)[0] != 404:
            raise Refused(f'the Telegram-only edge unexpectedly serves GET {path}')
    if request(base + '/console/', PROBE)[0] != 404:
        raise Refused('the Telegram-only edge unexpectedly serves POST /console/')
    if request(base + HOOK, PROBE)[0] != 401:
        raise Refused('the Telegram endpoint did not reject the unsigned probe')
    if request(base + HOOK, PROBE, {'X-Telegram-Bot-Api-Secret-Token': secret})[0] != 204:
        raise Refused('the Telegram endpoint did not accept the private canary secret')


def telegram(token, method, body=None):
    status, data = request(f'https://api.telegram.org/bot{token}/{method}', body)
    if status != 200:
        raise Refused(f'Telegram {method} did not succeed (HTTP {status})')
    try:
        envelope = json.loads(data)
        if envelope['ok'] is True:
            return envelope['result']
    except (ValueError, KeyError, TypeError):
        pass
    raise Refused(f'Telegram {method} returned an unexpected response')


def install_webhook(token, url, secret):
    identity = telegram(token, 'getMe')
    if not isinstance(identity, dict) or str(identity.get('username', '')).casefold() != BOT:
        raise Refused(f'the entered token is not for @{BOT}')
    existing = telegram(token, 'getWebhookInfo')
    if not isinstance(existing, dict) or existing.get('url') not in ('', url):
        raise Refused('the bot already has a different webhook; no change was made')
    if telegram(token, 'setWebhook', {
        'url': url,
        'secret_token': secret,
        'allowed_updates': ['message'],
        'drop_pending_updates': False,
    }) is not True:
        raise Refused('Telegram did not confirm the webhook update')
    confirmed = telegram(token, 'getWebhookInfo')
    if not isinstance(confirmed, dict) or confirmed.get('url') != url:
        raise Refused('webhook may have changed, but Telegram did not confirm the expected URL')


def hidden_token():
    if not sys.stdin.isatty():
        raise Refused('run in an interactive SSH terminal, not in a pipeline or Actions')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', getpass.GetPassWarning)
            token = getpass.getpass(f'BotFather token for @{BOT} (hidden): ').strip()
    except (getpass.GetPassWarning, EOFError, OSError):
        raise Refused('could not safely read the BotFather token') from None
    if not re.fullmatch(r'[0-9]+:[A-Za-z0-9_-]{20,150}', token):
        raise Refused('the BotFather token has an invalid format')
    return token


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True, help='the already verified immutable image reference')
    parser.add_argument('--check', action='store_true', help='verify readiness without accessing Telegram')
    args = parser.parse_args()
    try:
        if not re.fullmatch(IMAGE, args.image):
            raise Refused('provide the approved immutable GHCR image reference, including its digest')
        secret = read_secret(canary_release(args.image))
        base = webhook_url()
        check_edge(base, secret)
        if args.check:
            print('HTTPS callback ready; no Telegram settings changed.')
        else:
            install_webhook(hidden_token(), base + HOOK, secret)
            print('Telegram accepted the callback. Verify a private chat pairing and real task before launch.')
        return 0
    except Refused as error:
        print(f'Telegram canary: {error}', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('\nInterrupted; verify the webhook before retrying.', file=sys.stderr)
        return 130


if __name__ == '__main__':
    sys.exit(main())
