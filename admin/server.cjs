const { createServer } = require('node:http');
const { randomUUID, randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const Hexo = require('hexo');

const root = path.resolve(__dirname, '..');
const storage = process.env.BLOG_ADMIN_STORAGE ? path.resolve(process.env.BLOG_ADMIN_STORAGE) : path.join(root, '.blog-admin');
const posts = 'source/_posts';
const remote = 'origin/main';
const deployScript = process.env.BLOG_ADMIN_DEPLOY_SCRIPT;
const artifactTokenFile = process.env.BLOG_ADMIN_ARTIFACT_TOKEN_FILE;
const deploymentFile = path.join(storage, 'deployment.json');
const deploymentEnabled = () => Boolean(deployScript && artifactTokenFile && existsSync(artifactTokenFile));
const run = promisify(execFile);
const token = randomBytes(32).toString('hex');
const hexo = new Hexo(root, { silent: true });
const megabyte = 1024 * 1024;
const mime = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.avf': 'application/octet-stream', '.evf': 'application/octet-stream', '.mvf': 'application/octet-stream',
  '.zip': 'application/zip', '.pdf': 'application/pdf', '.mp4': 'video/mp4',
};

async function git(args, cwd = root) {
  const { stdout } = await run('git', ['-c', `safe.directory=${cwd.replaceAll('\\', '/')}`, ...args], {
    cwd, timeout: 60000, maxBuffer: 8 * megabyte, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function filename(value) {
  check(typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,115}\.md$/u.test(value)
    && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value), '文件名须为有效的 .md 文件名。');
  return value;
}

async function readDraft(name) {
  try {
    return JSON.parse(await fs.readFile(path.join(storage, name + '.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function saveDraft(name, draft) {
  const target = path.join(storage, name + '.json');
  const pending = path.join(storage, randomUUID() + '.tmp');
  await fs.writeFile(pending, JSON.stringify(draft), { flag: 'wx' });
  try {
    await fs.rename(pending, target);
  } finally {
    await fs.rm(pending, { force: true });
  }
}

async function entries(ref = remote) {
  const output = await git(['ls-tree', '-z', '--name-only', ref, `${posts}/`]);
  return output.split('\0').filter(file => file.endsWith('.md')).map(file => path.posix.basename(file));
}

async function revision(name, ref = remote) {
  if (!(await entries(ref)).includes(name)) return null;
  return (await git(['rev-parse', `${ref}:${posts}/${name}`])).trim();
}

async function readPost(name) {
  const draft = await readDraft(name);
  if (draft) return draft;
  const base = await revision(name);
  return { base, markdown: base ? await git(['cat-file', 'blob', base]) : '', assets: [] };
}

function validatePost(markdown) {
  const source = markdown.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
  check(header && /^title:\s*\S/m.test(header[1]) && /^date:\s*\S/m.test(header[1]), '请在开头填写 Hexo 的 title 和 date。');
  return source.slice(header[0].length);
}

async function publish(name) {
  const draft = await readDraft(name);
  check(draft, '请先保存草稿。');
  validatePost(draft.markdown);
  await git(['fetch', 'origin', 'main']);
  const head = (await git(['rev-parse', remote])).trim();
  const current = await revision(name, head);
  const worktree = path.join(storage, 'publish-' + randomUUID());
  await git(['worktree', 'add', '--detach', worktree, head]);
  try {
    const postFile = path.join(worktree, posts, name);
    const attachments = draft.assets.filter(asset => draft.markdown.includes(asset.url));
    const files = [[postFile, Buffer.from(draft.markdown)], ...attachments.map(asset => [
      path.join(worktree, 'source', asset.url), Buffer.from(asset.data, 'base64'),
    ])];
    // Also handles a retry after GitHub accepted the push but the response was lost.
    const matches = await Promise.all(files.map(async ([file, data], index) => {
      if (index === 0) return current && draft.markdown === await git(['cat-file', 'blob', current]);
      const existing = await fs.readFile(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      return existing?.equals(data);
    }));
    if (matches.every(Boolean)) {
      await fs.rm(path.join(storage, name + '.json'), { force: true });
      return { commit: head, unchanged: true };
    }
    check(current === draft.base, 'GitHub 上的文章已变化。请保留草稿并在 GitHub 核对或合并后重试。');
    for (const [index, [file, data]] of files.entries()) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, data, { flag: index === 0 || matches[index] ? 'w' : 'wx' });
    }
    const paths = files.map(([file]) => path.relative(worktree, file));
    await git(['add', '--', ...paths], worktree);
    await git(['diff', '--cached', '--check'], worktree);
    await git(['commit', '-m', `Update blog post: ${name}`, '--', ...paths], worktree);
    await run(process.platform === 'win32' ? 'python' : 'python3', ['ops/check_privacy.py'], { cwd: worktree, timeout: 30000 });
    const commit = (await git(['rev-parse', 'HEAD'], worktree)).trim();
    await git(['-c', 'http.version=HTTP/1.1', 'push', 'origin', `${commit}:refs/heads/main`], worktree);
    await fs.rm(path.join(storage, name + '.json'), { force: true });
    return { commit };
  } finally {
    await git(['worktree', 'remove', '--force', worktree]);
  }
}

async function jsonBody(request) {
  check(request.headers['content-type'] === 'application/json', '请求格式无效。');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    check(length <= 8 * megabyte, '请求超过大小上限。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

let writing = false;
let deployment;
let deploymentRunning = false;

function setDeployment(state) {
  writeFileSync(deploymentFile + '.tmp', JSON.stringify(state), { mode: 0o600 });
  renameSync(deploymentFile + '.tmp', deploymentFile);
  deployment = state;
}

function startDeployment(commit) {
  check(deploymentEnabled(), '服务器尚未配置自动部署。');
  check(!deploymentRunning, '已有部署正在进行。');
  check(/^[a-f0-9]{40}$/.test(commit), '部署提交号无效。');
  setDeployment({ commit, stage: 'waiting' });
  deploymentRunning = true;
  const child = spawn('python3', [path.join(__dirname, 'deploy.py'), commit, storage, deployScript, artifactTokenFile], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = createInterface({ input: child.stdout });
  output.on('line', stage => {
    if (['waiting', 'downloading', 'preflight', 'deploying'].includes(stage)) setDeployment({ commit, stage });
  });
  let errorText = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-4000); });
  child.once('error', error => { errorText = error.message; });
  child.once('close', code => {
    deploymentRunning = false;
    if (code !== 0) console.error('Blog deployment failed:', errorText);
    setDeployment(code === 0 ? { commit, stage: 'deployed' }
      : { commit, stage: 'failed', message: errorText.trim().split('\n').at(-1) || '部署进程中断。' });
  });
}

async function api(request, url) {
  if (request.method === 'GET' && url.pathname === '/api/deployment') {
    return { enabled: deploymentEnabled(), running: deploymentRunning, deployment };
  }
  if (request.method === 'GET' && url.pathname === '/api/posts') {
    const names = await entries();
    const drafts = (await fs.readdir(storage)).filter(name => name.endsWith('.md.json')).map(name => name.slice(0, -5));
    return [...new Set([...names, ...drafts])].sort().map(name => ({ name, draft: drafts.includes(name) }));
  }
  if (request.method === 'GET' && url.pathname === '/api/post') {
    const { markdown, base } = await readPost(filename(url.searchParams.get('name')));
    return { markdown, base };
  }
  check(request.method === 'POST', '请求方式无效。');
  const body = await jsonBody(request);
  if (url.pathname === '/api/deploy') {
    check(deploymentEnabled() && !deploymentRunning && !writing, '自动部署不可用或已有发布正在进行。');
    writing = true;
    try {
      await git(['fetch', 'origin', 'main']);
      const commit = (await git(['rev-parse', remote])).trim();
      if (body.retry) check(deployment?.commit === commit, 'GitHub main 已有更新。请选择部署最新提交。');
      startDeployment(commit);
      return deployment;
    } finally {
      writing = false;
    }
  }
  const name = filename(body.name);
  if (url.pathname === '/api/preview') {
    const markdown = validatePost(body.markdown);
    let html = await hexo.render.render({ text: markdown, engine: 'md' });
    const draft = await readDraft(name);
    for (const asset of draft?.assets ?? []) {
      if (asset.url.startsWith('/images/')) html = html.replaceAll(asset.url, `data:${mime[path.extname(asset.url)]};base64,${asset.data}`);
    }
    return { html };
  }
  check(!writing, '另一项保存或发布正在进行，请稍后重试。');
  writing = true;
  try {
    if (url.pathname === '/api/publish') {
      check(!deploymentRunning, '请等待当前部署结束，再推送下一篇。');
      if (body.deploy) check(deploymentEnabled(), '服务器尚未配置自动部署。');
      const result = await publish(name);
      if (body.deploy) startDeployment(result.commit);
      return result;
    }
    check(['/api/draft', '/api/upload'].includes(url.pathname), '接口不存在。');
    const draft = await readDraft(name) ?? { base: body.base, assets: [] };
    check(body.base === draft.base && (body.base === null || /^[a-f0-9]{40}$/.test(body.base)), '文章版本无效，请重新打开。');
    check(typeof body.markdown === 'string' && Buffer.byteLength(body.markdown) <= megabyte, 'Markdown 正文不能超过 1 MiB。');
    draft.markdown = body.markdown;
    let assetUrl;
    if (url.pathname === '/api/upload') {
      const ext = path.extname(body.file || '').toLowerCase();
      check(Object.hasOwn(mime, ext) && typeof body.data === 'string', '附件格式不支持。');
      const data = Buffer.from(body.data, 'base64');
      check(data.length > 0 && data.length <= 5 * megabyte, '每个附件须在 5 MiB 以内。');
      check(draft.assets.reduce((total, asset) => total + asset.data.length, 0) + body.data.length <= 28 * megabyte, '这篇草稿的附件空间已满。');
      const folder = mime[ext].startsWith('image/') ? 'images' : 'downloads';
      assetUrl = `/${folder}/uploads/${randomUUID()}${ext}`;
      draft.assets.push({ url: assetUrl, data: data.toString('base64') });
    }
    await saveDraft(name, draft);
    return { assetUrl };
  } finally {
    writing = false;
  }
}

async function main() {
  const port = Number(process.env.BLOG_ADMIN_PORT || 4178);
  const hosted = Boolean(process.env.BLOG_ADMIN_ORIGIN);
  const origin = process.env.BLOG_ADMIN_ORIGIN || `http://127.0.0.1:${port}`;
  const address = new URL(origin);
  const passwordHash = process.env.BLOG_ADMIN_PASSWORD_SHA256;
  if (hosted) {
    check(address.protocol === 'https:' && address.origin === origin, 'BLOG_ADMIN_ORIGIN 须为不带路径的 HTTPS 地址。');
    check(/^[a-f0-9]{64}$/i.test(passwordHash ?? ''), '请设置 BLOG_ADMIN_PASSWORD_SHA256。');
  }
  const digest = hosted ? Buffer.from(passwordHash, 'hex') : null;

  await fs.mkdir(storage, { recursive: true });
  try {
    deployment = JSON.parse(readFileSync(deploymentFile, 'utf8'));
    if (!['deployed', 'failed'].includes(deployment.stage)) {
      setDeployment({ commit: deployment.commit, stage: 'failed', message: '后台服务已重启，请检查线上版本后重试部署。' });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await hexo.init();
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const url = new URL(request.url, origin);
      const isApi = url.pathname.startsWith('/api/');
      const requestOrigin = request.headers.origin;
      if (request.headers.host !== address.host || (hosted && request.headers['x-forwarded-proto'] !== 'https')
        || (isApi && requestOrigin && requestOrigin !== origin)) {
        response.writeHead(403).end();
        return;
      }
      if (hosted) {
        const auth = /^Basic (\S+)$/i.exec(request.headers.authorization ?? '');
        const credentials = auth ? Buffer.from(auth[1], 'base64').toString('utf8') : '';
        const supplied = createHash('sha256').update(credentials.slice(6)).digest();
        if (!credentials.startsWith('admin:') || !timingSafeEqual(digest, supplied)) {
          response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Blog admin", charset="UTF-8"' }).end();
          return;
        }
      }
      if (isApi) {
        if (!hosted && request.headers.authorization !== `Bearer ${token}`) {
          response.writeHead(401).end();
          return;
        }
        if (hosted && (request.headers['x-blog-admin'] !== '1' || (request.method !== 'GET' && requestOrigin !== origin))) {
          response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: '请从后台页面发起请求。' }));
          return;
        }
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.end(JSON.stringify(await api(request, url)));
        return;
      }
      check(request.method === 'GET', '请求方式无效。');
      const files = {
        '/': ['index.html', 'text/html'], '/editor.js': ['editor.js', 'text/javascript'],
        '/editor.css': ['editor.css', 'text/css'],
        '/theme.css': ['../themes/minimal/source/css/minimal.css', 'text/css'],
      };
      const relative = decodeURIComponent(url.pathname);
      const type = mime[path.extname(relative).toLowerCase()];
      const asset = /^\/(?:images|downloads|videos)\/(?:[\p{L}\p{N}_-][\p{L}\p{N} _.-]*\/)*[\p{L}\p{N}_-][\p{L}\p{N} _.-]*$/u.test(relative) && type;
      const file = Object.hasOwn(files, relative) ? files[relative] : asset && [`../source${relative}`, type];
      if (!file) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader('Content-Type', file[1] + (file[1].startsWith('text/') ? '; charset=utf-8' : ''));
      let contents;
      if (asset) {
        try {
          const result = await run('git', ['-c', `safe.directory=${root.replaceAll('\\', '/')}`,
            'show', `${remote}:source${relative}`], { cwd: root, encoding: 'buffer', maxBuffer: 32 * megabyte });
          contents = result.stdout;
        } catch {
          contents = await fs.readFile(path.resolve(__dirname, file[0]));
        }
      } else {
        contents = await fs.readFile(path.resolve(__dirname, file[0]));
      }
      response.end(contents);
    } catch (error) {
      const message = error.stderr?.trim() || error.stdout?.trim() || error.message;
      response.writeHead(error.code === 'ENOENT' ? 404 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: message }));
    }
  });
  server.listen(port, '127.0.0.1', () => console.log(hosted ? `${origin}/` : `${origin}/#${token}`));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
