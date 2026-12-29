"""Run the ignored private Git integration tests with local-only HTTPS and SSH servers.

Usage: python scripts/test-git-project.py path/to/codex_switch_lib_tests[.exe]
Requires Python 3.11+, asyncssh, bcrypt, cryptography, git and ssh. No real Git account is used.
"""
import argparse
import asyncio
import base64
import datetime
import http.server
import ipaddress
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
from urllib.parse import urlsplit

import asyncssh
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa


PASSWORD = 'fixture-password'
USER = 'alex'
BASIC = base64.b64encode(f'{USER}:{PASSWORD}'.encode()).decode()


def tls_context(folder):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.datetime.now(datetime.timezone.utc)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'localhost')])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), False)
            .sign(key, hashes.SHA256()))
    (folder / 'cert.pem').write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (folder / 'key.pem').write_bytes(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(folder / 'cert.pem', folder / 'key.pem')
    return context


class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def respond(self, status, data, headers=()):
        self.send_response(status)
        for key, value in headers:
            self.send_header(key, value)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def api(self, path):
        github = path.startswith('/api/v3/')
        valid = (self.headers.get('Authorization') == f'Bearer {PASSWORD}' if github
                 else self.headers.get('PRIVATE-TOKEN') == PASSWORD)
        if not valid:
            return self.respond(401, b'')
        url = f'https://127.0.0.1:{self.server.server_port}/private.git'
        if path.endswith('/user'):
            data = {'login' if github else 'username': USER}
        elif github:
            data = [{'full_name': 'private', 'clone_url': url, 'private': True}]
        else:
            data = [{'path_with_namespace': 'private', 'http_url_to_repo': url, 'visibility': 'private'}]
        self.respond(200, json.dumps(data).encode(), [('Content-Type', 'application/json')])

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path.startswith('/api/'):
            return self.api(url.path)
        if not url.path.startswith('/private.git/'):
            return self.respond(404, b'')
        if self.headers.get('Authorization') != 'Basic ' + BASIC:
            return self.respond(401, b'', [('WWW-Authenticate', 'Basic realm="Git"')])
        env = {**self.server.git_env, 'GIT_PROJECT_ROOT': str(self.server.folder), 'GIT_HTTP_EXPORT_ALL': '1',
               'REMOTE_USER': USER, 'PATH_INFO': url.path, 'REQUEST_METHOD': self.command, 'QUERY_STRING': url.query,
               'CONTENT_TYPE': self.headers.get('Content-Type', ''), 'CONTENT_LENGTH': self.headers.get('Content-Length', '0')}
        body = self.rfile.read(int(env['CONTENT_LENGTH']))
        reply = subprocess.run(['git', 'http-backend'], input=body, capture_output=True, env=env, check=True)
        headers, payload = reply.stdout.split(b'\r\n\r\n', 1)
        self.respond(200, payload, [line.split(': ', 1) for line in headers.decode().splitlines()])

    do_POST = do_GET


class KeyServer(asyncssh.SSHServer):
    def __init__(self, key):
        self.key = key

    def public_key_auth_supported(self):
        return True

    def validate_public_key(self, username, key):
        return key == self.key


async def git_ssh(channel, folder, env):
    commands = {f"git-{verb}-pack '/private.git'": f'{verb}-pack' for verb in ('upload', 'receive')}
    if channel.command not in commands:
        channel.exit(1)
        return
    pipe = asyncio.subprocess.PIPE
    process = await asyncio.create_subprocess_exec(
        'git', commands[channel.command], str(folder / 'private.git'), env=env, stdin=pipe, stdout=pipe)

    async def send(reader, writer):
        while chunk := await reader.read(65536):
            writer.write(chunk)
            await writer.drain()
        writer.write_eof()

    task = asyncio.create_task(send(channel.stdin, process.stdin))
    try:
        await send(process.stdout, channel.stdout)
        channel.exit(await process.wait())
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        if process.returncode is None:
            process.kill()
            await process.wait()


def prepare(folder):
    env = {key: value for key, value in os.environ.items() if not key.startswith(('GIT_', 'GCM_', 'SSH_'))}
    env.update(HOME=str(folder), GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=str(folder / '.gitconfig'),
               GIT_SSL_CAINFO=str(folder / 'cert.pem'), NO_PROXY='127.0.0.1', no_proxy='127.0.0.1',
               GIT_AUTHOR_EMAIL='test@example.invalid', GIT_AUTHOR_NAME=USER,
               GIT_COMMITTER_EMAIL='test@example.invalid', GIT_COMMITTER_NAME=USER)
    seed = folder / 'seed'
    seed.mkdir()

    def git(*args):
        subprocess.run(['git', *args], env=env, check=True, capture_output=True, cwd=seed)

    git('init', '-b', 'main')
    (seed / 'README.md').write_text('Private fixture\n', encoding='utf-8')
    git('add', 'README.md')
    git('commit', '-m', 'seed')
    git('clone', '--bare', '.', str(folder / 'private.git'))
    return env


async def run(folder, executable):
    tests = subprocess.check_output([executable, '--list', '--ignored'], text=True)
    for scenario in ('https_login_and_clone', 'ssh_login_and_clone', 'empty_directory_login_and_publish'):
        if f'git::tool::sync::project::tests::fixture_{scenario}: test' not in tests:
            raise RuntimeError('Build the current codex_switch_lib_tests binary before running the fixtures')
    env = prepare(folder)
    host = asyncssh.generate_private_key('ssh-ed25519')
    key = ed25519.Ed25519PrivateKey.generate()
    public = key.public_key().public_bytes(serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH)
    (folder / 'key with spaces').write_bytes(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.OpenSSH,
        serialization.BestAvailableEncryption(PASSWORD.encode())))
    (folder / 'key with spaces').chmod(0o600)
    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
    httpd.folder = folder
    httpd.git_env = env
    httpd.socket = tls_context(folder).wrap_socket(httpd.socket, server_side=True)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        async with await asyncssh.create_server(
                lambda: KeyServer(asyncssh.import_public_key(public)), '127.0.0.1', 0, server_host_keys=[host],
                process_factory=lambda process: git_ssh(process, folder, env), encoding=None) as ssh:
            previous = asyncssh.generate_private_key('ssh-ed25519').export_public_key()
            (folder / 'prior_hosts').write_bytes(f'[127.0.0.1]:{ssh.get_port()} '.encode() + previous)
            child_env = {**env, 'REMOTEAI_GIT_TEST_DIR': str(folder), 'REMOTEAI_TEST_HTTPS_PORT': str(httpd.server_port),
                         'REMOTEAI_TEST_SSH_PORT': str(ssh.get_port()), 'REMOTEAI_TEST_FINGERPRINT': host.get_fingerprint()}
            child = await asyncio.create_subprocess_exec(
                executable, 'git::tool::sync::project::tests::fixture_', '--ignored', '--nocapture',
                '--test-threads=1', env=child_env)
            try:
                return await asyncio.wait_for(child.wait(), 120)
            finally:
                if child.returncode is None:
                    child.kill()
                    await child.wait()
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('executable', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='git-project-') as directory:
        raise SystemExit(asyncio.run(run(Path(directory), args.executable.resolve())))
