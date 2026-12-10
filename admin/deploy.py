"""Deploy the verify workflow's exact main-branch artifact through the ops checkout."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen
from zipfile import ZipFile


REPO = 'https://api.github.com/repos/LockhartANR/blog'
MAX_ARTIFACT = 512 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args):
        return None


def progress(stage):
    print(stage, flush=True)


def request(endpoint, token):
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'Lockhart-blog-admin',
               'Authorization': f'Bearer {token}'}
    return build_opener(NoRedirect).open(Request(REPO + endpoint, headers=headers), timeout=30)


def data(endpoint, token):
    with request(endpoint, token) as response:
        return json.load(response)


def verify_current(commit, token):
    if data('/git/ref/heads/main', token)['object']['sha'] != commit:
        raise ValueError('GitHub main 已有更新。请部署最新提交。')


def wait_for_artifact(commit, token):
    progress('waiting')
    query = urlencode({'head_sha': commit, 'branch': 'main', 'event': 'push', 'per_page': 10})
    deadline = time.monotonic() + 20 * 60
    while time.monotonic() < deadline:
        runs = data('/actions/workflows/verify.yml/runs?' + query, token)['workflow_runs']
        matching = [run for run in runs if run['head_sha'] == commit and run['head_branch'] == 'main'
                    and run['event'] == 'push' and run['path'] == '.github/workflows/verify.yml']
        if matching:
            run = max(matching, key=lambda item: (item['run_number'], item['run_attempt']))
            if run['status'] == 'completed':
                if run['conclusion'] != 'success':
                    raise ValueError(f'GitHub CI {run["id"]} 未通过，未部署。')
                artifacts = data(f'/actions/runs/{run["id"]}/artifacts?name=release', token)['artifacts']
                valid = [artifact for artifact in artifacts if artifact['name'] == 'release' and not artifact['expired']]
                if len(valid) != 1:
                    raise ValueError('没有找到该次 CI 唯一且有效的 release 发布包。')
                return valid[0]
        time.sleep(15)
    raise ValueError('等待 GitHub CI 超时，可以稍后重试部署。')


def download(artifact, token, destination):
    progress('downloading')
    expected = artifact['digest']
    if not re.fullmatch(r'sha256:[0-9a-f]{64}', expected) or not 0 < artifact['size_in_bytes'] <= MAX_ARTIFACT:
        raise ValueError('发布包摘要或大小无效。')
    try:
        with request(f'/actions/artifacts/{artifact["id"]}/zip', token):
            raise ValueError('GitHub 未返回发布包下载地址。')
    except HTTPError as error:
        if error.code != 302:
            raise
        location = error.headers['Location']
        error.close()
    url = urlsplit(location)
    if url.scheme != 'https' or not url.hostname or url.username or url.password:
        raise ValueError('GitHub 发布包下载地址无效。')
    digest = hashlib.sha256()
    size = 0
    # The signed redirect URL authorizes the download without the GitHub token.
    with urlopen(location, timeout=45) as response, destination.open('wb') as output:
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_ARTIFACT:
                raise ValueError('发布包超过大小限制。')
            digest.update(chunk)
            output.write(chunk)
    if 'sha256:' + digest.hexdigest() != expected:
        raise ValueError('发布包 SHA-256 校验失败。')


def unpack(archive, directory):
    expected = {'release.zip', 'source.bundle'}
    with ZipFile(archive) as files:
        if set(files.namelist()) != expected or len(files.infolist()) != 2:
            raise ValueError('CI 发布包内容不符合预期。')
        if sum(entry.file_size for entry in files.infolist()) > MAX_ARTIFACT:
            raise ValueError('CI 发布包解压后超过大小限制。')
        for name in expected:
            with files.open(name) as source, (directory / name).open('xb') as destination:
                shutil.copyfileobj(source, destination)


def deploy(commit, storage, deploy_script, token_file, preflight_only=False):
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        raise ValueError('必须使用完整提交号。')
    token = token_file.read_text(encoding='utf-8').strip()
    if not token:
        raise ValueError('服务器尚未配置 GitHub CI 发布包读取凭据。')
    with (storage / 'deployment.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        verify_current(commit, token)
        artifact = wait_for_artifact(commit, token)
        with tempfile.TemporaryDirectory(prefix='ci-release-', dir=storage) as work:
            directory = Path(work)
            archive = directory / 'artifact.zip'
            download(artifact, token, archive)
            unpack(archive, directory)
            command = ['python3', str(deploy_script), '--project', 'blog', '--commit', commit,
                       '--artifact', str(directory / 'release.zip'), '--source-bundle', str(directory / 'source.bundle')]
            # The editor has its own PM2 instance. Ops checks the production API in the default instance.
            environment = {key: value for key, value in os.environ.items()
                           if key != 'PM2_HOME' and not key.startswith('BLOG_ADMIN_')}
            # Keep downloaded artifacts private, but let nginx read the public output created by ops.
            options = dict(cwd=deploy_script.parent, check=True, stdout=subprocess.DEVNULL,
                           pass_fds=(lock.fileno(),), env=environment, umask=0o022)
            progress('preflight')
            # Hold the lock until the ops child exits, even if the supervisor is restarted.
            subprocess.run(command, **options)
            if not preflight_only:
                verify_current(commit, token)
                progress('deploying')
                subprocess.run([*command, '--apply'], **options)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('commit')
    parser.add_argument('storage', type=Path)
    parser.add_argument('deploy_script', type=Path)
    parser.add_argument('token_file', type=Path)
    parser.add_argument('--preflight-only', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    try:
        deploy(args.commit, args.storage, args.deploy_script, args.token_file, args.preflight_only)
    except HTTPError as error:
        parser.exit(1, f'GitHub 发布包接口返回 HTTP {error.code}。请检查 Actions 读取权限和凭据有效期。\n')
    except BlockingIOError:
        parser.exit(1, '已有部署任务执行中。\n')
    except subprocess.CalledProcessError as error:
        parser.exit(1, f'运维部署检查未通过（退出码 {error.returncode}）。\n')
    except (ValueError, OSError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
