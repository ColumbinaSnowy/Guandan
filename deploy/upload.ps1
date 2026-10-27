# 构建正式版本并上传到服务器：网页和游戏服务器（第一次部署和以后每次更新游戏都用这个）
#   powershell -ExecutionPolicy Bypass -File deploy\upload.ps1 -Server ubuntu@服务器IP
# 第一次之前先在服务器上运行 deploy/setup.sh。
# 注意：本文件必须保存为「UTF-8 带 BOM」，否则 Windows PowerShell 5.1 会读错中文注释，
# 吞掉后面的代码行。
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [string]$Key = "$HOME\.ssh\guandan_hk"
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)

npm run build
if ($LASTEXITCODE -ne 0) { throw '网页构建失败' }
if (-not (Test-Path 'dist\index.html')) { throw 'dist 里没有 index.html，构建结果不对' }
npm run build:server
if ($LASTEXITCODE -ne 0) { throw '游戏服务器构建失败' }
if (-not (Test-Path 'dist-server\server.cjs')) { throw 'dist-server 里没有 server.cjs，构建结果不对' }

$ssh = @('-i', $Key, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new')

# 远程命令都用单引号写死路径，不经过 PowerShell 变量替换，避免路径变量为空时误操作其他目录
ssh @ssh $Server 'test -f /etc/systemd/system/guandan.service || { echo 服务器上还没有安装游戏服务，请先运行 deploy/setup.sh >&2; exit 1; }; rm -rf /tmp/guandan-upload; mkdir -p /tmp/guandan-upload'
if ($LASTEXITCODE -ne 0) { throw '连接服务器失败，或者还没有运行 setup.sh' }

scp @ssh -r dist "${Server}:/tmp/guandan-upload/web"
if ($LASTEXITCODE -ne 0) { throw '上传网页失败' }
scp @ssh dist-server/server.cjs "${Server}:/tmp/guandan-upload/server.cjs"
if ($LASTEXITCODE -ne 0) { throw '上传游戏服务器失败' }

# 先确认上传的内容完整，再替换；游戏服务器重启时会先保存房间，大家的页面会自动重连
ssh @ssh $Server 'set -eu; test -f /tmp/guandan-upload/web/index.html; test -s /tmp/guandan-upload/server.cjs; cp /tmp/guandan-upload/server.cjs /opt/guandan/server.cjs.new; mv /opt/guandan/server.cjs.new /opt/guandan/server.cjs; sudo -n systemctl restart guandan; rm -rf /var/www/guandan/*; cp -r /tmp/guandan-upload/web/. /var/www/guandan/; chmod -R u=rwX,go=rX /var/www/guandan /opt/guandan; rm -rf /tmp/guandan-upload; sleep 2; systemctl is-active guandan; curl -fsS http://127.0.0.1:9000/'
if ($LASTEXITCODE -ne 0) { throw '替换文件或重启游戏服务器失败（在服务器上用 journalctl -u guandan 查看原因）' }
Write-Host '上传完成'
