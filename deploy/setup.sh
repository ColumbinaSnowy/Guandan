#!/usr/bin/env bash
# 服务器一键安装：网页（nginx + HTTPS）和游戏服务器（Node.js，由 nginx 把 /ws/ 转发过去）。
# 适用于 Ubuntu 24.04。在服务器上运行（可以重复运行，会覆盖之前的配置；已有的证书会保留）：
#   sudo bash setup.sh <域名> <邮箱>
# 例如：
#   sudo bash setup.sh game.example.com me@example.com
# 还没有域名时，域名位置填服务器 IP：先用 http://IP 访问，跳过 HTTPS 证书；有了域名再用域名重新运行一次。
# 装好以后，在自己电脑上运行 deploy\upload.ps1 上传网页和游戏服务器。
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "用法：sudo bash setup.sh <域名或IP> <邮箱>" >&2
  exit 1
fi
DOMAIN=$1
EMAIL=$2
if [[ "$DOMAIN" =~ ^[0-9.]+$ ]]; then
  USE_HTTPS=0
  SERVER_NAME=_
else
  USE_HTTPS=1
  SERVER_NAME=$DOMAIN
fi
SITE_USER=${SUDO_USER:-root}
WEB_ROOT=/var/www/guandan
APP_DIR=/opt/guandan
DATA_DIR=/var/lib/guandan

echo "==> 安装软件"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y nginx certbot python3-certbot-nginx nodejs

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node.js 版本太旧（$(node -v)），需要 18 以上，请使用 Ubuntu 24.04 镜像" >&2
  exit 1
fi

echo "==> 停用旧版本的 PeerJS 信令和 TURN 中转（现在由游戏服务器直接转发消息，用不到了）"
for svc in peerjs coturn; do
  if systemctl list-unit-files "$svc.service" >/dev/null 2>&1; then
    systemctl disable --now "$svc" 2>/dev/null || true
  fi
done
rm -f /etc/systemd/system/peerjs.service

echo "==> 目录：网页 $WEB_ROOT、程序 $APP_DIR（属于 $SITE_USER，方便直接上传），房间数据 $DATA_DIR"
mkdir -p "$WEB_ROOT" "$APP_DIR"
chown -R "$SITE_USER":"$SITE_USER" "$WEB_ROOT" "$APP_DIR"
if [ ! -f "$WEB_ROOT/index.html" ]; then
  echo '<!doctype html><meta charset="utf-8"><title>掼蛋</title><p>服务器已就绪，等待上传游戏文件。</p>' > "$WEB_ROOT/index.html"
fi
# 游戏服务器用单独的系统用户运行，只能写房间数据目录
id -u guandan >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin guandan
mkdir -p "$DATA_DIR/rooms"
chown -R guandan:guandan "$DATA_DIR"

echo "==> 游戏服务器（只监听本机 9000 端口，由 nginx 通过 /ws/ 转发）"
cat > /etc/systemd/system/guandan.service <<EOF
[Unit]
Description=Guandan game server
After=network.target

[Service]
ExecStart=$(command -v node) $APP_DIR/server.cjs
Environment=PORT=9000 HOST=127.0.0.1 DATA_DIR=$DATA_DIR/rooms
WorkingDirectory=$DATA_DIR
User=guandan
Restart=always
RestartSec=2
# 停止时先发 SIGTERM，程序会保存好房间再退出
KillSignal=SIGTERM
TimeoutStopSec=10
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable guandan
if [ -f "$APP_DIR/server.cjs" ]; then
  systemctl restart guandan
else
  echo "    还没有上传游戏服务器，上传后会自动启动"
fi

echo "==> nginx"
cat > /etc/nginx/sites-available/guandan <<EOF
server {
    listen 80 default_server;
    server_name $SERVER_NAME;
    root $WEB_ROOT;
    index index.html;

    gzip on;
    gzip_types text/css application/javascript application/json application/manifest+json image/svg+xml;

    # 带哈希的静态文件可以长期缓存；index.html 每次都检查更新，保证更新游戏后大家拿到新版本
    location /assets/ {
        expires 30d;
        add_header Cache-Control "public, immutable";
    }
    location = /index.html {
        add_header Cache-Control "no-cache";
    }
    location / {
        try_files \$uri \$uri/ /index.html;
    }

    # 游戏服务器（WebSocket）
    location /ws/ {
        proxy_pass http://127.0.0.1:9000/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/guandan /etc/nginx/sites-enabled/guandan
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

if [ "$USE_HTTPS" = 1 ]; then
  echo "==> HTTPS 证书（Let's Encrypt，自动续期；已有证书时直接重新装上）"
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect --keep-until-expiring
else
  echo "==> 还没有域名，跳过 HTTPS 证书"
fi

echo
echo "==> 完成。服务状态："
systemctl is-active nginx guandan || true
echo "云服务器防火墙只需要放行 22、80、443；以前给 TURN 开的 3478 和 49160-49200 可以关掉了。"
