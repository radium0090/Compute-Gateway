import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import call, patch


path = Path(__file__).with_name('configure-xserver-telegram-webhook.py')
spec = importlib.util.spec_from_file_location('configure_telegram', path)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

BASE = 'https://node.example.ts.net:8443'
URL = BASE + tool.HOOK
IMAGE = 'ghcr.io/radium0090/compute-gateway:v0.0.0@sha256:' + '1' * 64
TOKEN = 'synthetic fixture, not a bot token'
SECRET = 'a' * 64


class CanaryTests(unittest.TestCase):
    def test_requires_healthy_pinned_image_published_only_on_loopback(self):
        with tempfile.TemporaryDirectory() as root:
            release = Path(root) / 'releases' / ('1' * 40)
            release.mkdir(parents=True)
            safe_root = release.resolve().parents[1]
            fields = [IMAGE, 'healthy', tool.CANARY_PORTS, str(release.resolve())]
            with patch.object(tool, 'ROOT', safe_root), patch.object(tool, 'command') as device:
                device.return_value = '\n'.join(map(json.dumps, fields))
                self.assertEqual(tool.canary_release(IMAGE), release.resolve())
                self.assertIn(
                    '{{json (index .Config.Labels "com.docker.compose.project.working_dir")}}',
                    device.call_args.args[3],
                )
                for index, value in ((0, 'old-image'), (1, 'starting'), (2, {}), (3, root)):
                    with self.subTest(index=index):
                        changed = fields.copy()
                        changed[index] = value
                        device.return_value = '\n'.join(map(json.dumps, changed))
                        with self.assertRaises(tool.Refused):
                            tool.canary_release(IMAGE)

    def test_secret_rejects_world_readable_files_symlinks_and_wrong_formats(self):
        with tempfile.TemporaryDirectory() as root:
            release = Path(root)
            secret = release / '.private-canary-webhook-secret'
            secret.write_text(SECRET + '\n')
            secret.chmod(0o600)
            self.assertEqual(tool.read_secret(release), SECRET)
            secret.chmod(0o644)
            with self.assertRaises(tool.Refused):
                tool.read_secret(release)
            secret.chmod(0o600)
            secret.write_text(SECRET + 'x\n')
            with self.assertRaises(tool.Refused):
                tool.read_secret(release)
            secret.rename(release / 'target')
            secret.symlink_to('target')
            with self.assertRaises(tool.Refused):
                tool.read_secret(release)

    def test_funnel_must_map_only_the_verified_node_to_the_dedicated_edge(self):
        host = 'node.example.ts.net:8443'
        self_status = json.dumps({'Self': {'DNSName': 'node.example.ts.net.'}})
        for target, extra, allowed in (
            ('http://127.0.0.1:18195', {}, True),
            ('http://127.0.0.1:18194', {}, True),
            ('http://127.0.0.1:18195', {'/console': {'Proxy': 'unexpected'}}, True),
            ('http://127.0.0.1:18195', {}, False),
        ):
            with self.subTest(target=target, extra=extra, allowed=allowed):
                status = json.dumps({
                    'AllowFunnel': {host: allowed},
                    'Web': {host: {'Handlers': {'/': {'Proxy': target}, **extra}}},
                })
                with patch.object(tool, 'command', side_effect=[self_status, status]):
                    if target.endswith(':18195') and not extra and allowed:
                        self.assertEqual(tool.webhook_url(), BASE)
                    else:
                        with self.assertRaises(tool.Refused):
                            tool.webhook_url()

    def test_probe_verifies_closed_paths_authentication_and_no_op_update(self):
        with patch.object(tool, 'request', side_effect=[(404, b'')] * 6 + [(401, b''), (204, b'')]) as req:
            tool.check_edge(BASE, SECRET)
        self.assertIn(call(BASE + '/console/', tool.PROBE), req.call_args_list)
        self.assertEqual(req.call_args_list[-2:], [
            call(URL, {'update_id': 0}),
            call(URL, {'update_id': 0}, {'X-Telegram-Bot-Api-Secret-Token': SECRET}),
        ])

    def test_probe_never_sends_secret_when_scope_or_auth_check_fails(self):
        for responses in ([(200, b'')], [(404, b'')] * 6 + [(204, b'')]):
            with patch.object(tool, 'request', side_effect=responses) as req:
                with self.assertRaises(tool.Refused):
                    tool.check_edge(BASE, SECRET)
                self.assertNotIn(SECRET, repr(req.call_args_list))

    def test_readiness_failure_does_not_read_token_or_touch_telegram(self):
        with (
            patch.object(tool.sys, 'argv', [str(path), '--image', IMAGE]),
            patch.object(tool, 'canary_release', side_effect=tool.Refused('not ready')),
            patch.object(tool, 'hidden_token') as entered,
            patch.object(tool, 'telegram') as api,
            patch.object(tool.sys, 'stderr'),
        ):
            self.assertEqual(tool.main(), 1)
            entered.assert_not_called()
            api.assert_not_called()


class TelegramTests(unittest.TestCase):
    def test_another_bots_token_is_never_used_to_change_webhook(self):
        with patch.object(tool, 'telegram', return_value={'username': 'wrong_bot'}) as api:
            with self.assertRaisesRegex(tool.Refused, 'not for'):
                tool.install_webhook(TOKEN, URL, SECRET)
        api.assert_called_once_with(TOKEN, 'getMe')

    def test_existing_unrelated_webhook_is_not_changed(self):
        with patch.object(tool, 'telegram', side_effect=[
            {'username': tool.BOT}, {'url': 'https://other.example/hook'},
        ]) as api:
            with self.assertRaisesRegex(tool.Refused, 'different webhook'):
                tool.install_webhook(TOKEN, URL, SECRET)
        self.assertEqual(api.call_args_list, [call(TOKEN, 'getMe'), call(TOKEN, 'getWebhookInfo')])

    def test_registers_only_messages_and_preserves_pending_updates(self):
        for existing in ('', URL):
            with patch.object(tool, 'telegram', side_effect=[
                {'username': tool.BOT.upper()}, {'url': existing}, True, {'url': URL},
            ]) as api:
                tool.install_webhook(TOKEN, URL, SECRET)
            api.assert_any_call(TOKEN, 'setWebhook', {
                'url': URL, 'secret_token': SECRET, 'allowed_updates': ['message'],
                'drop_pending_updates': False,
            })
            self.assertEqual(api.call_args, call(TOKEN, 'getWebhookInfo'))

    def test_moves_only_from_the_known_canary_and_keeps_pending_updates(self):
        public = 'https://gateway.example.com' + tool.HOOK
        with patch.object(tool, 'telegram', side_effect=[
            {'username': tool.BOT}, {'url': URL}, True, {'url': public},
        ]) as api:
            tool.install_webhook(TOKEN, public, SECRET, trusted_previous=URL)
        api.assert_any_call(TOKEN, 'setWebhook', {
            'url': public, 'secret_token': SECRET, 'allowed_updates': ['message'],
            'drop_pending_updates': False,
        })

    def test_public_probe_checks_the_signed_source_before_sending_secret(self):
        site = 'https://gateway.example.com'
        source = '2' * 40
        with patch.object(tool, 'request', side_effect=[(404, b''), (401, b''), (204, b'')]) as req:
            tool.check_public_edge(site, source, SECRET)
        self.assertEqual(req.call_args_list, [
            call(site + '/metrics', expected_source=source),
            call(site + tool.HOOK, tool.PROBE, expected_source=source),
            call(site + tool.HOOK, tool.PROBE, {'X-Telegram-Bot-Api-Secret-Token': SECRET},
                 expected_source=source),
        ])
        with patch.object(tool, 'request', side_effect=tool.Refused('unexpected release')) as req:
            with self.assertRaises(tool.Refused):
                tool.check_public_edge(site, source, SECRET)
            self.assertNotIn(SECRET, repr(req.call_args_list))

    def test_public_registration_receipt_has_no_secrets_and_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as root:
            release = Path(root)
            public = 'https://gateway.example.com' + tool.HOOK
            tool.record_public_hook(release, '3' * 32, IMAGE, public)
            record = release / '.public-telegram-confirmed.json'
            self.assertEqual(record.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(record.read_text()), {'stage_id': '3' * 32, 'image': IMAGE, 'url': public})
            tool.record_public_hook(release, '3' * 32, IMAGE, public)
            with self.assertRaisesRegex(tool.Refused, 'incompatible'):
                tool.record_public_hook(release, '4' * 32, IMAGE, public)

    def test_unconfirmed_webhook_is_not_reported_as_ready(self):
        with patch.object(tool, 'telegram', side_effect=[
            {'username': tool.BOT}, {'url': ''}, True, {'url': ''},
        ]):
            with self.assertRaisesRegex(tool.Refused, 'did not confirm'):
                tool.install_webhook(TOKEN, URL, SECRET)

    def test_bot_api_errors_do_not_echo_the_url_or_token(self):
        with patch.object(tool, 'request', return_value=(401, TOKEN.encode())):
            with self.assertRaises(tool.Refused) as caught:
                tool.telegram(TOKEN, 'getMe')
        self.assertNotIn(TOKEN, str(caught.exception))
        self.assertIsNone(tool.NoRedirect().redirect_request(None, None, 302, '', {}, URL))


if __name__ == '__main__':
    unittest.main()
