import gzip
import os
from pathlib import Path
import re
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parent / 'deploy' / 'nginx'))
import erp_static_gzip as erp

TLS = """server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name mehrbanoo.tazesystem.ir;
    root /var/www/erp-mehrbanoo/current;
    add_header X-Frame-Options "DENY" always;
    # fake } and location /assets/
    location / { try_files $uri $uri/ /index.html; }
}
"""
def other(i):
    return """server {
    listen 443 ssl;
    server_name sub%d-mehrbanoo.tazesystem.ir;
    location / { proxy_pass http://127.0.0.1:8000; }
    set $expression "[:#}]{8}";
}
""" % i
BEFORE = ''.join(other(i) for i in range(5))
AFTER = other(6) + "server { listen 80; server_name mehrbanoo.tazesystem.ir; return 301 https://$host$request_uri; }\n"
SHARED = BEFORE + TLS + AFTER
SAMPLES = {'/assets/index-BSWV6jqv.js': b'const a=1;\n'*200, '/assets/index-WwWo3-7Z.css': b'body {}'*350}


class GzipTests(unittest.TestCase):
    def test_shared_config(self):
        candidate = erp.patch(SHARED)
        self.assertTrue(candidate.startswith(BEFORE))
        self.assertTrue(candidate.endswith(AFTER))
        self.assertEqual(candidate.replace(erp.RULE, ''), SHARED)
        self.assertEqual(candidate.count(erp.MARK), 1)
        self.assertEqual(candidate.count('add_header'), SHARED.count('add_header'))
        self.assertEqual(erp.patch(candidate), candidate)
        self.assertIsNone(erp.patch(BEFORE + AFTER))
        self.assertIn('try_files $uri =404;', candidate)
        self.assertIn('location ~ "' + erp.ASSET + '"', candidate)

    def test_refuse_ambiguous_sites(self):
        for cfg in (TLS + TLS, TLS.replace(erp.HOST, erp.HOST+' another.example'),
                    TLS.replace(erp.ROOT, '/wrong'), TLS[:-3],
                    TLS.replace('try_files', 'auth_basic restricted; try_files'),
                    TLS.replace('location /', 'location ^~ /assets/ {} location /'),
                    TLS.replace('location /', 'location /assets/ {} location /'),
                    erp.patch(TLS).replace('expires 30d', 'expires 20d')):
            with self.subTest(config=cfg[:50]):
                self.assertRaises(erp.Refused, erp.patch, cfg)

    def test_vite_only(self):
        for path in list(SAMPLES) + ['/assets/File.Icon_1-aaa-AB_C.js']:
            self.assertRegex(path, erp.ASSET)
        for path in ['/api/resources.js', '/assets/script.js', '/assets/index-1234567.js',
                     '/assets/dir/index-12345678.js', '/assets/a-ABCDEFGH.js.map', '/index.html',
                     '/worker.webmanifest', '/assets/abc-12345678.json', '/assets/styles-12345678.css?test']:
            self.assertNotRegex(path, erp.ASSET)

    def test_target(self):
        with tempfile.TemporaryDirectory(dir=HERE) as work, patch.object(erp, 'BASE', Path(work).resolve()):
            path = erp.BASE / 'sites-enabled' / 'shared-site'
            path.parent.mkdir()
            path.write_bytes(SHARED.encode())
            original = path.read_bytes()
            target, data, candidate = erp.target()
            self.assertEqual((target, data), (path, original))
            self.assertNotEqual(candidate, data)
            self.assertEqual(path.read_bytes(), original)
            (path.parent / 'duplicate').write_bytes(original)
            self.assertRaises(erp.Refused, erp.target)

    def test_https_verification(self):
        def serve(*cmd):
            self.assertIn('--resolve', cmd)
            self.assertIn(erp.HOST + ':443:127.0.0.1', cmd)
            self.assertNotIn('-k', cmd)
            self.assertTrue(cmd[-1].startswith('https://' + erp.HOST + '/'))
            path = cmd[-1].split(erp.HOST, 1)[1]
            headers = 'HTTP/1.1 200 OK\r\n'
            if path == '/':
                payload = ''.join('<link href="'+s+'">' for s in SAMPLES).encode()
            elif path not in SAMPLES:
                return b'HTTP/1.1 404 Not Found\r\n\r\nmissing'
            else:
                headers += 'Content-Type: ' + ('text/css' if path.endswith('css') else 'application/javascript') + '\r\n'
                payload = SAMPLES[path]
                if 'Accept-Encoding: gzip' in cmd:
                    payload = gzip.compress(payload)
                    headers += 'Vary: Accept-Encoding\r\nCache-Control: max-age=2592000\r\nContent-Encoding: gzip\r\n'
            return (headers+'\r\n').encode() + payload
        with patch.object(erp, 'run', side_effect=serve):
            self.assertEqual(erp.baseline(), SAMPLES)
            erp.verify(SAMPLES)
            self.assertRaises(erp.Refused, erp.verify, {next(iter(SAMPLES)):b'changed'})

    def test_install_and_rollback(self):
        for failure in ('none', 'test', 'reload', 'verify', 'conflict'):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory(dir=HERE) as work:
                base = Path(work).resolve()
                path = base / 'site'
                original = SHARED.encode()
                candidate = erp.patch(SHARED).encode()
                path.write_bytes(original)
                called = []
                def run(*cmd):
                    self.assertIn(cmd, [erp.TEST, erp.RELOAD])
                    called.append(cmd)
                    if (failure == 'test' and len(called)==1) or (failure == 'reload' and len(called)==2):
                        raise erp.Refused('failed as requested')
                def verify(_):
                    if failure == 'verify':
                        raise erp.Refused('missing gzip')
                with patch.object(erp, 'BACKUPS', base), patch.object(erp, 'run', side_effect=run), \
                     patch.object(erp,'verify',side_effect=verify), patch.object(erp.time, 'sleep'), \
                     patch.object(erp, 'safe_mode', return_value=0o644):
                    if failure == 'none':
                        erp.install(path, original, candidate, SAMPLES)
                        self.assertEqual(path.read_bytes(), candidate)
                        self.assertEqual(called, [erp.TEST, erp.RELOAD])
                    else:
                        if failure == 'conflict':
                            path.write_bytes(b'changed by administrator')
                        self.assertRaises(erp.Refused, erp.install, path, original, candidate, SAMPLES)
                        if failure == 'conflict':
                            self.assertEqual(path.read_bytes(), b'changed by administrator')
                            self.assertFalse(called)
                        else:
                            self.assertEqual(path.read_bytes(), original)
                            self.assertEqual(called[-2:], [erp.TEST, erp.TEST if failure=='test' else erp.RELOAD])
                    backup, = base.glob('erp-nginx-*/frontend.conf')
                    self.assertEqual(backup.read_bytes(), original)

    def test_owner_and_permissions(self):
        for uid, gid, nlink, mode in [(0,0,1,0o644),(1,0,1,0o644),(0,1,1,0o644),(0,0,1,0o666),(0,0,2,0o644)]:
            info = SimpleNamespace(st_uid=uid,st_gid=gid,st_nlink=nlink,st_mode=mode)
            with patch.object(Path,'stat',return_value=info), patch.object(Path,'lstat',return_value=info):
                if uid or gid or nlink!=1 or mode!=0o644:
                    self.assertRaises(erp.Refused, erp.safe_mode, HERE/'site')
                else:
                    self.assertEqual(erp.safe_mode(HERE/'site'), mode)

    def test_default_check_never_installs(self):
        fcntl = SimpleNamespace(flock=lambda *_:None, LOCK_EX=1, LOCK_NB=2)
        with patch.dict(sys.modules, {'fcntl':fcntl}), patch.object(sys,'argv',['erp_static_gzip.py']), \
             patch.object(sys,'platform','linux'), patch.object(os,'geteuid',return_value=0,create=True), \
             patch.object(os,'open',return_value=99), patch.object(os,'close'), patch.object(os,'umask'), \
             patch.object(os,'O_DIRECTORY',0,create=True), patch.object(erp,'run') as run, \
             patch.object(erp,'safe_mode'), patch.object(erp,'target',return_value=(HERE/'site', b'a', b'b')), \
             patch.object(erp,'baseline', return_value=SAMPLES), patch.object(erp,'install') as install:
            erp.main()
            run.assert_called_once_with(*erp.TEST)
            install.assert_not_called()


if __name__ == '__main__':
    unittest.main()
