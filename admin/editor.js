const byId = id => document.getElementById(id);
const editor = byId('markdown');
const preview = byId('preview');
const token = location.hash.slice(1) || sessionStorage.getItem('blog-admin-token');
if (location.hash) {
  sessionStorage.setItem('blog-admin-token', token);
  history.replaceState(null, '', '/');
}

let article;
let busy = false;
let deployment = {};
let deploymentTimer;

function status(message) {
  byId('status').textContent = message;
}

function controls() {
  byId('new').disabled = busy;
  for (const button of byId('posts').querySelectorAll('button')) button.disabled = busy;
  for (const id of ['save', 'publish', 'upload', 'refresh', 'markdown']) byId(id).disabled = busy || !article;
  byId('publish').disabled ||= Boolean(deployment.running);
  for (const id of ['publish-deploy', 'deploy-main', 'retry-deploy']) {
    byId(id).disabled = busy || deployment.running || (id === 'publish-deploy' && !article);
  }
}

async function action(operation) {
  busy = true;
  controls();
  try {
    await operation();
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
    controls();
  }
}

async function api(route, body) {
  const headers = { 'X-Blog-Admin': '1' };
  if (location.protocol === 'http:' && token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api/${route}`, {
    headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
  });
  if (response.status === 401) throw new Error('请使用终端显示的后台地址重新打开。');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function markdown() {
  if (editor.value === article.savedText) return article.markdown;
  return article.markdown.includes('\r\n') ? editor.value.replaceAll('\n', '\r\n') : editor.value;
}

function payload() {
  return { name: article.name, base: article.base, markdown: markdown() };
}

function canLeave() {
  return !article || editor.value === article.savedText || confirm('当前有未保存的编辑。切换文章？');
}

async function list() {
  const items = await api('posts');
  byId('posts').replaceChildren(...items.map(({ name, draft }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name.slice(0, -3) + (draft ? ' · 草稿' : '');
    if (article?.name === name) button.setAttribute('aria-current', 'true');
    button.onclick = () => {
      if (canLeave()) action(() => open(name));
    };
    return button;
  }));
}

async function open(name) {
  const post = await api(`post?${new URLSearchParams({ name })}`);
  editor.value = post.markdown;
  article = { name, ...post, savedText: editor.value };
  byId('filename').textContent = name;
  preview.srcdoc = '';
  status('');
  await list();
  if (post.markdown) await refresh();
}

async function refresh() {
  const { html } = await api('preview', payload());
  const origin = location.origin;
  preview.srcdoc = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${origin} data:; media-src ${origin}; style-src ${origin} 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <link rel="stylesheet" href="${origin}/theme.css">
    <main class="prose" style="width:100%;padding:20px">${html}</main></html>`;
}

async function save() {
  const draft = payload();
  await api('draft', draft);
  article.markdown = draft.markdown;
  article.savedText = editor.value;
}

byId('new').onclick = () => {
  if (!canLeave()) return;
  const name = prompt('输入文件名（会用于文章链接）');
  if (!name?.trim()) return;
  action(async () => {
    await open(name.trim().replace(/\.md$/i, '') + '.md');
    if (editor.value) return;
    const date = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
    }).format(new Date());
    editor.value = `---\ntitle: ${JSON.stringify(name.trim().replace(/\.md$/i, ''))}\ndate: ${date}\ntags: []\n---\n\n`;
  });
};
byId('save').onclick = () => action(async () => {
  await save();
  await list();
  status('已保存到本机私有草稿。');
});
byId('refresh').onclick = () => action(refresh);
async function refreshDeployment() {
  clearTimeout(deploymentTimer);
  deployment = await api('deployment');
  byId('deployment').hidden = !deployment.enabled;
  byId('publish-deploy').hidden = !deployment.enabled;
  byId('publish').textContent = deployment.enabled ? '仅推送到 GitHub' : '发布到 GitHub';
  const current = deployment.deployment;
  const stages = { waiting: '等待 GitHub CI', downloading: '下载并校验发布包', preflight: '检查部署条件',
    deploying: '正在切换线上版本', deployed: '已上线', failed: '部署未完成' };
  byId('deployment-status').textContent = current
    ? `${stages[current.stage]} · ${current.commit.slice(0, 7)}${current.message ? ' · ' + current.message : ''}` : '';
  byId('retry-deploy').hidden = current?.stage !== 'failed';
  controls();
  if (deployment.running) deploymentTimer = setTimeout(() => {
    refreshDeployment().catch(error => status(error.message));
  }, 4000);
}

function publishArticle(deploy) {
  const message = deploy ? '公开推送文章，并在 CI 通过后部署这一版？' : '将文章和引用的附件公开推送到 GitHub main？';
  if (!confirm(message)) return;
  action(async () => {
    status('正在提交并推送到 GitHub…');
    await save();
    const result = await api('publish', { name: article.name, deploy });
    await open(article.name);
    status(result.unchanged ? `GitHub 已有这版内容（${result.commit.slice(0, 7)}）。`
      : `已推送 ${result.commit.slice(0, 7)}。`);
    if (deploy) await refreshDeployment();
  });
}

byId('publish').onclick = () => publishArticle(false);
byId('publish-deploy').onclick = () => publishArticle(true);
for (const [id, retry] of [['deploy-main', false], ['retry-deploy', true]]) {
  byId(id).onclick = () => {
    if (!confirm(retry ? '重试部署上一提交？' : '将 GitHub main 的最新提交部署到线上？')) return;
    action(async () => {
      await api('deploy', { retry });
      await refreshDeployment();
    });
  };
}
byId('upload').onclick = () => byId('file').click();
byId('file').onchange = event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  action(async () => {
    if (file.size > 5 * 1024 * 1024) throw new Error('每个附件须在 5 MiB 以内。');
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const { assetUrl } = await api('upload', { ...payload(), file: file.name, data });
    const label = file.name.replace(/[\[\]\\]/g, '\\$&');
    const image = assetUrl.startsWith('/images/') ? '!' : '';
    editor.setRangeText(`${image}[${label}](${assetUrl})`, start, end, 'end');
    await save();
    await list();
    status('已插入附件并保存草稿。');
  });
};
window.addEventListener('beforeunload', event => {
  if (article && editor.value !== article.savedText) event.preventDefault();
});
action(() => Promise.all([list(), refreshDeployment()]));
