import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


script = Path(__file__).with_name('xserver-canary-checkpoint.py')
spec = importlib.util.spec_from_file_location('canary_checkpoint', script)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

COMMIT = '1' * 40
SOURCE = '2' * 40
ORIGIN = 'https://node.example.ts.net:10000'
IMAGE = 'ghcr.io/radium0090/compute-gateway:v0.0.0@sha256:' + '3' * 64


class CanaryCheckpointTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.release = self.root / 'releases' / COMMIT
        self.record = self.release / tool.CHECKPOINT
        for name in ('docker-compose.yml', 'deploy/xserver/compose.yaml',
                     'deploy/xserver/private-canary.compose.yaml', 'deploy/xserver/public-office.compose.yaml',
                     'deploy/xserver/Caddyfile',
                     'deploy/compose/rax-compute-gateway.yaml'):
            path = self.release / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('synthetic profile')
        self.runtime = self.root / 'shared/production.env'
        self.runtime.parent.mkdir()
        self.runtime.write_text('SYNTHETIC_VALUE=never-persist-this-value\n')
        self.runtime.chmod(0o600)
        (self.release / '.env').symlink_to(self.runtime)
        self.secret = self.release / '.private-canary-webhook-secret'
        self.secret.write_text('synthetic-telegram-fixture')
        self.secret.chmod(0o600)
        self.gateway = {
            'id': 'gateway-fixture', 'started': '2026-12-14T14:00:00Z',
            'image': IMAGE, 'revision': SOURCE, 'version': 'v0.0.0',
            'image_id': 'sha256:' + '4' * 64, 'directory': str(self.release),
            'health': 'healthy', 'running': True, 'ports': tool.PRIVATE_PORT,
        }
        self.retained = {service: {**self.gateway, 'id': service, 'ports': None} for service in tool.RETAIN}
        inspector = patch.object(tool, 'inspect_container', side_effect=self.container)
        inspector.start()
        self.addCleanup(inspector.stop)

    def container(self, name):
        return self.gateway if name == 'gateway' else self.retained[name]

    def snapshot(self):
        return tool.snapshot(self.root, COMMIT, IMAGE, SOURCE, ORIGIN)

    def test_records_the_exact_signed_canary_without_persisting_secrets(self):
        state = self.snapshot()
        self.assertEqual(state['image'], IMAGE)
        self.assertEqual(state['source'], SOURCE)
        self.assertEqual(state['private_origin'], ORIGIN)
        self.assertEqual(set(state['retained']), set(tool.RETAIN))
        tool.validate_or_record(self.record, state, True)
        saved = self.record.read_text()
        self.assertEqual(self.record.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(saved), state)
        self.assertNotIn('never-persist-this-value', saved)
        self.assertNotIn('synthetic-telegram-fixture', saved)
        tool.validate_or_record(self.record, self.snapshot(), False)

    def test_check_does_not_create_a_missing_record(self):
        with self.assertRaisesRegex(tool.Refused, 'missing'):
            tool.validate_or_record(self.record, self.snapshot(), False)
        self.assertFalse(self.record.exists())

    def test_refuses_to_overwrite_a_checkpoint_after_a_retained_service_restarts(self):
        initial = self.snapshot()
        tool.validate_or_record(self.record, initial, True)
        self.retained['redis']['started'] = '2026-12-14T14:02:00Z'
        for record in (True, False):
            with self.subTest(record=record), self.assertRaisesRegex(tool.Refused, 'does not match'):
                tool.validate_or_record(self.record, self.snapshot(), record)
        self.assertEqual(json.loads(self.record.read_text()), initial)

    def test_refuses_later_changes_to_runtime_compose_overlay_or_secret(self):
        baseline = self.snapshot()
        tool.validate_or_record(self.record, baseline, True)
        mutations = [self.runtime, self.secret, self.root / 'shared/compose.shared-host.yaml']
        for path in mutations:
            with self.subTest(path=path.name):
                original = path.read_bytes() if path.exists() else None
                path.write_text('changed')
                with self.assertRaisesRegex(tool.Refused, 'does not match'):
                    tool.validate_or_record(self.record, self.snapshot(), False)
                if original is None:
                    path.unlink()
                else:
                    path.write_bytes(original)

    def test_refuses_old_or_public_gateway_and_changed_signed_source(self):
        for field, value in (
            ('image', 'rax-compute-gateway:legacy'), ('revision', 'c' * 40),
            ('ports', {}), ('health', 'starting'), ('directory', str(self.root / 'other')),
        ):
            with self.subTest(field=field):
                previous = self.gateway[field]
                self.gateway[field] = value
                with self.assertRaisesRegex(tool.Refused, 'dedicated private port'):
                    self.snapshot()
                self.gateway[field] = previous

    def test_refuses_a_published_dependency_or_a_managed_current_release(self):
        self.retained['caddy']['ports'] = {'443/tcp': [{'HostIp': '0.0.0.0', 'HostPort': '443'}]}
        with self.assertRaisesRegex(tool.Refused, 'caddy must be running with no published ports'):
            self.snapshot()
        (self.root / 'current').symlink_to(self.release)
        with self.assertRaisesRegex(tool.Refused, 'managed public release'):
            self.snapshot()

    def test_refuses_loosened_permissions_or_a_checkpoint_symlink(self):
        state = self.snapshot()
        tool.validate_or_record(self.record, state, True)
        self.record.chmod(0o644)
        with self.assertRaisesRegex(tool.Refused, 'unsafe ownership or permissions'):
            tool.validate_or_record(self.record, state, False)
        moved = self.record.rename(self.release / 'moved.json')
        self.record.symlink_to(moved)
        with self.assertRaisesRegex(tool.Refused, 'not a symlink'):
            tool.validate_or_record(self.record, state, True)


if __name__ == '__main__':
    unittest.main()
