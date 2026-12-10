# Lockhart's Blog

基于 Hexo 的个人博客：[blog.lockhart.ren](https://blog.lockhart.ren)。使用仓库内 themes/minimal 极简主题。

## 本地预览

使用 Node.js 24：

```sh
npm ci
npm run server
```

访问 http://localhost:4000。

## 写文章

```sh
npx hexo new "文章标题"
```

文章保存在 source/_posts/，可以使用中文标题。文件开头设置 title、date、categories 和 tags；图片放在 source/images/ 下。首页摘要从正文开头截取。

```sh
npm run clean
npm run build
python ops/verify.py
```

生成的 public/ 可托管到静态文件服务。修改主题后运行 npm run test:theme；首次运行前执行 npx playwright install chromium。CI 负责验证并生成发布包，生产部署单独管理。

## 本机写作后台

在工作副本运行 `npm run admin`，在浏览器打开终端打印的完整地址。服务只监听本机，每次启动会生成新的访问地址。编辑器直接编辑 Markdown 源文，草稿和待发布附件保存在本机的 `.blog-admin/`。图片和小附件可从编辑器插入，单个附件上限为 5 MiB。

「发布到 GitHub」使用本机 Git 登录及提交身份，从 `origin/main` 的最新版本创建提交。首次使用前请确认本机已经能正常推送博客仓库且 Git 邮箱使用 GitHub noreply 地址。后台使用独立工作树提交和推送，日常工作副本可以按平时的方式拉取新提交。推送后由现有 GitHub Actions 验证并打包，生产部署沿用现有发布流程。

## 服务器写作后台

在独立的后台工作副本运行 `npm run admin`。用单独的 HTTPS 主机名反代本机 `127.0.0.1:4178`，保留原始 `Host`，并由代理覆盖 `X-Forwarded-Proto` 为 `https`。服务端环境变量如下：

| 变量 | 用途 |
| --- | --- |
| `BLOG_ADMIN_ORIGIN` | 后台的完整 HTTPS 源地址，不带路径和末尾斜杠 |
| `BLOG_ADMIN_PASSWORD_SHA256` | 高强度随机登录密码的 SHA-256 十六进制摘要 |
| `BLOG_ADMIN_STORAGE` | 独立、仅服务账号可读写的持久目录，用于草稿和发布时的临时工作树 |

浏览器访问后台地址后以 `admin` 和原密码登录。为后台服务账号单独配置博客仓库的 Git 写入权限，并使用 GitHub noreply 提交地址。登录配置和 Git 凭据保存在服务器服务配置中。后台推送源文件到 GitHub，公开博客仍由现有 CI 打包和运维流程部署。

要在后台开启「推送并部署」，在服务器服务环境中设置 `BLOG_ADMIN_DEPLOY_SCRIPT` 为私有运维仓库 `deploy.py` 的绝对路径，并设置 `BLOG_ADMIN_ARTIFACT_TOKEN_FILE` 为服务器私有凭据文件的绝对路径。文件内容使用仅授权 `LockhartANR/blog` 且 `Actions` 为只读的 GitHub 凭据。后台等待对应的 `Verify` 运行成功，下载并校验该提交的发布包，再交给运维工具预检和正式部署。推送后部署失败可以重试，无需重新编辑文章。

MIT License。
