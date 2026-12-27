# 芊茗静语的专属空间

个人网站采用 **GitHub Pages + Cloudflare Workers + D1** 架构。GitHub Pages 提供前端静态页面；Cloudflare Worker 提供在线 API；D1 保存需要跨设备同步的数据。Worker 是按请求运行的无服务器服务，不需要常驻进程。

## 访问地址

- 网站：<https://qmjy1.github.io/>
- API：<https://qmjy-portal.qmjy.workers.dev>
- 日常健康检查：<https://qmjy-portal.qmjy.workers.dev/health>
- 完整数据库结构检查：<https://qmjy-portal.qmjy.workers.dev/health?deep=1>（用于部署验证，不用于前端定时轮询）

## 服务职责

| 部分 | 用途 |
| --- | --- |
| GitHub Pages（`public/`） | 个人主页、样式、脚本、静态资料、头像、音乐文件和历史论坛快照 |
| Cloudflare Worker（`worker/`） | 资料同步、头像上传、论坛 API、音乐上传与读取、AI、在线五子棋 |
| Cloudflare D1 | 资料、论坛、会话、限流及在线游戏状态 |
| GitHub Actions | 测试、部署 Pages、执行 D1 migrations 并部署 Worker |

## 功能与数据持久化

- 个人资料、媒体账号和头像：通过 Worker 写入 D1 或 Worker 关联的存储；前端保留静态头像和资料作为回退。
- 论坛：读取 D1 新帖子并与 `public/data/forum.json` 历史快照合并。
- 音乐盒：`tools/build-music-manifest.mjs` 分别生成静态曲库 `public/data/music.json` 与社区上传曲库 `public/data/community-music.json`；在线时由 Worker/D1 提供社区曲目，Worker 或 D1 不可用时由 Pages 合并两份清单并直接播放仓库文件。在线上传使用 Worker 与 GitHub 存储令牌。
- AI：Worker 调用 DeepSeek API。需要在 GitHub Actions Secrets 配置 `DEEPSEEK_API_KEY`。
- 在线五子棋：通过 Worker API 保存游戏状态；离线小游戏不依赖后端。
- 静态回退：Worker 暂时不可达时，主页、静态资料、历史论坛快照和仓库内音乐仍应可浏览；资料同步、上传、AI 和在线联机等在线功能需要 Worker 恢复。

## 自动部署

推送到 `main` 后：

1. `Deploy GitHub Pages` 验证前端与静态资源并部署 `public/`。
2. `Deploy Cloudflare Worker` 应用 D1 migrations、部署 Worker 与静态资源、同步必要密钥，并执行健康检查和 API smoke tests。

需要配置的 GitHub Actions Secrets：

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `DEEPSEEK_API_KEY`（可放在 GitHub Actions Secrets 自动同步；也可直接配置在 Cloudflare Worker Secrets。两处都未配置时，AI 功能不可用。）
- `MUSIC_GITHUB_TOKEN`
- `ADMIN_PASSWORD`（可选；管理员密码，至少 16 个字符）
- `OWNER_MODE_PASSWORD`（可选；主人模式密码，至少 16 个字符）

管理员密码和主人模式密码也可以直接配置为 Cloudflare Worker Secrets。若 GitHub Actions 中未设置对应 Secret，部署工作流不会清除或覆盖 Cloudflare 中已有的值；若在 GitHub Actions 中设置，则每次部署时会同步到 Worker。

在 GitHub 上配置的步骤：打开仓库 **Settings → Secrets and variables → Actions → New repository secret**，分别创建 `ADMIN_PASSWORD` 和 `OWNER_MODE_PASSWORD`，各自使用独立的强密码且不少于 16 个字符。保存后推送一次提交即可触发 Worker 自动同步。当前部署探测若对某项显示配置警告，代表该登录入口尚不可用：`ADMIN_PASSWORD` 影响资料与头像管理，`OWNER_MODE_PASSWORD` 影响 AI 主人模式；普通访客主页和 AI 访客模式不依赖这两项密码。

不要将任何 Token、管理员密码或第三方 API 密钥写入网页源码、仓库文件或公开日志。

## 目录

- `public/`：GitHub Pages 静态发布内容，也是当前网站实际部署的目录；页面入口为 `public/index.html`，后端适配器为 `public/github-pages.js`。
- 仓库根目录的 `index.html` 和 `my_ultimate_portal.py` 属于旧版本地服务遗留文件，不参与当前 Pages/Worker 部署；修改线上网站时以 `public/` 和 `worker/` 为准。
- `public/data/profile.json`：公开资料的恢复快照
- `public/data/forum.json`：历史论坛帖子快照
- `public/data/music.json`：静态曲库清单
- `public/data/community-music.json`：社区上传曲库的离线恢复清单
- `worker/`：Cloudflare Worker API
- `migrations/`：D1 数据库迁移
- `tests/`：Pages 与 Worker 回归测试
- `.github/workflows/`：自动测试与部署流程

## 故障排查

- 日常健康检查 `/health` 只执行一次轻量 D1 查询，确认返回 `status: ok` 且 `database: ok`。
- 部署验证使用 `/health?deep=1` 检查所有功能依赖的表和字段；不要让每个访客定时执行完整结构检查。
- 若健康检查正常但 AI 不可用，检查 `DEEPSEEK_API_KEY`、DeepSeek 上游状态及 Worker 日志。
- 若健康检查失败，检查 Cloudflare Worker 部署记录、D1 绑定与 Cloudflare 状态。
- 前端对只读 API 设置超时并有限重试；写入请求不会自动重放，避免重复提交。
- 前端定期执行轻量 Worker/D1 检查；网络恢复后清除离线提示，并重新加载当前页面数据与首页统计。
