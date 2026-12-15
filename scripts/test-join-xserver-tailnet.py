import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name('join-xserver-tailnet.sh')
JWT = 'synthetic.header.signature'
MOCK = '''#!/usr/bin/env python3
import json, os, pathlib, socket, sys

name, *args = sys.argv
command = pathlib.Path(name).name
with open(os.environ['MOCK_TRACE'], 'a') as trace:
    trace.write(json.dumps([command, *args]) + '\\n')
if command == 'curl':
    if '--output' in args:
        pathlib.Path(args[args.index('--output') + 1]).touch()
    else:
        assert 'Authorization: Bearer synthetic-request-credential' in sys.stdin.read()
        print('{"value":"synthetic.header.signature"}')
elif command == 'sha256sum':
    sys.stdin.read()
    sys.exit(int(os.environ.get('MOCK_BAD_CHECKSUM', '0')))
elif command == 'tar':
    target = pathlib.Path(args[args.index('--directory') + 1])
    for item in args[-2:]:
        binary = target / item
        binary.parent.mkdir(exist_ok=True)
        binary.touch()
        binary.chmod(0o700)
elif command == 'sudo':
    if args[0] == 'systemd-run':
        path = next(arg.split('=', 1)[1] for arg in args if arg.startswith('--socket='))
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(path)
    elif 'up' in args:
        token = next(arg.split('file:', 1)[1] for arg in args if arg.startswith('--id-token=file:'))
        assert pathlib.Path(token).read_text() == 'synthetic.header.signature'
        assert pathlib.Path(token).stat().st_mode & 0o777 == 0o600
    elif 'status' in args:
        print('{"BackendState":"Running","Self":{"Tags":["tag:rcg-xserver-ci"]}}')
    elif 'prefs' in args:
        print(json.dumps(dict(RouteAll=os.environ.get('MOCK_ALLOW_ROUTES') == '1',
                              CorpDNS=False, RunSSH=False, ShieldsUp=True)))
'''


class JoinTest(unittest.TestCase):
    def setUp(self):
        self.workspace = self.enterContext(tempfile.TemporaryDirectory(prefix='rcg-ts-'))
        root = Path(self.workspace)
        mock_dir = root / 'bin'
        mock_dir.mkdir()
        stub = mock_dir / 'mock'
        stub.write_text(MOCK)
        stub.chmod(0o700)
        for name in ('curl', 'sha256sum', 'tar', 'sudo'):
            (mock_dir / name).symlink_to(stub)
        self.trace = root / 'trace.log'
        self.env = dict(
            os.environ, PATH=f'{mock_dir}:{os.environ["PATH"]}',
            RUNNER_OS='Linux', RUNNER_ARCH='X64', RUNNER_TEMP=self.workspace,
            XSERVER_TAILSCALE_CLIENT_ID='synthetic-client',
            XSERVER_TAILSCALE_AUDIENCE='api.tailscale.com/synthetic-client',
            ACTIONS_ID_TOKEN_REQUEST_URL='https://token.actions.githubusercontent.com/example?api-version=2.0',
            ACTIONS_ID_TOKEN_REQUEST_TOKEN='synthetic-request-credential',
            GITHUB_RUN_ID='123', GITHUB_RUN_ATTEMPT='1', MOCK_TRACE=str(self.trace),
        )

    def invoke(self, operation, **updates):
        return subprocess.run(
            ['bash', str(SCRIPT), operation], env=self.env | updates,
            text=True, capture_output=True, timeout=10,
        )

    def test_join_verifies_archive_uses_ephemeral_token_and_leaves(self):
        result = self.invoke('join')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((Path(self.workspace) / 'rcg-xserver-tailnet' / 'id-token').exists())
        self.assertEqual(self.invoke('leave').returncode, 0)
        raw = self.trace.read_text()
        self.assertNotIn(JWT, raw + result.stdout + result.stderr)
        self.assertNotIn('synthetic-request-credential', raw + result.stdout + result.stderr)
        calls = [json.loads(line) for line in raw.splitlines()]
        up = next(args for args in calls if 'up' in args)
        self.assertEqual([arg for arg in up if arg.startswith('--accept-routes')], ['--accept-routes=false'])
        self.assertIn('--accept-dns=false', up)
        self.assertIn('--advertise-tags=tag:rcg-xserver-ci', up)
        self.assertIn('--client-id=synthetic-client?preauthorized=true&ephemeral=true', up)
        self.assertIn(['sudo', 'systemctl', 'stop', 'rcg-xserver-tailnet.service'], calls)

    def test_checksum_failure_precedes_token_request_and_daemon_start(self):
        result = self.invoke('join', MOCK_BAD_CHECKSUM='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('checksum mismatch', result.stderr)
        self.assertNotIn('githubusercontent', self.trace.read_text())
        self.assertNotIn('systemd-run', self.trace.read_text())

    def test_fails_closed_when_routes_are_active(self):
        result = self.invoke('join', MOCK_ALLOW_ROUTES='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('unexpected deployment node network settings', result.stderr)
        self.assertFalse((Path(self.workspace) / 'rcg-xserver-tailnet' / 'id-token').exists())


if __name__ == '__main__':
    unittest.main()
