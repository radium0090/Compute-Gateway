import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name('verify-xserver-production.sh')
REVISION = '1' * 40
PUBLIC_IP = '203.0.113.15'
STUB_CURL = '''#!/usr/bin/env python3
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

args = sys.argv[1:]
assert args[0] == '-q' and args[args.index('--noproxy') + 1] == '*'
assert args[args.index('--proto') + 1] == '=https'
assert not {'--insecure', '--location', '--resolve'}.intersection(args)
url = urlsplit(args[-1])
assert url.scheme == 'https'
case = os.environ['STUB_CASE']
headers = Path(args[args.index('--dump-header') + 1])
body = Path(args[args.index('--output') + 1])
status = 200
mime = 'text/html'
text = {
    '/': '<div id="failover-lab">',
    '/ai-office': '<div id="office-preview">',
    '/console/login': 'Customer Console',
    '/console/register': '<html lang="ja" data-product="office">',
    '/legal/privacy': 'Privacy notice',
    '/legal/service': 'Service notice',
    '/health/live': '{"status":"ok"}',
    '/health/ready': '{"status":"ready"}',
}.get(url.path, '')
if url.path == '/ai-office' and case in ('launched', 'cta-before-launch', 'wrong-office-language'):
    text += '<a href="/console/register?product=office">Sign up</a>'
if url.path == '/console/register' and case == 'wrong-office-language':
    text = '<html lang="en">'
if url.path == '/site/ai-office.css':
    mime = 'text/css'
if url.path == '/console/office-entry.js':
    mime = 'text/javascript'
if url.path in ('/metrics', '/this-path-must-not-exist'):
    status = 200 if case == 'metrics-exposed' else 404
if url.path == '/metrics' and case == 'metrics-redirected':
    status = 308
if url.path == '/console/api/register':
    assert case not in ('launched', 'wrong-office-language')
    # A fixture must never send a payload that could create an account.
    payload = json.loads(args[args.index('--data') + 1])
    assert not payload['display_name'].strip() and payload['email'].endswith('.invalid')
    assert 'Origin: https://gateway.example.com' in args and args[args.index('--retry') + 1] == '0'
    assert url.query == 'product=office'
    status = 202 if case == 'register-is-open' else 503
    text = json.dumps({'error': {'code': 'upstream_unavailable' if case == 'generic-503' else 'registration_closed'}})
if url.path == '/hooks/office/telegram':
    assert args[args.index('--data') + 1] == '{"update_id":0}'
    assert not any('Secret-Token' in option for option in args)
    status = 204 if case == 'webhook-is-unsigned' else 401
revision = '0' * 40 if case == 'wrong-release' else os.environ['RCG_IMAGE_SOURCE_SHA']
ip = '203.0.113.99' if case == 'old-dns' else os.environ['RCG_XSERVER_PUBLIC_IPV4']
headers.write_bytes(('HTTP/2 ' + str(status) + '\\r\\n' + '\\r\\n'.join([
    f'x-rax-release-source: {revision}',
    'strict-transport-security: max-age=31536000',
    'x-content-type-options: nosniff',
    'content-security-policy: default-src self',
    'cache-control: no-store',
    f'content-type: {mime}',
]) + '\\r\\n\\r\\n').encode())
body.write_text(text)
print(f'{status} {ip}', end='')
'''


class XServerPublicStageTests(unittest.TestCase):
    def run_verification(self, case, phase='staged'):
        with tempfile.TemporaryDirectory() as directory:
            curl = Path(directory) / 'curl'
            curl.write_text(STUB_CURL)
            curl.chmod(0o700)
            env = {
                **os.environ, 'PATH': directory + os.pathsep + os.environ['PATH'],
                'RCG_API_HOST': 'api.example.com', 'RCG_SITE_HOST': 'gateway.example.com',
                'RCG_IMAGE_SOURCE_SHA': REVISION, 'RCG_XSERVER_PUBLIC_IPV4': PUBLIC_IP,
                'STUB_CASE': case,
            }
            return subprocess.run(['bash', str(SCRIPT), phase], env=env, capture_output=True, text=True)

    def test_staged_requires_a_healthy_exact_release_and_closed_signup(self):
        run = self.run_verification('staged')
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('xserver_public_verification=staged', run.stdout)

    def test_metric_redirect_cannot_pass_for_a_direct_denial(self):
        run = self.run_verification('metrics-redirected')
        self.assertNotEqual(run.returncode, 0)
        self.assertIn('hidden_metrics returned HTTP 308; expected 404.', run.stderr)

    def test_launched_requires_the_japanese_signup_surface_without_submitting_registration(self):
        run = self.run_verification('launched', 'launched')
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('xserver_public_verification=launched', run.stdout)
        run = self.run_verification('wrong-office-language', 'launched')
        self.assertNotEqual(run.returncode, 0)
        self.assertIn('office_signup', run.stderr)

    def test_never_accepts_an_old_ingress_or_the_wrong_signed_source(self):
        for case, message in (('old-dns', 'expected XServer public address'),
                              ('wrong-release', 'expected signed release source')):
            with self.subTest(case=case):
                run = self.run_verification(case)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn(message, run.stderr)

    def test_fails_if_staged_signup_is_public_or_only_returns_a_generic_error(self):
        for case, message in (('cta-before-launch', 'unexpectedly offers public registration'),
                              ('register-is-open', 'returned HTTP 202; expected 503'),
                              ('generic-503', 'explicit closed-registration status')):
            with self.subTest(case=case):
                run = self.run_verification(case)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn(message, run.stderr)

    def test_metrics_still_must_not_be_public(self):
        run = self.run_verification('metrics-exposed')
        self.assertNotEqual(run.returncode, 0)
        self.assertIn('hidden_metrics returned HTTP 200; expected 404', run.stderr)

    def test_unsigned_webhooks_are_never_accepted_during_staging_or_launch(self):
        run = self.run_verification('webhook-is-unsigned')
        self.assertNotEqual(run.returncode, 0)
        self.assertIn('telegram_webhook_guard returned HTTP 204; expected 401', run.stderr)


if __name__ == '__main__':
    unittest.main()
