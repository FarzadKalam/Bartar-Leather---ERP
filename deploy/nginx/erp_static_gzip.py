#!/usr/bin/python3 -I
"""Run locally on the Nginx host. Default --check is read-only. Only --apply writes."""
import argparse
import gzip
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time

HOST = "mehrbanoo.tazesystem.ir"
ROOT = "/var/www/erp-mehrbanoo/current"
BASE = Path("/etc/nginx")
BACKUPS = Path("/var/backups")
TEST = ("/usr/sbin/nginx", "-t")
RELOAD = ("/bin/systemctl", "reload", "nginx")
ASSET = r"^/assets/[A-Za-z0-9_.$-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$"
MARK = "# ERP static assets v1"
# expires sets Cache-Control without add_header, preserving server-level headers.
RULE = """
    %s
    location ~ "%s" {
        try_files $uri =404;
        gzip on;
        gzip_types text/css text/javascript application/javascript;
        gzip_comp_level 5;
        gzip_min_length 1024;
        gzip_vary on;
        gzip_proxied any;
        expires 30d;
    }
""" % (MARK, ASSET)


class Refused(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


# Only enough Nginx grammar to recognize ordinary site files. Quoted regexes,
# escaped characters, comments and variable braces must not change block depth.
TOKEN = re.compile(r'''#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|[$]\{[\w]+\}|[^\s"'{};#\\])+|[{};]''')


def directives(source):
    tree, words, last = [], [], 0
    stack = [tree]
    for token in TOKEN.finditer(source):
        require(not source[last:token.start()].strip(), "unsupported syntax")
        last = token.end()
        value = token.group()
        if value.startswith("#"):
            continue
        if value == "}":
            require(len(stack) > 1 and not words, "unexpected closing brace")
            stack.pop()
        elif value in (";", "{"):
            require(words, "missing directive")
            children = []
            stack[-1].append((words, children, last))
            words = []
            if value == "{":
                stack.append(children)
        else:
            words.append(value[1:-1] if value[0] in "'\"" else value)
    require(len(stack) == 1 and not words and not source[last:].strip(), "incomplete configuration")
    return tree


def patch(source):
    """Return None for other sites. Fail closed on ambiguous or overlapping routing."""
    matches = []
    for header, body, offset in directives(source):
        if header != ["server"]:
            continue
        names = [n for d, _, _ in body if d[0] == "server_name" for n in d[1:]]
        listeners = [d for d, _, _ in body if d[0] == "listen" and len(d) > 1]
        if HOST not in names or not any(d[1].split(":")[-1] == "443" and "ssl" in d for d in listeners):
            continue
        require(names == [HOST], "TLS host shares aliases")
        roots = [d[1:] for d, _, _ in body if d[0] == "root"]
        require(roots in ([[ROOT]], [[ROOT + "/"]]), "unexpected frontend root")
        matches.append((body, offset))
    if not matches:
        return None
    require(len(matches) == 1, "multiple matching TLS servers")
    body, offset = matches[0]
    installed = source.startswith(RULE, offset)
    require(source.count(MARK) == int(installed), "modified or duplicate ERP rule")
    managed = 0
    for d, children, _ in body:
        require(d[0] not in ("include", "proxy_pass", "fastcgi_pass"), "unexpected frontend routing")
        if d[0] != "location":
            continue
        if installed and d == ["location", "~", ASSET]:
            managed += 1
            continue
        require(len(d) == 2 and d[1].startswith("/"), "unsupported location modifier")
        if d[1] == "/":
            require(all(cmd[0] in ("try_files", "index") for cmd, _, _ in children),
                    "custom routing or security directives in location /")
        else:
            require(not (d[1].startswith("/assets") or "/assets/".startswith(d[1])), "assets already routed")
    require(managed == int(installed), "duplicate asset handler")
    return source if installed else source[:offset] + RULE + source[offset:]


def target():
    matches = []
    for path in list((BASE / "sites-enabled").glob("*")) + list((BASE / "conf.d").glob("*.conf")):
        if path.name.startswith(".") or not path.is_file():
            continue
        path = path.resolve(strict=True)
        require(path.parent in (BASE / "sites-enabled", BASE / "sites-available", BASE / "conf.d"),
                "site links outside standard Nginx paths")
        data = path.read_bytes()
        if HOST.encode() not in data:
            continue
        updated = patch(data.decode("utf-8"))
        if updated is not None:
            matches.append((path, data, updated.encode("utf-8")))
    require(len(matches) == 1, "expected exactly one active ERP TLS site")
    return matches[0]


def run(*args):
    result = subprocess.run(args, capture_output=True, timeout=20, env={"PATH": "/usr/sbin:/usr/bin:/bin"})
    require(result.returncode == 0, "failed operation: " + Path(args[0]).name)
    return result.stdout


def fetch(path, encoding="identity", status=200):
    response = run("/usr/bin/curl", "-q", "--noproxy", "*", "--silent", "--include", "--http1.1",
                   "--connect-timeout", "3", "--max-time", "10", "--resolve", HOST + ":443:127.0.0.1",
                   "--header", "Accept-Encoding: " + encoding, "https://" + HOST + path)
    headers, sep, data = response.partition(b"\r\n\r\n")
    require(sep and headers.startswith(("HTTP/1.1 %d " % status).encode()), "unexpected HTTPS response")
    return headers.decode("latin1").lower(), data


def baseline():
    _, index = fetch("/")
    paths = re.findall(r'''(?:src|href)=["'](/assets/[^"']+)["']''', index.decode("utf-8"))
    samples = {}
    for extension, mime in ((".js", "javascript"), (".css", "text/css")):
        for path in paths:
            if path.endswith(extension) and re.fullmatch(ASSET, path):
                headers, data = fetch(path)
                require(mime in headers and "content-encoding:" not in headers, "unexpected asset type")
                if len(data) >= 1024:
                    samples[path] = data
                    break
    require(len(samples) == 2, "missing JS or CSS sample")
    return samples


def verify(samples):
    for path, original in samples.items():
        headers, data = fetch(path, "gzip")
        require("content-encoding: gzip" in headers and "vary: accept-encoding" in headers,
                "gzip or Vary missing")
        require("cache-control: max-age=2592000" in headers, "unexpected cache lifetime")
        require(gzip.decompress(data) == original and fetch(path)[1] == original, "asset byte mismatch")
    fetch("/assets/erp-probe-00000000.js", "gzip", 404)


def replace(path, data, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".erp-", delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
            os.chmod(tmp, mode)
            out.close()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def safe_mode(path):
    current = path.stat()
    require(current.st_nlink == 1 and current.st_gid == 0, "unexpected site ownership or links")
    for entry in (path, path.parent, BASE, BACKUPS):
        info = entry.lstat()
        require(not stat.S_ISLNK(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
                "unsafe site or backup permissions")
    return stat.S_IMODE(current.st_mode)


def install(path, original, candidate, samples):
    mode = safe_mode(path)
    backup = Path(tempfile.mkdtemp(prefix="erp-nginx-", dir=BACKUPS)) / "frontend.conf"
    with backup.open("xb") as copy:
        copy.write(original)
        copy.flush()
        os.fsync(copy.fileno())
    require(backup.read_bytes() == original, "backup verification failed")
    print("ERP_WEB_BACKUP=" + str(backup), flush=True)
    require(path.read_bytes() == original, "site changed during validation")
    reload_attempted = False
    try:
        replace(path, candidate, mode)
        run(*TEST)
        reload_attempted = True
        run(*RELOAD)
        for attempt in range(5):
            try:
                verify(samples)
                return
            except Refused:
                if attempt == 4:
                    raise
                time.sleep(0.5)
    except BaseException:
        if path.read_bytes() == candidate:
            replace(path, original, mode)
            run(*TEST)
            if reload_attempted:
                run(*RELOAD)
            require(path.read_bytes() == original, "could not restore original site")
            print("ERP_WEB_ROLLBACK=restored")
        else:
            require(path.read_bytes() == original, "concurrent edit, check backup")
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--check", action="store_true")
    modes.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    require(sys.platform == "linux" and os.geteuid() == 0, "run with existing Nginx administrator access")
    import fcntl
    os.umask(0o077)
    lock = os.open(BASE, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        run(*TEST)
        path, original, candidate = target()
        safe_mode(path)
        samples = baseline()
        if original == candidate:
            verify(samples)
            print("ERP_WEB_ALREADY_VERIFIED=true")
        elif args.apply:
            install(path, original, candidate, samples)
            print("ERP_WEB_APPLIED_VERIFIED=true")
        else:
            print("ERP_WEB_CHECK=eligible")
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        main()
    except Refused as exc:
        sys.exit("ERP_WEB_ERROR=" + str(exc))
    except Exception as exc:
        sys.exit("ERP_WEB_ERROR=" + type(exc).__name__)
