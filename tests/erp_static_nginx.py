"""Exercise the real rule on a disposable, loopback-only Nginx. No server credentials."""
from pathlib import Path
from subprocess import Popen, run
import tempfile
import time
from unittest.mock import patch

from erp_static_gzip_test import erp, TLS, SAMPLES


with tempfile.TemporaryDirectory() as directory:
    base = Path(directory)
    host = erp.HOST
    key, cert = base / 'test.key', base / 'test.crt'
    run(['openssl', 'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
         '-keyout', key, '-out', cert, '-subj', '/CN=' + host, '-addext', 'subjectAltName=DNS:' + host],
        check=True, capture_output=True)
    (base / 'assets').mkdir()
    index = ''.join('<link href="'+s+'">' for s in SAMPLES).encode()
    (base / 'index.html').write_bytes(index)
    for path, payload in SAMPLES.items():
        (base / path[1:]).write_bytes(payload)
    site = erp.patch(TLS).replace(erp.ROOT, directory).replace('listen [::]:443 ssl;', '')
    site = site.replace('listen 443 ssl;', 'listen 127.0.0.1:18443 ssl;')
    config = base / 'nginx.conf'
    config.write_text(f'''
        worker_processes 1;
        pid {base}/nginx.pid;
        error_log stderr;
        events {{}}
        http {{
            access_log off;
            include /etc/nginx/mime.types;
            client_body_temp_path {base}/client;
            proxy_temp_path {base}/proxy;
            fastcgi_temp_path {base}/fastcgi;
            uwsgi_temp_path {base}/uwsgi;
            scgi_temp_path {base}/scgi;
            ssl_certificate {cert};
            ssl_certificate_key {key};
            {site}
        }}
    ''', encoding='utf-8')
    command = ['/usr/sbin/nginx', '-p', directory, '-c', str(config), '-e', 'stderr']
    run(command + ['-t'], check=True)
    server = Popen(command + ['-g', 'daemon off;'])
    original = erp.run

    def local_curl(*args):
        assert args[0] == '/usr/bin/curl' and args[-1].startswith('https://' + host + '/')
        return original(*args[:-1], '--cacert', str(cert), '--connect-to',
                        host + ':443:127.0.0.1:18443', args[-1])

    try:
        with patch.object(erp, 'run', side_effect=local_curl):
            for attempt in range(20):
                try:
                    samples = erp.baseline()
                    break
                except erp.Refused:
                    if attempt == 19:
                        raise
                    time.sleep(0.1)
            assert samples == SAMPLES
            erp.verify(samples)
            for path in samples:
                assert 'x-frame-options: deny' in erp.fetch(path, 'gzip')[0]
            headers, data = erp.fetch('/work', 'gzip')
            assert data == index and 'cache-control:' not in headers and 'content-encoding:' not in headers
            print('ERP_WEB_REAL_NGINX_TEST=passed')
    finally:
        server.terminate()
        server.wait(timeout=5)
