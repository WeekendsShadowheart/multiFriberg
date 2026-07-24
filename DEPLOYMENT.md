# 部署说明

## 方案一：Render

Render Web Service 原生支持 WebSocket，适合当前 Socket.IO 架构。

1. 在本目录初始化 Git 并推送到自己的 GitHub 仓库：

   ```bash
   git init
   git add .
   git commit -m "Initial weekends release"
   git branch -M main
   git remote add origin https://github.com/YOUR_NAME/multifriberg.git
   git push -u origin main
   ```

2. 登录 Render，选择 **New > Blueprint**，连接该仓库。仓库根目录的 `render.yaml` 会在新加坡区域创建单实例的免费 Node Web Service。
3. 首次部署完成后，在服务的 **Environment** 中添加：

   ```text
   PUBLIC_ORIGIN=https://你的服务名.onrender.com
   ```

4. 重新部署，然后访问：

   ```text
   https://你的服务名.onrender.com/api/health
   ```

   返回 `"ok": true` 即表示 HTTP 服务与数据库加载正常。再用两个无痕窗口创建和加入同一房间，验证 WebSocket。

5. 自定义域名时，在 Render 的 **Settings > Custom Domains** 添加域名，再按页面给出的记录修改 DNS。HTTPS 由 Render 自动签发。

当前房间状态在内存中，所以实例数固定为 `1`。不要打开多实例自动扩容，否则不同玩家可能被分到不同进程。

## 方案二：Linux VPS + Docker

以下命令以 Ubuntu 24.04 为例。

1. 安装 Docker：

   ```bash
   sudo apt update
   sudo apt install -y docker.io docker-compose-v2 nginx certbot python3-certbot-nginx
   sudo systemctl enable --now docker nginx
   ```

2. 把项目放到服务器的 `/opt/weekends`，然后启动：

   ```bash
   cd /opt/weekends
   PUBLIC_ORIGIN=https://cs.example.com sudo -E docker compose up -d --build
   curl http://127.0.0.1:3000/api/health
   ```

3. 新建 `/etc/nginx/sites-available/multifriberg`：

   ```nginx
   server {
       listen 80;
       server_name cs.example.com;

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_read_timeout 120s;
       }
   }
   ```

4. 启用站点和 HTTPS：

   ```bash
   sudo ln -s /etc/nginx/sites-available/multifriberg /etc/nginx/sites-enabled/multifriberg
   sudo nginx -t
   sudo systemctl reload nginx
   sudo certbot --nginx -d cs.example.com
   ```

5. 更新版本：

   ```bash
   cd /opt/weekends
   git pull --ff-only
   sudo docker compose up -d --build
   curl --fail http://127.0.0.1:3000/api/health
   sudo docker compose logs --tail=100 game
   ```

当前仓库附带的 `deploy/nginx-weekends.conf` 已将 `47.123.4.244` 配置为
`server_name`，服务器项目目录为 `/opt/weekends`。

### 服务器目录未使用 Git

当前 `/opt/weekends` 若没有 `.git`，请在开发机项目目录运行：

```bash
rsync -az \
  --exclude node_modules \
  --exclude data/.import-cache \
  --exclude test-artifacts \
  --exclude .git \
  --exclude .env \
  ./ root@47.123.4.244:/opt/weekends/
```

该命令不会使用 `--delete`，也不会覆盖服务器的 `.env`。

### 服务器无法从 Docker Hub 拉取基础镜像

可在能访问 Docker Hub 的开发机上构建 Linux 镜像并直接传给服务器：

```bash
docker build --platform linux/amd64 -t multifriberg:latest .
docker save multifriberg:latest |
  gzip |
  ssh root@47.123.4.244 'gunzip | docker load'
```

然后在服务器上跳过构建并启动已导入的镜像：

```bash
cd /opt/weekends
PUBLIC_ORIGIN=http://47.123.4.244 docker compose up -d --no-build --force-recreate
curl --fail http://127.0.0.1:3000/api/health
docker compose logs --tail=100 game
```

若服务器的 `uname -m` 返回 `aarch64`，构建时把 `linux/amd64` 改为
`linux/arm64`。

## 数据更新

数据导入不需要在生产容器中运行。建议在开发机更新、校验后提交 `data/players.json`：

```bash
export LIQUIPEDIA_USER_AGENT='weekends/1.0 (https://cs.example.com; you@example.com)'
npm run data:import
npm run data:check
git add data/players.json
git commit -m "Update player database"
git push
```

导入必须使用 Liquipedia 官方 API，并遵守限速和 CC BY-SA 署名要求。
