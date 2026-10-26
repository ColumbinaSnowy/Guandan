#!/usr/bin/env bash
# 服务器一键安装：网页（nginx + HTTPS）、PeerJS 信令、TURN 中转（coturn）。
# 适用于 Ubuntu 24.04。在服务器上运行（可以重复运行，会覆盖之前的配置）：
#   sudo bash setup.sh <域名> <邮箱> <服务器公网IP> <TURN密码>
# 例如：
#   sudo bash setup.sh game.example.com me@example.com 43.1.2.3 一个长的随机密码
# 还没有域名时，域名位置填服务器 IP：先用 http://IP 访问，跳过 HTTPS 证书；有了域名再用域名重新运行一次。
set -euo pipefail

if [ "$#" -ne 4 ]; then
  echo "用法：sudo bash setup.sh <域名或IP> <邮箱> <服务器公网IP> <TURN密码>" >&2
  exit 1
fi
DOMAIN=$1
EMAIL=$2
PUBLIC_IP=$3
TURN_PASS=$4
if [[ "$DOMAIN" =~ ^[0-9.]+$ ]]; then
  USE_HTTPS=0
  SERVER_NAME=_
else
  USE_HTTPS=1
  SERVER_NAME=$DOMAIN
fi
TURN_USER=guandan
SITE_USER=${SUDO_USER:-root}
WEB_ROOT=/var/www/guandan

echo "==> 安装软件"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y nginx certbot python3-certbot-nginx coturn nodejs npm

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 16 ]; then
  echo "Node.js 版本太旧（$(node -v)），请使用 Ubuntu 24.04 镜像" >&2
  exit 1
fi
npm install -g peer@1.0.2

echo "==> 网页目录：$WEB_ROOT（属于 $SITE_USER，方便直接上传）"
mkdir -p "$WEB_ROOT"
chown -R "$SITE_USER":"$SITE_USER" "$WEB_ROOT"
if [ ! -f "$WEB_ROOT/index.html" ]; then
  echo '<!doctype html><meta charset="utf-8"><title>掼蛋</title><p>服务器已就绪，等待上传游戏文件。</p>' > "$WEB_ROOT/index.html"
fi

echo "==> PeerJS 信令服务（只监听本机 9000 端口，由 nginx 通过 /signal/ 转发）"
cat > /etc/systemd/system/peerjs.service <<EOF
[Unit]
Description=PeerJS signaling server for guandan
After=network.target

[Service]
ExecStart=$(command -v peerjs) --port 9000 --path / --proxied
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable peerjs
systemctl restart peerjs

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

    # 信令：转发给本机的 PeerJS（WebSocket）
    location /signal/ {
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
  echo "==> HTTPS 证书（Let's Encrypt，自动续期）"
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect
else
  echo "==> 还没有域名，跳过 HTTPS 证书"
fi

echo "==> TURN 中转（coturn）"
PRIVATE_IP=$(hostname -I | awk '{print $1}')
cat > /etc/turnserver.conf <<EOF
listening-port=3478
fingerprint
lt-cred-mech
realm=$DOMAIN
user=$TURN_USER:$TURN_PASS
# 云服务器的公网 IP 是映射到内网 IP 上的
external-ip=$PUBLIC_IP/$PRIVATE_IP
# 中转用的 UDP 端口范围（防火墙要放行这一段）
min-port=49160
max-port=49200
# 账号写在网页里是公开的，所以限制用量，防止被滥用
total-quota=40
user-quota=12
max-bps=300000
no-cli
no-tls
no-dtls
no-multicast-peers
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
EOF
if [ -f /etc/default/coturn ]; then
  sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
fi
systemctl enable coturn
systemctl restart coturn

echo
echo "==> 完成。检查各服务状态："
systemctl is-active nginx peerjs coturn
echo
echo "本地 .env.production.local 请写入："
echo "VITE_SIGNAL=/signal/"
echo "VITE_TURN_URL=turn:$PUBLIC_IP:3478,turn:$PUBLIC_IP:3478?transport=tcp"
echo "VITE_TURN_USER=$TURN_USER"
echo "VITE_TURN_PASS=$TURN_PASS"
