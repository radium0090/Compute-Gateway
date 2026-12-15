import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


script = Path(__file__).with_name('xserver-first-public.py')
spec = importlib.util.spec_from_file_location('first_public_stage', script)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

ARGS = SimpleNamespace(
    operation='stage', root=Path('/opt/fixture'), commit='1' * 40, source='2' * 40,
    image='ghcr.io/radium0090/compute-gateway:v0.0.0@sha256:' + '3' * 64,
    origin='https://node.example.ts.net:10000', api='api.example.com', site='gateway.example.com',
    guest_ip='192.0.2.15',
)
RELEASE = ARGS.root / 'releases' / ARGS.commit
CADDY_IMAGE = 'caddy:2.0.0@sha256:' + '4' * 64
EXPECTED_ID = 'sha256:' + '5' * 64


def profile(private):
    services = {name: {} for name in tool.DEPENDENCIES}
    services['gateway'] = {
        'image': ARGS.image,
        'networks': {'default': None, 'gateway-egress': {'gw_priority': 1}},
        'ports': [{'target': 8080, 'published': '18194', 'host_ip': '127.0.0.1'}] if private else [],
        'environment': {
            'RCG_CONSOLE_REGISTRATION_ENABLED': 'true' if private else 'false',
            'RCG_CONSOLE_ORIGIN': ARGS.origin if private else f'https://{ARGS.site}',
            'RCG_ADMIN_ORIGIN': ARGS.origin if private else f'https://{ARGS.api}',
            'RCG_OFFICE_TRIAL_ENABLED': 'true',
            'RCG_OFFICE_TRIAL_MODEL': 'rax/fast',
            'RCG_OFFICE_TELEGRAM_USERNAME': 'rs_demo_helper_bot',
            'RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET': 'synthetic-fixture-only',
        },
    }
    services['caddy'] = {
        'image': CADDY_IMAGE,
        'networks': {'default': {'ipv4_address': '10.249.254.2'}, 'edge-egress': {'gw_priority': 1}},
        'ports': [] if private else [{'target': port, 'published': str(port), 'host_ip': ARGS.guest_ip}
                                     for port in (80, 443)],
        'environment': {'RCG_XSERVER_RELEASE_SOURCE_SHA': ARGS.source,
                        'RCG_API_HOST': ARGS.api, 'RCG_SITE_HOST': ARGS.site},
    }
    egress = {name: {'driver': 'bridge', 'driver_opts': {'com.docker.network.driver.mtu': '1400'}}
              for name in ('gateway-egress', 'edge-egress')}
    return {'name': tool.PROJECT, 'services': services, 'networks': {'default': {}, **egress}}


def receipt():
    return {'schema': 1, 'environment': 'xserver-production', 'image': ARGS.image,
            'source': ARGS.source, 'commit': ARGS.commit,
            'evidence': {name: f'acceptance/20261215/{name}' for name in tool.GATES}}


class FirstPublicProfileTests(unittest.TestCase):
    def test_only_exact_release_with_all_live_gate_evidence_may_stage(self):
        tool.approval_passes(receipt(), ARGS)
        for field in ('image', 'source', 'commit', 'environment'):
            with self.subTest(field=field), self.assertRaises(tool.Refused):
                tool.approval_passes({**receipt(), field: 'different'}, ARGS)
        missing = receipt()
        missing['evidence'].pop('gemini')
        with self.assertRaisesRegex(tool.Refused, 'complete acceptance'):
            tool.approval_passes(missing, ARGS)

    def test_keeps_signup_and_datastores_private_while_staging(self):
        tool.validate_profiles(ARGS, profile(True), profile(False))
        for kind in ('signup-enabled', 'wrong-origin', 'redis-public', 'private-caddy-public', 'network-changed',
                     'office-model-changed'):
            private, public = profile(True), profile(False)
            if kind == 'signup-enabled':
                public['services']['gateway']['environment']['RCG_CONSOLE_REGISTRATION_ENABLED'] = 'true'
            elif kind == 'wrong-origin':
                public['services']['gateway']['environment']['RCG_ADMIN_ORIGIN'] = ARGS.origin
            elif kind == 'redis-public':
                public['services']['redis']['ports'] = [6379]
            elif kind == 'private-caddy-public':
                private['services']['caddy']['ports'] = [443]
            elif kind == 'network-changed':
                public['networks'] = {'other-network': {}}
            else:
                public['services']['gateway']['environment']['RCG_OFFICE_TRIAL_MODEL'] = 'wrong-model'
            with self.subTest(kind=kind), self.assertRaises(tool.Refused):
                tool.validate_profiles(ARGS, private, public)

    def test_refuses_an_egress_change_or_shared_edge_route(self):
        private, public = profile(True), profile(False)
        public['networks']['gateway-egress']['driver_opts']['com.docker.network.driver.mtu'] = '1500'
        with self.assertRaisesRegex(tool.Refused, 'egress network or MTU'):
            tool.validate_profiles(ARGS, private, public)
        public = profile(False)
        public['services']['caddy']['networks']['gateway-egress'] = {'gw_priority': 1}
        with self.assertRaisesRegex(tool.Refused, 'egress network or MTU'):
            tool.validate_profiles(ARGS, private, public)
        public = profile(False)
        public['services']['postgres']['networks'] = {'default': None, 'gateway-egress': None}
        with self.assertRaisesRegex(tool.Refused, 'retained service'):
            tool.validate_profiles(ARGS, private, public)

    def test_rollback_refuses_unrelated_container_before_stopping_anything(self):
        saved = {'old_caddy': 'old-caddy'}
        names = f'{tool.PROJECT}-gateway-1\n'
        unrecognized = {'directory': '/opt/something-else', 'image': ARGS.image}
        public, private = Mock(), Mock()
        with patch.object(tool, 'run', return_value=names), patch.object(
            tool.checkpoint, 'inspect_container', return_value=unrecognized,
        ):
            with self.assertRaisesRegex(tool.Refused, 'unrecognized gateway'):
                tool.switch_back(ARGS, RELEASE, RELEASE / tool.JOURNAL, saved,
                                 profile(False)['services']['caddy'], private, public)
        public.assert_not_called()
        private.assert_not_called()

    @unittest.skipUnless(os.environ.get('RCG_TEST_PUBLIC_PROFILE'), 'requires rendered Compose fixtures')
    def test_actual_compose_profiles_match_the_stage_and_rollback_contract(self):
        options = SimpleNamespace(**{
            **vars(ARGS), 'api': 'api.rax-digital.com', 'site': 'gateway.rax-digital.com',
        })
        private = json.loads(Path(os.environ['RCG_TEST_PRIVATE_PROFILE']).read_text())
        public = json.loads(Path(os.environ['RCG_TEST_PUBLIC_PROFILE']).read_text())
        edge = tool.validate_profiles(options, private, public)
        self.assertEqual({p['published'] for p in edge['ports']}, {'80', '443'})
        self.assertTrue(all(p['host_ip'] == ARGS.guest_ip and p['protocol'] == 'tcp' for p in edge['ports']))
        launched = json.loads(Path(os.environ['RCG_TEST_LAUNCHED_PROFILE']).read_text())
        tool.launch_profiles_differ_only_by_signup(public, launched)


class FirstPublicTransactionTests(unittest.TestCase):
    def setUp(self):
        self.retained = {name: {'id': name} for name in tool.DEPENDENCIES}
        self.retained.update({name: name for name in tool.COHOSTED})
        self.baseline = {'release': ARGS.commit, 'image': ARGS.image, 'source': ARGS.source,
                         'private_origin': ARGS.origin, 'inputs_sha256': {'env': 'hash'},
                         'gateway': {'image_id': EXPECTED_ID}, 'retained': {**self.retained,
                         'caddy': {'id': 'old-caddy'}}}
        self.events = []
        self.enter_patches()

    def mocked_compose(self, _args, _release, private):
        def command(*options, **_kwargs):
            self.events.append(('private' if private else 'public', options))
            if options[0] == 'config':
                return json.dumps(profile(private))
            return ''
        return command

    def mocked_run(self, *args, **_kwargs):
        if args[0] == 'curl':
            return '{"status":"ready"}'
        if args[0] == 'docker' and args[1:3] == ('image', 'inspect'):
            return EXPECTED_ID
        if args[0] == tool.sys.executable:
            return ARGS.guest_ip
        raise AssertionError(f'unexpected non-fixture operation {args}')

    def enter_patches(self):
        self.enterContext(patch.object(tool.checkpoint, 'open_input', side_effect=lambda *_a, **_k: io.StringIO(json.dumps(self.baseline))))
        self.enterContext(patch.object(tool.checkpoint, 'fingerprints', return_value={'env': 'hash'}))
        self.enterContext(patch.object(tool.checkpoint, 'snapshot', return_value=self.baseline))
        self.approval = self.enterContext(patch.object(tool, 'read_approval', return_value=receipt()))
        self.enterContext(patch.object(tool, 'compose_runner', side_effect=self.mocked_compose))
        self.enterContext(patch.object(tool, 'retained_state', return_value=self.retained))
        self.enterContext(patch.object(tool, 'run', side_effect=self.mocked_run))
        self.enterContext(patch.object(tool, 'rollback_scope'))
        self.verify = self.enterContext(patch.object(tool, 'verify_public_stage'))
        self.enterContext(patch.object(tool, 'journal_write', side_effect=lambda _path, data, **_kwargs:
                                       self.events.append(('journal', data['state']))))

    def test_stage_arms_rollback_before_touching_only_gateway_and_caddy(self):
        tool.execute(ARGS, RELEASE)
        self.assertEqual(self.events[2], ('journal', 'armed'))
        self.assertEqual(self.events[3], ('public', (
            'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--wait', '--wait-timeout',
            '120', 'gateway', 'caddy',
        )))
        self.assertEqual(self.events[4], ('journal', 'staged'))
        self.verify.assert_called_once()

    def test_failed_public_verification_closes_caddy_first_then_restores_private(self):
        self.verify.side_effect = tool.Refused('edge failed fixture')
        with patch.object(tool.checkpoint, 'inspect_container', side_effect=[
            {'image': ARGS.image, 'health': 'healthy', 'ports': tool.checkpoint.PRIVATE_PORT},
            {'ports': {}, 'running': True},
        ]):
            with self.assertRaisesRegex(tool.Refused, 'edge failed fixture'):
                tool.execute(ARGS, RELEASE)
        self.assertEqual(self.events[4], ('public', ('stop', 'caddy')))
        self.assertEqual(self.events[5][0], 'private')
        self.assertEqual(self.events[5][1][-2:], ('gateway', 'caddy'))
        self.assertEqual(self.events[-1], ('journal', 'rolled_back'))

    def test_no_activation_without_production_evidence(self):
        self.approval.return_value = {}
        with self.assertRaisesRegex(tool.Refused, 'does not identify'):
            tool.execute(ARGS, RELEASE)
        self.assertEqual(self.events, [('private', ('config', '--format', 'json')),
                                       ('public', ('config', '--format', 'json'))])


class LaunchTransactionTests(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(self.temp).resolve()
        self.release = self.root / 'releases' / ARGS.commit
        self.release.mkdir(parents=True)
        self.args = SimpleNamespace(**{**vars(ARGS), 'operation': 'launch', 'root': self.root})
        self.path = self.release / tool.JOURNAL
        self.public = profile(False)
        self.edge = self.public['services']['caddy']
        self.saved = {'identity': tool.identity(self.args), 'state': 'staged', 'stage_id': '6' * 32}
        self.baseline = {'gateway': {'image_id': EXPECTED_ID}}
        self.caddy = {'id': 'caddy-fixture', 'started': 'time-fixture'}
        self.public_compose = Mock()
        self.launched_compose = Mock()
        self.launched_profile = profile(False)
        self.launched_profile['services']['gateway']['environment']['RCG_CONSOLE_REGISTRATION_ENABLED'] = 'true'
        self.launched_compose.return_value = json.dumps(self.launched_profile)
        self.enterContext(patch.object(tool, 'compose_runner', return_value=self.launched_compose))
        self.enterContext(patch.object(tool, 'read_approval', return_value=receipt()))
        self.verify = self.enterContext(patch.object(tool, 'verify_public_stage'))
        self.runtime = self.enterContext(patch.object(tool, 'runtime_signup'))
        self.enterContext(patch.object(tool, 'recognize_staged_gateway'))
        self.enterContext(patch.object(tool.checkpoint, 'inspect_container', return_value=self.caddy))

    def hook(self, **overrides):
        proof = {'stage_id': self.saved['stage_id'], 'image': ARGS.image,
                 'url': f'https://{ARGS.site}/hooks/office/telegram', **overrides}
        path = self.release / tool.PUBLIC_HOOK_RECORD
        path.write_text(json.dumps(proof))
        path.chmod(0o600)

    def transition(self):
        tool.transition_signup(self.args, self.release, self.path, self.saved, self.baseline,
                               self.edge, self.public, self.public_compose)

    def test_missing_or_stale_public_bot_receipt_blocks_signup(self):
        with self.assertRaisesRegex(tool.Refused, 'has not confirmed'):
            self.transition()
        self.hook(stage_id='different-stage')
        with self.assertRaisesRegex(tool.Refused, 'has not confirmed'):
            self.transition()
        self.launched_compose.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_changing_any_setting_other_than_signup_blocks_launch(self):
        self.hook()
        self.launched_profile['services']['gateway']['environment']['RCG_OFFICE_TRIAL_MODEL'] = 'wrong-model'
        self.launched_compose.return_value = json.dumps(self.launched_profile)
        with self.assertRaisesRegex(tool.Refused, 'more than the signup flag'):
            self.transition()
        self.launched_compose.assert_called_once_with('config', '--format', 'json')

    def test_opens_only_gateway_and_writes_managed_metadata_only_after_confirmation(self):
        self.hook()
        self.transition()
        self.launched_compose.assert_called_with('up', '-d', '--no-deps', '--no-build', '--pull', 'never',
                                                 '--wait', '--wait-timeout', '120', 'gateway', timeout=310)
        self.assertEqual(json.loads(self.path.read_text())['state'], 'opening')
        self.assertFalse((self.root / 'current').exists())
        self.saved = json.loads(self.path.read_text())
        self.args.operation = 'confirm-launch'
        self.transition()
        self.assertEqual((self.root / 'current').resolve(), self.release)
        record = (self.release / '.deployment.env').read_text()
        self.assertIn(f'RCG_IMAGE={ARGS.image}\n', record)
        self.assertNotIn('WEBHOOK_SECRET', record)
        self.assertEqual(json.loads(self.path.read_text())['state'], 'launched')

    def test_failed_launch_reverts_only_gateway_without_touching_caddy_or_dns(self):
        self.hook()
        self.runtime.side_effect = [None, tool.Refused('failed after opening'), None]
        with self.assertRaisesRegex(tool.Refused, 'failed after opening'):
            self.transition()
        self.public_compose.assert_called_once_with('up', '-d', '--no-deps', '--no-build', '--pull', 'never',
                                                    '--wait', '--wait-timeout', '120', 'gateway', timeout=310)
        self.assertEqual(json.loads(self.path.read_text())['state'], 'staged')
        self.assertFalse((self.root / 'current').exists())

    def test_cancel_after_external_verification_failure_never_adopts_release(self):
        self.args.operation = 'cancel-launch'
        self.saved.update(state='opening', launch_caddy=self.caddy)
        self.transition()
        self.public_compose.assert_called_once()
        self.assertEqual(json.loads(self.path.read_text())['state'], 'staged')
        self.assertFalse((self.root / 'current').exists())

    def test_failed_signup_restoration_stops_only_the_recognized_gateway(self):
        self.args.operation = 'cancel-launch'
        self.saved.update(state='opening', launch_caddy=self.caddy)
        self.runtime.side_effect = tool.Refused('did not return closed')
        with patch.object(tool, 'run', return_value='ai-office\n'):
            with self.assertRaisesRegex(tool.Refused, 'Gateway was stopped'):
                self.transition()
        self.public_compose.assert_called_with('stop', 'gateway', timeout=100)
        self.assertFalse((self.root / 'current').exists())


if __name__ == '__main__':
    unittest.main()
