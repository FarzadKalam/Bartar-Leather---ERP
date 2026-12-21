#!/usr/bin/env bash
# Report ERP-only static serving capabilities without printing configuration, log or key contents.
set -eu
export LC_ALL=C
python3 - <<'PY'
import os, pathlib, re, shutil, subprocess
def report(key,value):
    print('ERP_WEB_'+key+'='+str(value))
def can(*cmd):
    return subprocess.run(cmd,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
report('FRONTEND',pathlib.Path('/var/www/erp-mehrbanoo/current').resolve().name)
report('ROOT',os.geteuid()==0)
report('ACTIVE',can('systemctl','is-active','nginx'))
if shutil.which('sudo'):
    for name,cmd in [('TEST',['/usr/sbin/nginx','-t']),('RELOAD',['/bin/systemctl','reload','nginx'])]:
        report(name,can('sudo','-n','-l',*cmd))
    report('TEST_OK',can('sudo','-n','/usr/sbin/nginx','-t'))
    result=subprocess.run(['sudo','-n','-l'],capture_output=True,text=True)
    report('SUDO_LIST_AVAILABLE',result.returncode==0)
    report('ADMIN',bool(re.search(r'NOPASSWD:\s*ALL\s*$',result.stdout,re.M)))
    report('WEB_ADMIN_RULE',bool(re.search(r'NOPASSWD:.*nginx',result.stdout)))
base=pathlib.Path('/etc/nginx')
for area in ('sites-enabled','conf.d'):
    files=base/area
    if not files.is_dir():continue
    for fn in files.iterdir():
        if not fn.is_file() or not os.access(fn,os.R_OK):continue
        cfg=re.sub(r'#.*','',fn.read_text(errors='replace'))
        if not re.search(r'\bserver_name\b[^;]*\bmehrbanoo\.tazesystem\.ir\b',cfg):continue
        report('SITE_LOCATION',area)
        report('SITE_WRITABLE',os.access(fn,os.W_OK))
        report('SITE_DIRECTORY_WRITABLE',os.access(fn.resolve().parent,os.W_OK))
        report('SERVER_BLOCKS',len(re.findall(r'\bserver\s*\{',cfg)))
        report('ROOT_MATCH',bool(re.search(r'root\s+/var/www/erp-mehrbanoo/current/?\s*;',cfg)))
        report('TLS',bool(re.search(r'listen\s+[^;]*443',cfg)))
        report('ASSETS_LOCATION',bool(re.search(r'location\s+[^{;]*assets',cfg)))
        # Only report vhost characteristics. Never print another domain or server config.
        for block in re.split(r'\bserver\s*\{',cfg)[1:]:
            if not re.search(r'\bserver_name\b[^;]*\bmehrbanoo\.tazesystem\.ir\b',block): continue
            if not re.search(r'\blisten\s+[^;]*443',block): continue
            report('TLS_DEDICATED',bool(re.search(r'\bserver_name\s+mehrbanoo\.tazesystem\.ir\s*;',block)))
            report('TLS_ROOT',bool(re.search(r'\broot\s+/var/www/erp-mehrbanoo/current/?\s*;',block)))
            report('TLS_PROXY',bool(re.search(r'\b(?:proxy|fastcgi|uwsgi)_pass\s',block)))
            report('TLS_LOCATIONS',len(re.findall(r'\blocation\s',block)))
            report('TLS_SPA',bool(re.search(r'\btry_files\s+[^;]*/index\.html',block)))
            report('TLS_OWNER_ROOT',fn.stat().st_uid==0)
            report('TLS_CONFIG_STANDARD',fn.resolve().parent in [base/'sites-available',base/'sites-enabled'])
        report('PROXY',bool(re.search(r'\b(?:proxy|fastcgi|uwsgi)_pass\s',cfg)))
        report('SHARED',any(x.strip()!='mehrbanoo.tazesystem.ir' for x in re.findall(r'\bserver_name\s+([^;]+);',cfg)))
        report('DEPLOY_INCLUDE',bool(re.search(r'\binclude\s+/var/www/erp-mehrbanoo/',cfg)))
        for key in ('gzip','gzip_static','gzip_types','gzip_vary','expires','add_header','include','location'):
            report(key.upper(),len(re.findall(r'\b'+key+r'\s+',cfg)))
        if shutil.which('sudo'):
            report('SUDO_EDIT',can('sudo','-n','-l','sudoedit',str(fn.resolve())))
            report('SUDO_INSTALL',can('sudo','-n','-l','/usr/bin/install','-m','644','/dev/stdin',str(fn.resolve())))
PY
