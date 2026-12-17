# SPDX-License-Identifier: MIT
<#
.SYNOPSIS
  把测试通过的插件部署到本机 DSH 客户端。

.DESCRIPTION
  流程固定为：源码就在本项目目录里改 → 本地测试 → 打包 → 备份旧安装 → 覆盖两份装机副本 → 校验哈希。
  任何一步失败都会立刻停下，不会留下半个部署。

.PARAMETER SkipTest
  跳过测试，仅用于已经手动跑过测试的重复部署。

.EXAMPLE
  pwsh -File scripts\deploy.ps1
#>
param(
  [switch]$SkipTest,
  [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'Stop'
$Node = 'C:\Users\Administrator\AppData\Local\Doubao\User Data\sandbox_runtime\bases\ca52cca8393ceb2a8741a52854fa7fa0\node\node.exe'
$Npm = Join-Path (Split-Path -Parent $Node) 'npm.cmd'
$PackageName = '@mrbisnb/dsh-session-cleaner'
$Version = (Get-Content (Join-Path $ProjectRoot 'package.json') -Raw | ConvertFrom-Json).version
$DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
# 全局插件目录跟着 DSH 安装目录走（<安装根>\plugins），不再写死盘符
$DshRoot = Split-Path -Parent $DshHome
$Targets = @(
  (Join-Path $DshHome 'profiles\desktop\node_modules\@mrbisnb\dsh-session-cleaner'),
  (Join-Path $DshRoot 'plugins\node_modules\@mrbisnb\dsh-session-cleaner')
)
$PackageStore = Join-Path $DshHome 'packages'

function Step($text) { Write-Host "`n=== $text ===" -ForegroundColor Cyan }
function Fail($text) { Write-Host "失败：$text" -ForegroundColor Red; exit 1 }

# 同名包冲突保护：npm 上的 `dsh-session-cleaner` 属于 fountunt。本项目已改名为
# `@mrbisnb/dsh-session-cleaner`，但装机目录仍可能是别人的同名包，因此只要
# package.json 里声明的 repository 不是本项目、或包名对不上，就一律拒绝覆盖。
function Assert-Ours($target) {
  $manifest = Join-Path $target 'package.json'
  if (-not (Test-Path $manifest)) { return }
  $installed = Get-Content $manifest -Raw | ConvertFrom-Json
  $repo = [string]$installed.repository.url
  if ([string]$installed.name -ne $PackageName) {
    Fail "目标目录里装的是别的包（name=$($installed.name)，version=$($installed.version)），拒绝覆盖：$target"
  }
  if ($repo -and $repo -notmatch 'mrbISNB') {
    Fail "目标目录里装的是另一个同名包（repository=$repo，version=$($installed.version)），拒绝覆盖：$target"
  }
}

$dist = Join-Path $ProjectRoot 'dist'
# npm pack 的产物名把作用域摊平：@mrbisnb/dsh-session-cleaner → mrbisnb-dsh-session-cleaner
$TarballName = "$($PackageName -replace '^@', '' -replace '/', '-')-$Version.tgz"
$tgz = Join-Path $dist $TarballName

Step "1/6 本地测试（在项目目录内，不碰客户端）"
if ($SkipTest) {
  Write-Host '按要求跳过'
} else {
  Push-Location $ProjectRoot
  try {
    & $Node 'test\compat-test.mjs'
    if ($LASTEXITCODE -ne 0) { Fail '兼容测试未通过，已停止部署' }
    & $Node 'test\edge-test.mjs'
    if ($LASTEXITCODE -ne 0) { Fail '缺陷回归测试未通过，已停止部署' }

    # 迁移检查要一个带会话的假 home，跑完就删
    $relocHome = Join-Path $env:TEMP ("reloc-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path (Join-Path $relocHome '.dsh\sessions') -Force | Out-Null
    try {
      & $Node 'scripts\seed-fake-home.mjs' $relocHome | Out-Null
      & $Node 'scripts\relocation-check.mjs' $ProjectRoot $relocHome
      if ($LASTEXITCODE -ne 0) { Fail '迁移检查未通过，已停止部署' }
    } finally { Remove-Item $relocHome -Recurse -Force -ErrorAction SilentlyContinue }
  } finally { Pop-Location }
}

Step "2/6 打包"
New-Item -ItemType Directory -Path $dist -Force | Out-Null
if (Test-Path $tgz) { Remove-Item $tgz -Force }
Push-Location $ProjectRoot
try {
  $env:Path = (Split-Path -Parent $Node) + ';' + $env:Path
  & $Npm pack --pack-destination $dist --silent | Out-Null
} finally { Pop-Location }
if (-not (Test-Path $tgz)) { Fail '打包没有产出 tgz' }
Write-Host ("包：{0} ({1} 字节)" -f $tgz, (Get-Item $tgz).Length)

Step "3/6 备份现有安装"
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $ProjectRoot "dist\backup\$stamp"
foreach ($target in $Targets) {
  Assert-Ours $target
  if (Test-Path $target) {
    $safeName = ($target -replace '^[A-Za-z]:', '') -replace '[\\/:*?"<>|]', '_'
    $dest = Join-Path $backupRoot $safeName
    New-Item -ItemType Directory -Path $dest -Force | Out-Null
    Copy-Item (Join-Path $target '*') $dest -Recurse -Force
    Write-Host "已备份 $target"
  } else {
    Write-Host "跳过（不存在）：$target"
  }
}

Step "4/6 解包并覆盖"
$stage = Join-Path $env:TEMP "deploy-$PackageName"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Push-Location $stage
try { tar -xzf $tgz } finally { Pop-Location }
if (-not (Test-Path (Join-Path $stage 'package\index.js'))) { Fail '解包结果不完整' }

foreach ($target in $Targets) {
  $parent = Split-Path -Parent $target
  $modules = Split-Path -Parent $parent
  # 作用域目录（@mrbisnb）首次安装时并不存在，只要 node_modules 在就自己建
  if (-not (Test-Path $parent)) {
    if (-not (Test-Path $modules)) { Write-Host "跳过（node_modules 不存在）：$target"; continue }
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  New-Item -ItemType Directory -Path $target -Force | Out-Null
  Copy-Item (Join-Path $stage 'package\*') $target -Recurse -Force
  Write-Host "已部署 $target"
}

Step "5/6 同步稳定安装包"
Copy-Item $tgz (Join-Path $PackageStore $TarballName) -Force

Step "6/6 校验"
$bad = 0
foreach ($target in $Targets) {
  if (-not (Test-Path $target)) { continue }
  foreach ($file in 'index.js', 'client.js', 'package.json') {
    $installed = Join-Path $target $file
    $source = Join-Path $ProjectRoot $file
    if (-not (Test-Path $installed)) { Write-Host "缺失 $installed" -ForegroundColor Red; $bad++; continue }
    if ((Get-FileHash $installed).Hash -ne (Get-FileHash $source).Hash) {
      Write-Host "不一致 $installed" -ForegroundColor Red; $bad++
    }
  }
}
Remove-Item $stage -Recurse -Force
if ($bad -gt 0) { Fail "有 $bad 个文件与源码不一致" }

Write-Host "`n部署完成，全部文件与源码一致。" -ForegroundColor Green
Write-Host '接下来必须完全退出并重启 DSH 客户端（宿主端代码在启动时加载，仅重载页面无效）。' -ForegroundColor Yellow