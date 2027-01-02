# Infinite Canvas 独立 Web 版

仅部署浏览器应用。作品、画布和历史保存在浏览器 IndexedDB 中。密钥仅在 `https://canvas.yurenapi.com` 的 localStorage 中以明文保存，一把密钥对应一个随机分组标识。不要在共享设备上导入。通过「设置 → 生图渠道 → 移除密钥」删除此设备的副本，或在 YurenAPI 密钥管理中撤销。清除全站浏览数据也会删除作品。

## 接口与权限

- 入口为 `/connect`。无 opener 时提供手动粘贴。禁止通过 URL 传递密钥。
- 浏览器直接请求 `https://yurenapi.cn/v1/models`，20 秒超时。只向同一来源发送生图请求，不使用 Cookie、重定向或本地代理。导入和更改端点都不会生成图片。
- 一把密钥对应一个渠道，可同时使用多个平台的生图模型。主站导入时优先使用分组名，手动导入时使用「生图渠道」及序号，可自行重命名。更新、重新导入和启动时都按密钥获取完整清单，主站传来的平台标记不会限制模型范围。
- 收录有图片输出或生图能力的模型、模型表中的 ID、已知的 GPT、Grok 和 Gemini 生图系列。排除用途不明的别名、视频及仅支持识图的模型。系列只参与排序和特有参数处理。授权与计费由网关决定。
- 独立站禁用动态调用脚本、第三方工作台插件、配置导入及导出。提示词库仍可读取 GitHub 上的 JSON，不附带密钥。
- 主站「即刻接入」只将当前账号可用且已启用、后台名称含「生图」或「生圖」的分组列入生图渠道。密钥名称、备注和生图开关不参与分类。可用模型按密钥验证，实际授权和计费由 YurenAPI 负责。
- 有生图分组时，首次打开「即刻接入」会展示操作指引，同一浏览器按主站账号记录展示状态。可通过弹窗右上角的「接入教程」重看，完整图文教程在 `/connect/guide`。用户点击「导入到 Canvas」后才向新窗口传递密钥，取消、超时和重试均可复用同一把密钥。
- 两站配套更新时先发布 Canvas，再发布主站，确保新教程和 `auto` 标记已可用。`auto` 用于没有单一受支持平台标记的分组，所有平台标记都按手动导入流程识别可用的生图模型。

## 选择生图端点

在「设置 → 生图渠道」找到对应密钥，展开「模型端点」。每个模型独立选择，浏览器自动保存。刷新、更新模型、临时下架后恢复或重新导入同一把密钥都会保留选择。移除密钥会一起清除选择。

| 端点 | 文生图 | 带参考图编辑 |
| --- | --- | --- |
| OpenAI /v1（默认） | `POST /v1/images/generations`，JSON 中传递原始模型 ID | `POST /v1/images/edits`，通过 multipart 提交模型和参考图，Grok 使用其 JSON 格式 |
| Gemini /v1beta | `POST /v1beta/models/{model}:generateContent` | 同一端点，通过 `inlineData` 发送参考图 |

没有手动设置端点的模型（包括已导入的 Gemini）使用 OpenAI /v1。网关必须支持对应分组和模型的 Images 请求。仅支持 Gemini 原生协议的分组请手动改用 /v1beta。端点不兼容时不会自动切换协议或跨端点重发。

## 断线取回

使用 OpenAI /v1 的 GPT 和 Grok 生图先提交到 `/v1/images/generations/async` 或 `/v1/images/edits/async`，浏览器保存任务编号，再每 3 秒查询一次 `/v1/images/tasks/{id}`。切回标签页或恢复网络时立即查询。断网、刷新或离开页面都不影响网关生成，重新打开后继续查询同一个任务。Gemini 生图、其他未声明异步能力的别名以及所有 /v1beta 请求均直接发送。

以下情况改用直接请求：

- 本站没有启用图片转发，见下方「启用」。
- 网关没有接受任务，例如返回 404 或 503。
- 任务没有生成图片就结束，例如上游账号额度用完。这种任务不扣费，而直接请求会换用其他账号。违反内容政策的除外，页面会直接提示，不再请求。
- 图片已生成，但网关连续 1 分钟无法存入对象存储，常见原因是上游只返回链接。之后同一把密钥直到重新打开页面都用直接请求。网关如果在半小时内恢复存储，原任务仍会扣费。

其他规则：

- 提交时断网则无法确认网关是否收到，页面会提示到用量记录核对，不会自动重发。
- 排队超过 10 分钟会自动取消，不扣费。连续 10 分钟取不到结果时停止等待，重新打开页面会继续。
- 停止生成只能取消尚未开始的任务，已经开始的仍会完成并计费。
- 上游只给链接、不给图片内容时，创作页直接显示链接，画布节点双击查看。图片没有存入浏览器，链接失效后无法显示。

### 启用

网关把任务图片存入私有对象存储，只给出短期签名链接。浏览器不能直接读取，由本站 Nginx 转发：

1. 按文件内的说明安装 `task-images.conf`，执行 `nginx -t` 后重载。`curl -I https://canvas.yurenapi.com/task-images/` 应返回 204。
2. 安排定期清理。改图时上传的参考图保存在网关数据库的 `media_tasks` 表，不会自动清理。以下语句可以重复执行，只清除完成超过一天的请求内容，不影响图片、状态、费用和用量记录：

```sql
UPDATE media_tasks SET request_body = NULL
WHERE media_kind = 'image' AND request_body IS NOT NULL
  AND completed_at < now() - interval '1 day'
  AND ((status = 'succeeded' AND billing_state = 'settled') OR status IN ('failed', 'cancelled', 'expired'));
```

删除 `task-images.conf` 并重载 Nginx 即可退回直接请求，不用重新发版。已经提交的任务要等重新启用后才能取回。

## 跨窗口约定 v1

发送方为 `https://yurenapi.cn`，接收方为 `https://canvas.yurenapi.com`。双方校验完整 `event.origin`、预期 `event.source`、消息类型、字段、随机 nonce 和有效期。固定目标来源，禁止使用星号。使用用户点击同步打开空白新窗口并导航到固定的 `/connect` 地址。浏览器拦截或 COOP 隔离 opener 时改用手动复制，不在 URL 或日志写入密钥。

| 方向 | type | 额外字段 |
| --- | --- | --- |
| Canvas 到主站 | `yuren.canvas.ready` | 无 |
| 主站到 Canvas | `yuren.canvas.import` | `key`、`platform`（`openai`、`grok`、`gemini` 或 `auto`）、`groupName` |
| 主站到 Canvas | `yuren.canvas.cancel` | 无 |
| Canvas 到主站 | `yuren.canvas.result` | `status`（`ok` 或 `failed`） |

每条消息都带 `type`、`version: 1`、`nonce`、`expiresAt`。挑战由 Canvas 使用 `crypto.randomUUID()` 生成，`expiresAt` 为发出后 120 秒的 Unix 毫秒时间戳，其余消息原样返回。主站从点击起最多等 120 秒，只发送一次。接收方仅在模型验证和存储成功后回报成功。两端在结束时清理监听和临时引用，Canvas 解除 opener 关系。

## 验收

从仓库根目录执行。浏览器验收使用自建的隔离 Chromium 上下文，拦截所有 YurenAPI 请求。可指定 `YUREN_DIST` 指向单独准备且启用入口的仪表盘测试构建，未指定时仅模拟打开窗口的网页。使用 `CANVAS_LIVE=1` 时只有 Canvas 静态 GET 访问线上，模型和计费仍为模拟。

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @infinite-canvas/web typecheck
pnpm --filter @infinite-canvas/web build
(cd packages/workbench && node --import tsx --import ./tests/helpers/web-env.mjs --test --test-skip-pattern="构建后的插件共享宿主" tests/*.test.ts)
testdir=$(mktemp -d)
echo '{"private":true}' > "$testdir/package.json"
pnpm --dir "$testdir" add -D @playwright/test@1.63.0
pnpm --dir "$testdir" exec playwright install chromium
YUREN_FRONTEND="$testdir" CANVAS_REPORT="$testdir/report" node scripts/yuren/browser-check.mjs
```

默认使用 Chromium。涉及网络请求、存储或生成流程的改动还要用 Safari 内核各跑一遍：先执行 `playwright install webkit`，再设置 `CANVAS_BROWSER=webkit`，此时相当于无痕窗口；加上 `CANVAS_PROFILE=<空目录>` 则相当于普通窗口。

## 构建和部署

从干净的独立分支构建。只把必要静态资源、许可证和容器 Nginx 配置放进构建上下文。镜像以 Git 完整提交号标识，原版授权见仓库 LICENSE 和站点 `/LICENSE.txt`。

```bash
deploy/yuren/build.sh
revision=$(git rev-parse HEAD)
docker save "yuren/infinite-canvas:$revision" | gzip > "/tmp/canvas-$revision.tar.gz"
```

将压缩包、`compose.yaml`、`packages/workbench/public/models/image-models.json` 与所需站点文件传到目标机的独立暂存目录。首次启动前先把模型表放到 `/opt/infinite-canvas/models/`，否则容器会挂载空目录，模型只按版本号排列。校验 SHA-256 后用 `docker load -i` 导入。将 Compose 配置放在 `/opt/infinite-canvas` 并设置 `.env` 中唯一的变量 `CANVAS_REVISION` 为完整版本号。仅运行此目录的 `docker compose up -d --no-build --pull never --wait`。检查 `http://127.0.0.1:13000/healthz`、SPA 深层链接和容器资源限制。

只更新模型表时，把新文件传到同一目录的临时文件名，再用 `mv` 替换 `/opt/infinite-canvas/models/image-models.json`，用户下次打开页面即生效，不用重建镜像或重启容器。

首次上线前先备份 Nginx 配置，确认端口和站名未占用。用 `site-http.conf` 独立启用同名虚拟主机，验证 Host 及 HTTP-01。用 Certbot webroot 为单一域名签发证书，成功后改用 `site-https.conf`。每次变更都要先 `nginx -t` 再 `systemctl reload nginx`。不要重建主站或旧生图站。证书续期使用相同 webroot，并在续期成功后检查并平滑重载 Nginx。

更新时保留之前的 .env、Compose 与镜像。回退时恢复对应版本文件，在独立目录再次运行上述 Compose 命令。首次部署如需彻底下线，先只停用新站软链接，检查并重载 Nginx，再在独立目录执行 `docker compose down`。DNS、证书及其他服务应单独处理。
