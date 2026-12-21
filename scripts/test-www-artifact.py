"""Offline tests: no cloud credentials, production writes, or external network calls."""
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('upload', ROOT / 'scripts/package-www-artifact.py')
upload = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upload)
SHA = 'a' * 40


class ArtifactTests(unittest.TestCase):
    def make_dist(self, root, sha=SHA):
        dist = root / 'dist'
        for name, body in {
            '.well-known/deploy-sha.txt': sha + '\n',
            'index.html': '京ICP备2021017602号-1 京公网安备11010802035175号',
            'resources/index.html': '校园VC 资源中心',
            'learn/crypto-vc/index.html': '加密创投教程',
            'learn/digital-startup/index.html': '数字创业教程',
        }.items():
            path = dist / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(body)
        return dist

    def receive(self, root, archive, digest, sha=SHA):
        # Exercise the real receiver with curl replaced by a local file copy.
        source = (ROOT / 'scripts/xyvc-sync.sh').read_text()
        helper = source[source.index('prepare_release_artifact() {'):source.index('WORK_DIR=')]
        env = dict(os.environ, WORK_DIR=str(root), FIXTURE=str(archive))
        shell = '''set -euo pipefail
curl() { cp "$FIXTURE" "$WORK_DIR/release.tar.gz"; }
''' + helper + '\nprepare_release_artifact https://example.test/release "$1" "$2" "$3"'
        return subprocess.run(['bash', '-c', shell, '_', digest, sha, str(root / 'received')],
                              env=env, text=True, capture_output=True)

    def test_complete_release_and_wrong_digest_or_commit(self):
        for failure in ('none', 'digest', 'commit'):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                archive = root / 'fixture.tar.gz'
                digest = upload.package_release(self.make_dist(root), archive, SHA)
                result = self.receive(root, archive, '0' * 64 if failure == 'digest' else digest,
                                      'b' * 40 if failure == 'commit' else SHA)
                self.assertEqual(result.returncode == 0, failure == 'none', result.stderr)
                if failure == 'none':
                    self.assertEqual((root / 'received/.well-known/deploy-sha.txt').read_text().strip(), SHA)
                if failure == 'digest':
                    self.assertFalse((root / 'received').exists())

    def test_unsafe_archives_rejected_before_extraction(self):
        for kind in ('parent', 'absolute', 'symlink', 'hardlink'):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                archive = root / 'fixture.tar.gz'
                with tarfile.open(archive, 'w:gz') as output:
                    item = tarfile.TarInfo('../escaped' if kind == 'parent' else
                                           '/tmp/xyvc-escaped' if kind == 'absolute' else 'link')
                    if kind in ('symlink', 'hardlink'):
                        item.type = tarfile.SYMTYPE if kind == 'symlink' else tarfile.LNKTYPE
                        item.linkname = '/etc/passwd'
                        output.addfile(item)
                    else:
                        item.size = 1
                        output.addfile(item, io.BytesIO(b'x'))
                digest = hashlib.sha256(archive.read_bytes()).hexdigest()
                result = self.receive(root, archive, digest)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((root / 'received').exists())

    def test_packer_rejects_links_and_wrong_commit(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            dist = self.make_dist(root)
            with self.assertRaises(ValueError):
                upload.package_release(dist, root / 'out.tar.gz', 'b' * 40)
            (dist / 'link').symlink_to('/etc/passwd')
            with self.assertRaises(ValueError):
                upload.package_release(dist, root / 'out.tar.gz', SHA)

    def test_receiver_failure_preserves_live_tree(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            live = root / 'www/xiaoyuanvc'
            live.mkdir(parents=True)
            (live / 'index.html').write_text('previous release')
            source = (ROOT / 'scripts/xyvc-sync.sh').read_text()
            source = source.replace('/var/www', str(root / 'www')).replace('/tmp/xyvc-sync.', str(root / 'xyvc-sync.'))
            source = source.replace('MIN_FREE_KB=1048576', 'MIN_FREE_KB=0')
            bin_dir = root / 'bin'
            bin_dir.mkdir()
            curl = bin_dir / 'curl'
            curl.write_text('#!/bin/sh\nexit 28\n')
            curl.chmod(0o755)
            env = dict(os.environ, PATH=str(bin_dir) + ':' + os.environ['PATH'],
                       XYVC_GITHUB_SHA=SHA, XYVC_ARTIFACT_URL='https://example.test/release',
                       XYVC_ARTIFACT_SHA256='0' * 64)
            result = subprocess.run(['bash', '-c', source], env=env, text=True, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual((live / 'index.html').read_text(), 'previous release')
            self.assertEqual(list((root / 'www').glob('.xyvc-*')), [])

    def test_successful_swap_and_smoke_failure_rollback(self):
        for smoke_failure in (False, True):
            with self.subTest(smoke_failure=smoke_failure), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                live = root / 'www/xiaoyuanvc'
                live.mkdir(parents=True)
                (live / 'index.html').write_text('previous release')
                archive = root / 'fixture.tar.gz'
                digest = upload.package_release(self.make_dist(root), archive, SHA)
                source = (ROOT / 'scripts/xyvc-sync.sh').read_text()
                source = source.replace('/var/www', str(root / 'www')).replace('/tmp/xyvc-sync.', str(root / 'xyvc-sync.'))
                source = source.replace('MIN_FREE_KB=1048576', 'MIN_FREE_KB=0')
                source = source.replace('\napply_www_redirects\n', '\n: # no production nginx in offline tests\n')
                bin_dir = root / 'bin'
                bin_dir.mkdir()
                curl = bin_dir / 'curl'
                curl.write_text('''#!/usr/bin/env bash
set -eu
output=''
for ((i=1; i<=$#; i++)); do
  if [[ "${!i}" == --output ]]; then j=$((i+1)); output="${!j}"; fi
done
if [[ " $* " == *example.test/release* ]]; then cp "$FIXTURE" "$output"; exit 0; fi
if [[ "$SMOKE_FAILURE" == true ]]; then printf 500; exit 0; fi
if [[ " $* " == *deployment-smoke-missing* ]]; then printf 404; exit 0; fi
case "${!#}" in
  */resources/) cat "$LIVE_RESOURCES_INDEX" > "$output"; printf 200; exit 0 ;;
  */resources.html|*/resources/*) printf 301; exit 0 ;;
esac
printf '京ICP备2021017602号-1 加密创投教程 数字创业教程' > "$output"
printf 200
''')
                curl.chmod(0o755)
                env = dict(os.environ, PATH=str(bin_dir) + ':' + os.environ['PATH'], FIXTURE=str(archive),
                           LIVE_RESOURCES_INDEX=str(live / 'resources/index.html'),
                           SMOKE_FAILURE=str(smoke_failure).lower(), XYVC_GITHUB_SHA=SHA,
                           XYVC_ARTIFACT_URL='https://example.test/release', XYVC_ARTIFACT_SHA256=digest)
                result = subprocess.run(['bash', '-c', source], env=env, text=True, capture_output=True)
                self.assertEqual(result.returncode == 0, not smoke_failure, result.stderr)
                if smoke_failure:
                    self.assertEqual((live / 'index.html').read_text(), 'previous release')
                    self.assertIn('Previous release restored', result.stderr)
                else:
                    self.assertIn('DONE-SYNC', result.stdout)
                    self.assertEqual((live / '.well-known/deploy-sha.txt').read_text().strip(), SHA)

    def run_apply_redirects(self, root, nginx_dir, work_dir, nginx_t_exit=0, reload_exit=0):
        source = (ROOT / 'scripts/xyvc-sync.sh').read_text()
        helper = source[source.index('WWW_REDIRECTS_CONF='):source.index('\necho "[1/6]')]
        helper = helper.replace('/etc/nginx', str(nginx_dir))
        bin_dir = root / 'bin'
        bin_dir.mkdir(exist_ok=True)
        (bin_dir / 'nginx').write_text(
            '#!/usr/bin/env bash\n'
            'if [[ "${1:-}" == "-t" ]]; then exit "${MOCK_NGINX_T_EXIT:-0}"; fi\n'
            'if [[ "${1:-}" == "-s" && "${2:-}" == "reload" ]]; then exit "${MOCK_RELOAD_EXIT:-0}"; fi\n'
            'exit 0\n'
        )
        (bin_dir / 'nginx').chmod(0o755)
        (bin_dir / 'systemctl').write_text('#!/usr/bin/env bash\nexit "${MOCK_RELOAD_EXIT:-0}"\n')
        (bin_dir / 'systemctl').chmod(0o755)
        shell = (
            'set -euo pipefail\n'
            'PRESERVE_REDIRECT_WORK=0\n'
            + helper
            + '\napply_www_redirects\n'
            + 'echo "PRESERVE_REDIRECT_WORK=$PRESERVE_REDIRECT_WORK"\n'
        )
        env = dict(
            os.environ,
            PATH=str(bin_dir) + ':' + os.environ['PATH'],
            WORK_DIR=str(work_dir),
            MOCK_NGINX_T_EXIT=str(nginx_t_exit),
            MOCK_RELOAD_EXIT=str(reload_exit),
        )
        return subprocess.run(['bash', '-c', shell], env=env, text=True, capture_output=True)

    def test_www_redirects_apply_and_recoverability(self):
        # 1. First install + success, and failure rollbacks (nginx -t / reload)
        for fail_mode in ('none', 'nginx_t', 'reload'):
            with self.subTest(case='first_install', fail_mode=fail_mode), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                nginx_dir = root / 'nginx'
                nginx_dir.mkdir()
                work_dir = root / 'work'
                work_dir.mkdir()
                www_conf = nginx_dir / 'www.conf'
                www_conf.write_text('server {\n    server_name www.xiaoyuanvc.com;\n}\n')
                res = self.run_apply_redirects(
                    root, nginx_dir, work_dir,
                    nginx_t_exit=1 if fail_mode == 'nginx_t' else 0,
                    reload_exit=1 if fail_mode == 'reload' else 0,
                )
                self.assertEqual(res.returncode, 0, res.stderr)
                redirects_conf = nginx_dir / 'xyvc-www-redirects.conf'
                if fail_mode == 'none':
                    self.assertIn('已生效', res.stdout)
                    self.assertTrue(redirects_conf.exists())
                    self.assertIn(f'include {redirects_conf};', www_conf.read_text())
                else:
                    self.assertNotIn('已生效', res.stdout)
                    self.assertFalse(redirects_conf.exists())
                    self.assertNotIn('include ', www_conf.read_text())

        # 2. Existing include + nginx -t / reload failure preserves prior rules
        for fail_mode in ('nginx_t', 'reload'):
            with self.subTest(case='existing_include', fail_mode=fail_mode), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                nginx_dir = root / 'nginx'
                nginx_dir.mkdir()
                work_dir = root / 'work'
                work_dir.mkdir()
                redirects_conf = nginx_dir / 'xyvc-www-redirects.conf'
                redirects_conf.write_text('# OLD_RULE_MARKER\n')
                www_conf = nginx_dir / 'www.conf'
                www_conf.write_text(f'server {{\n    server_name www.xiaoyuanvc.com;\n    include {redirects_conf};\n}}\n')
                res = self.run_apply_redirects(
                    root, nginx_dir, work_dir,
                    nginx_t_exit=1 if fail_mode == 'nginx_t' else 0,
                    reload_exit=1 if fail_mode == 'reload' else 0,
                )
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertNotIn('已生效', res.stdout)
                self.assertEqual(redirects_conf.read_text(), '# OLD_RULE_MARKER\n')
                self.assertIn(f'include {redirects_conf};', www_conf.read_text())

        # 3. Rollback write-back failure fails explicitly and preserves backup
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            nginx_dir = root / 'nginx'
            nginx_dir.mkdir()
            work_dir = root / 'work'
            work_dir.mkdir()
            redirects_conf = nginx_dir / 'xyvc-www-redirects.conf'
            redirects_conf.write_text('# OLD_RULE_MARKER\n')
            www_conf = nginx_dir / 'www.conf'
            www_conf.write_text(f'server {{\n    server_name www.xiaoyuanvc.com;\n    include {redirects_conf};\n}}\n')
            # Make redirects_conf read-only and nginx_dir non-writable? No: if redirects_conf is 0o444 and dir is 0o555 cp fails;
            # Instead test write-back failure by making cp fail when restoring redirects_conf:
            source = (ROOT / 'scripts/xyvc-sync.sh').read_text()
            helper = source[source.index('WWW_REDIRECTS_CONF='):source.index('\necho "[1/6]')]
            helper = helper.replace('/etc/nginx', str(nginx_dir))
            bin_dir = root / 'bin'
            bin_dir.mkdir()
            (bin_dir / 'nginx').write_text('#!/usr/bin/env bash\nexit 1\n')
            (bin_dir / 'nginx').chmod(0o755)
            (bin_dir / 'systemctl').write_text('#!/usr/bin/env bash\nexit 0\n')
            (bin_dir / 'systemctl').chmod(0o755)
            shell = (
                'set -euo pipefail\n'
                'PRESERVE_REDIRECT_WORK=0\n'
                + helper
                + '\nrestore_www_redirects_state "$1" 1 "$2/missing.bak" 1 ""\n'
            )
            res = subprocess.run(
                ['bash', '-c', shell, '_', str(www_conf), str(work_dir)],
                env=dict(os.environ, PATH=str(bin_dir) + ':' + os.environ['PATH'], WORK_DIR=str(work_dir)),
                encoding='utf-8', errors='replace', capture_output=True,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn('ERROR: 无法恢复原规则文件', res.stderr)

    def test_www_redirect_request_uri_regexes(self):
        source = (ROOT / 'scripts/xyvc-sync.sh').read_text()
        rules = [
            (re.compile(m.group(1)), m.group(2))
            for m in re.finditer(r'if \(\$request_uri ~ (\S+)\) \{ return 301 ([^;]+); \}', source)
        ]
        self.assertGreaterEqual(len(rules), 8)

        def simulate(uri):
            q_idx = uri.find('?')
            args = uri[q_idx + 1:] if q_idx >= 0 else ''
            is_args = '?' if args else ''
            for pattern, target in rules:
                match = pattern.search(uri)
                if match:
                    out = target.replace('$1', match.group(1) if match.lastindex else '')
                    return out.replace('$is_args', is_args).replace('$args', args)
            return None

        self.assertEqual(simulate('/student.html'), '/student')
        self.assertEqual(simulate('/student.html?utm=1&next=a.html'), '/student?utm=1&next=a.html')
        self.assertIsNone(simulate('/student?next=foo.html'))
        self.assertEqual(simulate('/learn/digital-startup/chapter-1.html?ref=1'), '/learn/digital-startup/chapter-1?ref=1')
        self.assertIsNone(simulate('/learn/digital-startup/chapter-1?next=x.html'))
        self.assertEqual(simulate('/learn/crypto-vc/start/chapter1-overview/index.html?a=1'), '/learn/crypto-vc/start/chapter1-overview/?a=1')
        self.assertIsNone(simulate('/learn/crypto-vc/start/chapter1-overview/?ref=index.html'))
        self.assertEqual(simulate('/index.html?a=1'), '/?a=1')
        self.assertEqual(simulate('/resources.html?a=1'), '/resources/?a=1')
        self.assertEqual(simulate('/resources/podcast.html?a=1'), '/resources/?a=1')
        self.assertIsNone(simulate('//evil.com/foo.html'))
        self.assertIsNone(simulate('//evil.com/index.html'))
        self.assertIsNone(simulate('/unknown-missing-page'))

    def test_www_legacy_crypto_and_subpath_rewrites(self):
        source = (ROOT / 'scripts/xyvc-sync.sh').read_text()
        rewrites = [
            (re.compile(m.group(1)), m.group(2))
            for m in re.finditer(r'rewrite\s+(\S+)\s+(\S+)\s+permanent;', source)
        ]
        self.assertGreaterEqual(len(rewrites), 9)

        def simulate_rewrite(path):
            for pattern, target in rewrites:
                match = pattern.search(path)
                if match:
                    out = target
                    if match.lastindex:
                        out = out.replace('$1', match.group(1))
                    return out
            return None

        self.assertEqual(
            simulate_rewrite('/learn/crypto-vc/start/bitcoin-introduction'),
            '/learn/crypto-vc/start/chapter1-overview/',
        )
        self.assertEqual(
            simulate_rewrite('/learn/crypto-vc/start/wallet-basics/'),
            '/learn/crypto-vc/start/chapter2-overview/',
        )
        self.assertEqual(
            simulate_rewrite('/learn/crypto-vc/start/ethereum'),
            '/learn/crypto-vc/advanced/chapter3-overview/',
        )
        self.assertEqual(
            simulate_rewrite('/learn/crypto-vc/advanced/defi-basics/'),
            '/learn/crypto-vc/advanced/chapter4-overview/',
        )
        self.assertEqual(
            simulate_rewrite('/learn/crypto-vc/advanced/ai-agents'),
            '/learn/crypto-vc/advanced/chapter5-overview/',
        )
        self.assertEqual(
            simulate_rewrite('/digital-startup/chapter-1.html'),
            '/learn/digital-startup/chapter-1',
        )
        self.assertEqual(
            simulate_rewrite('/crypto-vc/start/chapter1-overview/'),
            '/learn/crypto-vc/start/chapter1-overview/',
        )
        self.assertIsNone(simulate_rewrite('/learn/crypto-vc/start/chapter1-overview/'))


if __name__ == '__main__':
    unittest.main()
