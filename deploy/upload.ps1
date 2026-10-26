# 构建正式版本并上传到服务器（第一次部署和以后每次更新游戏都用这个）
#   powershell -ExecutionPolicy Bypass -File deploy\upload.ps1 -Server ubuntu@服务器IP
# 注意：本文件必须保存为「UTF-8 带 BOM」，否则 Windows PowerShell 5.1 会读错中文注释，
# 吞掉后面的代码行。
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [string]$Key = "$HOME\.ssh\guandan_hk"
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)

if (-not (Test-Path '.env.production.local')) {
  throw '缺少 .env.production.local（信令和 TURN 配置），见 deploy/setup.sh 运行结束时的提示'
}

npm run build
if ($LASTEXITCODE -ne 0) { throw '构建失败' }
if (-not (Test-Path 'dist\index.html')) { throw 'dist 里没有 index.html，构建结果不对' }

$ssh = @('-i', $Key, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new')

# 远程命令都用单引号写死路径，不经过 PowerShell 变量替换，避免路径变量为空时误操作其他目录
ssh @ssh $Server 'rm -rf /tmp/guandan-upload'
if ($LASTEXITCODE -ne 0) { throw '连接服务器失败' }

scp @ssh -r dist "${Server}:/tmp/guandan-upload"
if ($LASTEXITCODE -ne 0) { throw '上传失败' }

# 先确认上传的内容完整，再整体替换网页目录
ssh @ssh $Server 'set -eu; test -f /tmp/guandan-upload/index.html; rm -rf /var/www/guandan/*; cp -r /tmp/guandan-upload/. /var/www/guandan/; chmod -R u=rwX,go=rX /var/www/guandan; rm -rf /tmp/guandan-upload; ls -la /var/www/guandan'
if ($LASTEXITCODE -ne 0) { throw '替换网页文件失败' }
Write-Host '上传完成'
