<#
  DSH 会话管理器  —  图形界面，勾选删除 DeepSeek Harness 的会话
  作者：为 Administrator 定制
  安全约定：
    1) 只允许删除 <用户目录>\.dsh\sessions\<工作区>\session-<uuid> 形态的目录
    2) 拒绝删除任何符号链接/目录联接（避免 12-06 那次 rmdir 穿透事故重演）
    3) 默认先移动到本机备份目录，之后可手工恢复；勾选后才是永久删除
    4) 改动 workspace.json 前自动留 .bak
#>
[CmdletBinding()]
param(
    [switch]$SelfTest,
    [switch]$TestDelete
)

$ErrorActionPreference = 'Stop'

# ---------------- 常量 ----------------
$script:DshHome      = Join-Path $env:USERPROFILE '.dsh'
$script:SessionsRoot = Join-Path $script:DshHome 'sessions'
$script:ProjCacheDir = Join-Path $script:DshHome 'storages\session_projcache\sessions'
$script:WorkspaceJson= Join-Path $script:DshHome 'storages\workspace.json'
$script:TrashRoot    = Join-Path $script:DshHome 'session-trash'

$script:LogFile     = Join-Path $env:TEMP 'dsh-session-manager.log'

function Write-Log {
    param([string]$Message)
    try {
        $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
        Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8
    } catch { }
}

function Show-ErrorBox {
    param([string]$Title, [string]$Message)
    Write-Log "$Title :: $Message"
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue
        [void][System.Windows.Forms.MessageBox]::Show($Message, $Title, 'OK', 'Error')
    } catch { }
}

Write-Log "===== 启动 ====="

if (-not (Test-Path -LiteralPath $script:SessionsRoot)) {
    Show-ErrorBox 'DSH 会话管理器' "找不到会话目录：`n$script:SessionsRoot"
    return
}

# ---------------- 工具函数 ----------------
function Find-NodeExe {
    $cands = @()
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $cands += $cmd.Source }
    $cands += (Join-Path $env:LOCALAPPDATA 'pnpm\bin\node.exe')
    $cands += 'E:\dsh\deepseekHARNESS\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
    $cands += (Join-Path $script:DshHome 'dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe')
    foreach ($c in $cands) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }
    return $null
}

function Get-FriendlyWorkspace([string]$dirName) {
    $s = $dirName
    if ($s.StartsWith('--')) { $s = $s.Substring(2) }
    if ($s.EndsWith('--'))   { $s = $s.Substring(0, $s.Length - 2) }
    # 还原 ~XXXX 形式的转义字符（如 ~4F1A -> 会）；用 MatchEvaluator 写法，兼容 PowerShell 5.1
    $evaluator = [System.Text.RegularExpressions.MatchEvaluator] {
        param($m)
        return [string][char][Convert]::ToInt32($m.Groups[1].Value, 16)
    }
    $s = [regex]::Replace($s, '~([0-9A-Fa-f]{4})', $evaluator)
    # 盘符后的分隔：C-Users-x -> C:\Users\x
    $s = [regex]::Replace($s, '^([A-Za-z])-', '$1:\')
    return $s
}

function Get-SessionMeta {
    param([string[]]$Files)
    $result = @{}
    if (-not $Files -or $Files.Count -eq 0) { return $result }
    $node = Find-NodeExe
    if (-not $node) { return $result }

    $tmpJs  = Join-Path $env:TEMP 'dsh-session-meta.js'
    $tmpIn  = Join-Path $env:TEMP 'dsh-session-meta-in.txt'
    $tmpOut = Join-Path $env:TEMP 'dsh-session-meta-out.json'

    $js = @'
const fs = require('fs'), zlib = require('zlib');
const list = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean);
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const out = [];
function decompressAll(buf) {
  const starts = []; let i = 0;
  while (true) { const k = buf.indexOf(MAGIC, i); if (k < 0) break; starts.push(k); i = k + 4; }
  let text = '';
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k], e = k + 1 < starts.length ? starts[k + 1] : buf.length;
    try { text += zlib.zstdDecompressSync(buf.slice(s, e)).toString('utf8'); } catch (e) { }
  }
  return text;
}
for (const file of list) {
  const rec = { file, cwd: '', title: '', created: 0 };
  try {
    const st = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    const len = Math.min(st.size, 3 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    fs.closeSync(fd);
    const text = decompressAll(buf);
    let firstUser = '';
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let o; try { o = JSON.parse(line); } catch (e) { continue; }
      if (o.type === 'session') { rec.cwd = o.cwd || ''; rec.created = o.createdAt || 0; }
      if (o.type === 'session/title' && o.data && o.data.title) rec.title = String(o.data.title).trim();
      if (!firstUser && o.type === 'user/message' && o.data) {
        const c = Array.isArray(o.data.content) ? o.data.content : [];
        const t = c.filter(x => x && x.type === 'text').map(x => x.text).join(' ').replace(/\s+/g, ' ').trim();
        if (t) firstUser = t;
      }
    }
    if (!rec.title) rec.title = firstUser;
    rec.title = (rec.title || '').replace(/\s+/g, ' ').slice(0, 70);
  } catch (e) { rec.error = String(e.message || e); }
  out.push(rec);
}
fs.writeFileSync(process.argv[3], JSON.stringify(out), 'utf8');
'@
    Set-Content -LiteralPath $tmpJs -Value $js -Encoding UTF8
    Set-Content -LiteralPath $tmpIn -Value ($Files -join "`n") -Encoding UTF8

    & $node $tmpJs $tmpIn $tmpOut 2>$null | Out-Null
    if (Test-Path -LiteralPath $tmpOut) {
        $arr = Get-Content -LiteralPath $tmpOut -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($r in $arr) { $result[$r.file] = $r }
    }
    return $result
}

function Assert-SafeSessionDir {
    param([string]$Dir)
    $full = [System.IO.Path]::GetFullPath($Dir)
    $root = [System.IO.Path]::GetFullPath($script:SessionsRoot)
    if (-not $full.StartsWith($root + [System.IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "路径不在会话目录内：$full"
    }
    $leaf = Split-Path -Leaf $full
    # 目录名必须"以 uuid 结尾"，前缀允许 session-、mnemon-task-v1-、session-taskboard- 等任意形态
    $uuidTail = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    if ($leaf -notmatch "^[A-Za-z0-9._-]*$uuidTail" -or $leaf -match '\.\.') {
        throw "目录名不是合法的会话目录：$leaf"
    }
    if (-not (Test-Path -LiteralPath $full)) { throw "目录不存在：$full" }
    $item = Get-Item -LiteralPath $full -Force
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw "该目录是链接，已拒绝删除：$full" }
    foreach ($child in (Get-ChildItem -LiteralPath $full -Force -ErrorAction SilentlyContinue)) {
        if ($child.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw "会话目录内含链接，已拒绝：$($child.FullName)" }
    }
    return $full
}

function Get-ExistingSessionIdSet {
    $set = @{}
    if (-not (Test-Path -LiteralPath $script:SessionsRoot)) { return $set }
    foreach ($ws in (Get-ChildItem -LiteralPath $script:SessionsRoot -Directory -ErrorAction SilentlyContinue)) {
        foreach ($s in (Get-ChildItem -LiteralPath $ws.FullName -Directory -ErrorAction SilentlyContinue)) {
            $set[$s.Name] = $true
        }
    }
    return $set
}

function Test-DshClientRunning {
    $p = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
    return ($null -ne $p -and @($p).Count -gt 0)
}

# 修复 workspace.json：剔除已删除会话的所有引用（global 归档/置顶 + tables.workspaces.*.sessionIds）
# 返回值：被清理的条目数
function Update-WorkspaceJson {
    param(
        [string[]]$RemoveIds = @(),
        [switch]$HealDangling   # 额外清理所有"磁盘上已不存在"的引用（自愈历史遗留）
    )
    if (-not (Test-Path -LiteralPath $script:WorkspaceJson)) { return 0 }

    $raw = Get-Content -LiteralPath $script:WorkspaceJson -Raw -Encoding UTF8
    try { $obj = $raw | ConvertFrom-Json } catch { throw "workspace.json 解析失败，未做任何修改：$($_.Exception.Message)" }

    $existing = $null
    if ($HealDangling) { $existing = Get-ExistingSessionIdSet }

    $shouldRemove = {
        param($id)
        if ([string]::IsNullOrWhiteSpace($id)) { return $true }
        if ($RemoveIds -contains $id) { return $true }
        if ($HealDangling -and -not $existing.ContainsKey($id)) { return $true }
        return $false
    }

    $removed = 0
    $changed = $false

    # 1) 全局归档 / 置顶
    if ($obj.PSObject.Properties.Name -contains 'global' -and $obj.global) {
        foreach ($prop in @('archivedSessionIds', 'pinnedSessionIds')) {
            if ($obj.global.PSObject.Properties.Name -notcontains $prop) { continue }
            $before = @($obj.global.$prop)
            $kept = @($before | Where-Object { -not (& $shouldRemove $_) })
            if ($kept.Count -ne $before.Count) {
                $removed += ($before.Count - $kept.Count)
                $changed = $true
            }
            if ($kept.Count -eq 0) { $obj.global.$prop = @() }
            else { $obj.global.$prop = [string[]]$kept }
        }
    }

    # 2) 关键：各工作区的 sessionIds（缺此步会让客户端工作区列表加载失败，显示"暂无会话"）
    if ($obj.PSObject.Properties.Name -contains 'tables' -and $obj.tables -and $obj.tables.PSObject.Properties.Name -contains 'workspaces') {
        foreach ($wp in $obj.tables.workspaces.PSObject.Properties) {
            $w = $wp.Value
            if ($w.PSObject.Properties.Name -notcontains 'sessionIds') { continue }
            $before = @($w.sessionIds)
            $kept = @($before | Where-Object { -not (& $shouldRemove $_) })
            if ($kept.Count -ne $before.Count) {
                $removed += ($before.Count - $kept.Count)
                $changed = $true
                Write-Log ("修复工作区引用：{0} 清理 {1} 条" -f $w.title, ($before.Count - $kept.Count))
            }
            if ($kept.Count -eq 0) { $w.sessionIds = @() }
            else { $w.sessionIds = [string[]]$kept }
        }
    }

    if (-not $changed) { return 0 }

    # 备份（保留旧 .bak 文件名习惯 + 带时间戳的一份）
    Copy-Item -LiteralPath $script:WorkspaceJson -Destination "$script:WorkspaceJson.bak" -Force
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    Copy-Item -LiteralPath $script:WorkspaceJson -Destination "$script:WorkspaceJson.bak-$stamp" -Force

    $json = $obj | ConvertTo-Json -Depth 30
    # PowerShell 5.1 的 ConvertTo-Json 会把"只有一个元素"的数组塌陷成标量，这里做文本级修复
    $json = [regex]::Replace($json, '("(?:sessionIds|archivedSessionIds|pinnedSessionIds|workspaceIds)"\s*:\s*)"([^"]*)"', '$1["$2"]')
    Set-Content -LiteralPath $script:WorkspaceJson -Value $json -Encoding UTF8

    # 写回后自校验：必须能解析，且这些字段仍是数组
    try {
        $check = (Get-Content -LiteralPath $script:WorkspaceJson -Raw -Encoding UTF8) | ConvertFrom-Json
        foreach ($prop in @('archivedSessionIds', 'pinnedSessionIds')) {
            if ($check.global -and $check.global.PSObject.Properties.Name -contains $prop -and $null -ne $check.global.$prop) {
                if ($check.global.$prop -isnot [array]) { throw "global.$prop 写回后不是数组" }
            }
        }
        foreach ($wp in $check.tables.workspaces.PSObject.Properties) {
            if ($wp.Value.PSObject.Properties.Name -contains 'sessionIds' -and $null -ne $wp.Value.sessionIds) {
                if ($wp.Value.sessionIds -isnot [array]) { throw "工作区 $($wp.Value.title) 的 sessionIds 写回后不是数组" }
            }
        }
    } catch {
        Copy-Item -LiteralPath "$script:WorkspaceJson.bak-$stamp" -Destination $script:WorkspaceJson -Force
        throw "写回校验失败，已还原备份：$($_.Exception.Message)"
    }

    Write-Log ("workspace.json 已修复，清理引用 {0} 条" -f $removed)
    return $removed
}

function Invoke-DeleteSessions {
    param(
        [object[]]$Items,
        [bool]$Permanent,
        [string]$Stamp = (Get-Date -Format 'yyyyMMdd-HHmmss')
    )
    $okIds  = New-Object System.Collections.Generic.List[string]
    $errors = New-Object System.Collections.Generic.List[string]
    $trashPath = Join-Path $script:TrashRoot $Stamp
    $clientRunning = Test-DshClientRunning
    if ($clientRunning) { Write-Log '提示：删除时 DSH 客户端正在运行，删完需重启客户端' }

    foreach ($it in $Items) {
        try {
            $safe = Assert-SafeSessionDir -Dir $it.Dir
            if ($Permanent) {
                Remove-Item -LiteralPath $safe -Recurse -Force -Confirm:$false
            } else {
                $wsName  = Split-Path -Leaf (Split-Path -Parent $safe)
                $destDir = Join-Path $trashPath $wsName
                if (-not (Test-Path -LiteralPath $destDir)) { [void][System.IO.Directory]::CreateDirectory($destDir) }
                Move-Item -LiteralPath $safe -Destination (Join-Path $destDir $it.Id) -Force
            }
            # 归档索引缓存（命名可能是 session-<uuid>.json，也可能是裸 uuid.json）
            $cacheCands = @(
                (Join-Path $script:ProjCacheDir ($it.Id + '.json')),
                (Join-Path $script:ProjCacheDir (($it.Id -replace '^session-', '') + '.json'))
            ) | Select-Object -Unique
            foreach ($cacheFile in $cacheCands) {
                if (-not (Test-Path -LiteralPath $cacheFile)) { continue }
                if ($Permanent) { Remove-Item -LiteralPath $cacheFile -Force }
                else {
                    $destDir2 = Join-Path $trashPath '__projcache'
                    if (-not (Test-Path -LiteralPath $destDir2)) { [void][System.IO.Directory]::CreateDirectory($destDir2) }
                    Move-Item -LiteralPath $cacheFile -Destination (Join-Path $destDir2 (Split-Path -Leaf $cacheFile)) -Force
                }
            }
            $okIds.Add($it.Id)
            Write-Log ("已删除：{0}（{1}）" -f $it.Id, $(if ($Permanent) { '永久' } else { '移入备份' }))
        } catch {
            $errors.Add("$($it.ShortId)：$($_.Exception.Message)")
            Write-Log "删除失败：$($it.Dir) :: $($_.Exception.Message)"
        }
    }

    if ($okIds.Count -gt 0) {
        try {
            $n = Update-WorkspaceJson -RemoveIds $okIds.ToArray() -HealDangling
            if ($n -gt 0) { Write-Log "已清理 workspace.json 中的失效引用 $n 条" }
        }
        catch { $errors.Add("更新 workspace.json 失败：$($_.Exception.Message)") }
    }

    return [pscustomobject]@{
        Ok    = $okIds.ToArray()
        Errors= $errors.ToArray()
        Trash = $trashPath
        ClientWasRunning = $clientRunning
    }
}

# ---------------- 读取全部会话 ----------------
function Get-AllSessions {
    if (-not (Test-Path -LiteralPath $script:WorkspaceJson)) { $arch = @(); $pin = @() }
    else {
        $wj = Get-Content -LiteralPath $script:WorkspaceJson -Raw -Encoding UTF8 | ConvertFrom-Json
        $arch = @($wj.global.archivedSessionIds)
        $pin  = @($wj.global.pinnedSessionIds)
    }

    $files = New-Object System.Collections.Generic.List[string]
    $items = New-Object System.Collections.Generic.List[object]
    foreach ($wsDir in (Get-ChildItem -LiteralPath $script:SessionsRoot -Directory -Force -ErrorAction SilentlyContinue)) {
        foreach ($sDir in @(Get-ChildItem -LiteralPath $wsDir.FullName -Directory -Force -ErrorAction SilentlyContinue)) {
            $file = Join-Path $sDir.FullName 'session.v4.jsonl.zstd'
            if (-not (Test-Path -LiteralPath $file)) { continue }
            $kind = if ($sDir.Name -like 'session-*') { '对话会话' }
                    elseif ($sDir.Name -like 'mnemon-*') { '后台任务' }
                    else { '旧格式' }
            $fi = Get-Item -LiteralPath $file -Force
            $files.Add($file)
            $items.Add([pscustomobject]@{
                Id        = $sDir.Name
                ShortId   = ($sDir.Name -replace '^session-', '')
                Dir       = $sDir.FullName
                File      = $file
                Kind      = $kind
                Workspace = (Get-FriendlyWorkspace $wsDir.Name)
                LastWrite = $fi.LastWriteTime
                SizeBytes = $fi.Length
                Title     = ''
                Archived  = ($arch -contains $sDir.Name)
                Pinned    = ($pin  -contains $sDir.Name)
            })
        }
    }

    $meta = Get-SessionMeta -Files $files.ToArray()
    foreach ($it in $items) {
        $m = $meta[$it.File]
        if ($m) {
            if ($m.cwd)   { $it.Workspace = $m.cwd }
            if ($m.created -gt 0) { $it | Add-Member -NotePropertyName Created -NotePropertyValue ([datetimeoffset]::FromUnixTimeMilliseconds([int64]$m.created).LocalDateTime) -Force }
            $it.Title = if ($m.title) { $m.title } else { '(无文本记录)' }
        }
        if (-not $it.Title) { $it.Title = '(标题不可读)' }
    }
    return ,$items.ToArray()
}

if ($SelfTest) {
    $s = Get-AllSessions
    "会话总数: $($s.Count)"
    $s | Group-Object Kind | ForEach-Object { "  {0}: {1}" -f $_.Name, $_.Count }
    "有标题的: $(($s | Where-Object { $_.Title -and $_.Title -notlike '*不可读*' -and $_.Title -notlike '*无文本*' }).Count)"
    $s | Sort-Object SizeBytes -Descending | Select-Object -First 8 @{n='标题';e={ if($_.Title.Length -gt 28){$_.Title.Substring(0,28)+'…'}else{$_.Title} }}, Kind, Workspace, LastWrite, @{n='MB';e={[math]::Round($_.SizeBytes/1MB,2)}} | Format-Table -AutoSize
    return
}

if ($TestDelete) {
    # 沙盒式自测：在临时工作区建假会话，验证"备份删除"与"越界拦截"两条路径，不触碰真实数据
    $fakeWs  = Join-Path $script:SessionsRoot '--C-Temp-dsh-selftest--'
    $fakeId  = 'session-00000000-0000-4000-8000-000000000001'
    $fakeDir = Join-Path $fakeWs $fakeId
    $script:TrashRoot    = Join-Path $env:TEMP 'dsh-trash-selftest'
    $script:WorkspaceJson= Join-Path $env:TEMP 'dsh-ws-selftest.json'
    Set-Content -LiteralPath $script:WorkspaceJson -Value ('{"global":{"archivedSessionIds":["' + $fakeId + '"],"pinnedSessionIds":[]},"tables":{"workspaces":{"ws-selftest":{"path":"x","title":"自测工作区","sessionIds":["' + $fakeId + '"]}}}}') -Encoding UTF8
    if (Test-Path -LiteralPath $fakeDir) { Remove-Item -LiteralPath $fakeDir -Recurse -Force }
    [void][System.IO.Directory]::CreateDirectory($fakeDir)
    Set-Content -LiteralPath (Join-Path $fakeDir 'session.v4.jsonl.zstd') -Value 'dummy' -Encoding ascii

    $item = [pscustomobject]@{ Id=$fakeId; ShortId='00000000'; Dir=$fakeDir; SizeBytes=5 }
    $r1 = Invoke-DeleteSessions -Items @($item) -Permanent $false -Stamp 'selftest'
    "备份删除成功: $($r1.Ok.Count) 个；残留: $(-not (Test-Path -LiteralPath $fakeDir))"
    "备份落点存在: $(Test-Path -LiteralPath (Join-Path $r1.Trash ('--C-Temp-dsh-selftest--\' + $fakeId)))"
    "workspace.json 已剔除该 id: $(-not ((Get-Content -Raw $script:WorkspaceJson) -like "*$fakeId*"))"
    $chk = (Get-Content -LiteralPath $script:WorkspaceJson -Raw) | ConvertFrom-Json
    "  归档数组仍为数组: $($chk.global.archivedSessionIds -is [array])"
    "  工作区 sessionIds 仍为数组: $($chk.tables.workspaces.'ws-selftest'.sessionIds -is [array])"

    # 越界与链接拦截
    $outside = Join-Path $env:TEMP ('outside-' + [guid]::NewGuid())
    [void][System.IO.Directory]::CreateDirectory($outside)
    try { $null = Assert-SafeSessionDir -Dir $outside; "越界拦截: 失败（未拦截）" } catch { "越界拦截: OK -> $($_.Exception.Message)" }
    $lnkId  = 'session-00000000-0000-4000-8000-000000000002'
    $lnkDir = Join-Path $fakeWs $lnkId
    [void][System.IO.Directory]::CreateDirectory($fakeWs)
    New-Item -ItemType Junction -Path $lnkDir -Target $outside | Out-Null
    try { $null = Assert-SafeSessionDir -Dir $lnkDir; "链接拦截: 失败（未拦截）" } catch { "链接拦截: OK -> $($_.Exception.Message)" }
    Remove-Item -LiteralPath $lnkDir -Force
    Remove-Item -LiteralPath $outside -Recurse -Force
    Remove-Item -LiteralPath $fakeWs -Recurse -Force
    Remove-Item -LiteralPath $script:TrashRoot -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $script:WorkspaceJson -Force -ErrorAction SilentlyContinue
    "自测清理完成"
    return
}

# ---------------- 启动自愈 ----------------
# 客户端被强杀、或旧版工具删除会话后，workspace.json 里可能残留指向"已不存在会话"的引用，
# 客户端读到就会让整个工作区列表加载失败（表现为"暂无会话"）。这里每次启动静默修一遍。
try {
    if (Test-DshClientRunning) {
        Write-Log '启动自愈跳过：客户端正在运行（此时写入可能被客户端覆盖）'
    } else {
        $healed = Update-WorkspaceJson -HealDangling
        if ($healed -gt 0) { Write-Log "启动自愈完成：清理失效引用 $healed 条" }
    }
} catch {
    Write-Log "启动自愈失败：$($_.Exception.Message)"
}

# ---------------- 界面 ----------------
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$fontUI   = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$fontBold = New-Object System.Drawing.Font('Microsoft YaHei UI', 9, [System.Drawing.FontStyle]::Bold)
$clrAccent = [System.Drawing.Color]::FromArgb(56, 96, 178)
$clrDanger = [System.Drawing.Color]::FromArgb(196, 62, 62)

$form = New-Object System.Windows.Forms.Form
$form.Text = 'DSH 会话管理器'
$form.Size = New-Object System.Drawing.Size(1240, 720)
$form.MinimumSize = New-Object System.Drawing.Size(900, 520)
$form.StartPosition = 'CenterScreen'
$form.Font = $fontUI
$form.BackColor = [System.Drawing.Color]::FromArgb(248, 249, 251)

# 顶部工具条
$top = New-Object System.Windows.Forms.Panel
$top.Dock = 'Top'; $top.Height = 52; $top.BackColor = [System.Drawing.Color]::White; $top.Padding = New-Object System.Windows.Forms.Padding(12, 10, 12, 8)
$form.Controls.Add($top)

$lblSearch = New-Object System.Windows.Forms.Label
$lblSearch.Text = '搜索'; $lblSearch.AutoSize = $true; $lblSearch.Location = New-Object System.Drawing.Point(14, 17)
$top.Controls.Add($lblSearch)

$txtSearch = New-Object System.Windows.Forms.TextBox
$txtSearch.Location = New-Object System.Drawing.Point(56, 13); $txtSearch.Width = 250
$top.Controls.Add($txtSearch)

$lblWs = New-Object System.Windows.Forms.Label
$lblWs.Text = '工作区'; $lblWs.AutoSize = $true; $lblWs.Location = New-Object System.Drawing.Point(322, 17)
$top.Controls.Add($lblWs)

$cboWs = New-Object System.Windows.Forms.ComboBox
$cboWs.DropDownStyle = 'DropDownList'; $cboWs.Location = New-Object System.Drawing.Point(370, 13); $cboWs.Width = 260
$top.Controls.Add($cboWs)

$lblArc = New-Object System.Windows.Forms.Label
$lblArc.Text = '状态'; $lblArc.AutoSize = $true; $lblArc.Location = New-Object System.Drawing.Point(646, 17)
$top.Controls.Add($lblArc)

$cboArc = New-Object System.Windows.Forms.ComboBox
$cboArc.DropDownStyle = 'DropDownList'; $cboArc.Location = New-Object System.Drawing.Point(686, 13); $cboArc.Width = 96
[void]$cboArc.Items.AddRange(@('全部', '已归档', '未归档'))
$cboArc.SelectedIndex = 0
$top.Controls.Add($cboArc)

$lblKind = New-Object System.Windows.Forms.Label
$lblKind.Text = '类型'; $lblKind.AutoSize = $true; $lblKind.Location = New-Object System.Drawing.Point(796, 17)
$top.Controls.Add($lblKind)

$cboKind = New-Object System.Windows.Forms.ComboBox
$cboKind.DropDownStyle = 'DropDownList'; $cboKind.Location = New-Object System.Drawing.Point(836, 13); $cboKind.Width = 116
[void]$cboKind.Items.AddRange(@('全部类型', '对话会话', '后台任务', '旧格式'))
$cboKind.SelectedIndex = 0
$top.Controls.Add($cboKind)

$btnRefresh = New-Object System.Windows.Forms.Button
$btnRefresh.Text = '刷新'; $btnRefresh.Location = New-Object System.Drawing.Point(968, 12); $btnRefresh.Width = 74; $btnRefresh.Height = 26
$btnRefresh.FlatStyle = 'System'
$top.Controls.Add($btnRefresh)

# 列表
$list = New-Object System.Windows.Forms.ListView
$list.Dock = 'Fill'
$list.View = 'Details'
$list.CheckBoxes = $true
$list.FullRowSelect = $true
$list.GridLines = $false
$list.HideSelection = $false
$list.MultiSelect = $true
$list.BorderStyle = 'FixedSingle'
$list.Font = $fontUI
$list.BackColor = [System.Drawing.Color]::White
$form.Controls.Add($list)
$list.BringToFront()

$null = $list.Columns.Add('标题', 420)
$null = $list.Columns.Add('类型', 78)
$null = $list.Columns.Add('工作区', 250)
$null = $list.Columns.Add('最后活动', 130)
$null = $list.Columns.Add('大小', 78, [System.Windows.Forms.HorizontalAlignment]::Right)
$null = $list.Columns.Add('标签', 76)
$null = $list.Columns.Add('ID', 90)

# 底部操作区
$bottom = New-Object System.Windows.Forms.Panel
$bottom.Dock = 'Bottom'; $bottom.Height = 62; $bottom.BackColor = [System.Drawing.Color]::White; $bottom.Padding = New-Object System.Windows.Forms.Padding(12, 8, 12, 8)
$form.Controls.Add($bottom)

$lblStat = New-Object System.Windows.Forms.Label
$lblStat.Text = '正在读取…'; $lblStat.AutoSize = $true; $lblStat.Location = New-Object System.Drawing.Point(16, 22); $lblStat.ForeColor = [System.Drawing.Color]::FromArgb(90, 96, 106)
$bottom.Controls.Add($lblStat)

$btnAll = New-Object System.Windows.Forms.Button
$btnAll.Text = '全选'; $btnAll.Location = New-Object System.Drawing.Point(362, 16); $btnAll.Width = 64; $btnAll.Height = 30
$bottom.Controls.Add($btnAll)

$btnInvert = New-Object System.Windows.Forms.Button
$btnInvert.Text = '反选'; $btnInvert.Location = New-Object System.Drawing.Point(430, 16); $btnInvert.Width = 64; $btnInvert.Height = 30
$bottom.Controls.Add($btnInvert)

$btnClear = New-Object System.Windows.Forms.Button
$btnClear.Text = '清除选择'; $btnClear.Location = New-Object System.Drawing.Point(498, 16); $btnClear.Width = 82; $btnClear.Height = 30
$bottom.Controls.Add($btnClear)

$chkPerm = New-Object System.Windows.Forms.CheckBox
$chkPerm.Text = '永久删除（不备份）'; $chkPerm.AutoSize = $true; $chkPerm.Location = New-Object System.Drawing.Point(596, 22)
$chkPerm.ForeColor = $clrDanger
$bottom.Controls.Add($chkPerm)

$btnTrash = New-Object System.Windows.Forms.Button
$btnTrash.Text = '打开备份目录'; $btnTrash.Location = New-Object System.Drawing.Point(790, 16); $btnTrash.Width = 112; $btnTrash.Height = 30
$btnTrash.Anchor = 'Top,Right'
$bottom.Controls.Add($btnTrash)

$btnDel = New-Object System.Windows.Forms.Button
$btnDel.Text = '删除选中'; $btnDel.Location = New-Object System.Drawing.Point(914, 14); $btnDel.Width = 128; $btnDel.Height = 34
$btnDel.BackColor = $clrDanger; $btnDel.ForeColor = [System.Drawing.Color]::White; $btnDel.FlatStyle = 'Flat'
$btnDel.Font = $fontBold
$btnDel.Anchor = 'Top,Right'
$bottom.Controls.Add($btnDel)

$tip = New-Object System.Windows.Forms.ToolTip
$tip.SetToolTip($btnTrash, $script:TrashRoot)
$tip.SetToolTip($chkPerm, '不勾选时，会话目录会被移动到备份目录，之后可以手工恢复')

# 顶部提示条（客户端运行时显示）
$warn = New-Object System.Windows.Forms.Label
$warn.Dock = 'Top'; $warn.Height = 0; $warn.TextAlign = 'MiddleLeft'; $warn.Padding = New-Object System.Windows.Forms.Padding(14, 0, 0, 0)
$warn.BackColor = [System.Drawing.Color]::FromArgb(255, 244, 222); $warn.ForeColor = [System.Drawing.Color]::FromArgb(150, 100, 0)
$form.Controls.Add($warn)

# ---------------- 数据与筛选 ----------------
$script:All     = @()
$script:Visible = @()
$sortCol = -1; $sortAsc = $true
$script:Loading = $false

function Format-Size([long]$b) {
    if ($b -ge 1MB) { return ('{0:N2} MB' -f ($b / 1MB)) }
    if ($b -ge 1KB) { return ('{0:N0} KB' -f ($b / 1KB)) }
    return "$b B"
}

function Get-Checked {
    $sel = New-Object System.Collections.Generic.List[object]
    foreach ($li in $list.CheckedItems) { $sel.Add($li.Tag) }
    return ,$sel.ToArray()
}

function Update-Stat {
    $checked = Get-Checked
    $mb = 0; foreach ($x in $checked) { $mb += $x.SizeBytes }
    $lblStat.Text = ("共 {0} 个会话（显示 {1} 个） · 已选 {2} 个 · 合计 {3:N2} MB" -f $script:All.Count, $script:Visible.Count, $checked.Count, ($mb / 1MB))
}

function Render-List {
    $kw  = $txtSearch.Text.Trim()
    $wsSel = if ($cboWs.SelectedIndex -gt 0) { [string]$cboWs.SelectedItem } else { $null }
    $arcMode = $cboArc.SelectedIndex
    $kindSel = [string]$cboKind.SelectedItem

    $rows = $script:All | Where-Object {
        ($arcMode -eq 0) -or ($arcMode -eq 1 -and $_.Archived) -or ($arcMode -eq 2 -and -not $_.Archived)
    } | Where-Object {
        (-not $wsSel) -or ($_.Workspace -eq $wsSel)
    } | Where-Object {
        ($kindSel -eq '全部类型') -or ($_.Kind -eq $kindSel)
    } | Where-Object {
        if (-not $kw) { $true }
        else { ($_.Title -like "*$kw*") -or ($_.Workspace -like "*$kw*") -or ($_.ShortId -like "*$kw*") }
    }

    if ($sortCol -ge 0) {
        $key = switch ($sortCol) {
            0 { 'Title' } 1 { 'Kind' } 2 { 'Workspace' } 3 { 'LastWrite' } 4 { 'SizeBytes' } 5 { 'Tags' } 6 { 'ShortId' }
        }
        $rows = if ($sortAsc) { $rows | Sort-Object -Property $key } else { $rows | Sort-Object -Property $key -Descending }
    } else {
        $rows = $rows | Sort-Object -Property LastWrite -Descending
    }
    $script:Visible = @($rows)

    $list.BeginUpdate()
    $list.Items.Clear()
    foreach ($r in $script:Visible) {
        $tag = if ($r.Pinned -and $r.Archived) { '置顶·归档' } elseif ($r.Pinned) { '置顶' } elseif ($r.Archived) { '归档' } else { '' }
        $li = New-Object System.Windows.Forms.ListViewItem($r.Title)
        [void]$li.SubItems.Add($r.Kind)
        [void]$li.SubItems.Add($r.Workspace)
        [void]$li.SubItems.Add($r.LastWrite.ToString('yyyy-MM-dd HH:mm'))
        [void]$li.SubItems.Add((Format-Size $r.SizeBytes))
        [void]$li.SubItems.Add($tag)
        [void]$li.SubItems.Add($r.ShortId)
        $li.Tag = $r
        if ($r.Kind -eq '后台任务') { $li.ForeColor = [System.Drawing.Color]::FromArgb(120, 120, 128) }
        elseif ($r.Pinned) { $li.ForeColor = $clrAccent }
        [void]$list.Items.Add($li)
    }
    $list.EndUpdate()
    Update-Stat
}

function Load-Data {
    $script:Loading = $true
    $lblStat.Text = '正在读取会话标题…'
    $form.Cursor = [System.Windows.Forms.Cursors]::WaitCursor
    [System.Windows.Forms.Application]::DoEvents()
    try {
        $script:All = Get-AllSessions
        $prev = $cboWs.SelectedItem
        $cboWs.Items.Clear()
        [void]$cboWs.Items.Add('（全部工作区）')
        foreach ($w in ($script:All | Select-Object -ExpandProperty Workspace -Unique | Sort-Object)) { [void]$cboWs.Items.Add($w) }
        if ($prev -and $cboWs.Items -contains $prev) { $cboWs.SelectedItem = $prev } else { $cboWs.SelectedIndex = 0 }
        Render-List
    } catch {
        Write-Log "读取会话失败：$($_.Exception.Message)"
        [void][System.Windows.Forms.MessageBox]::Show("读取会话失败：`n$($_.Exception.Message)", '错误')
    } finally {
        $form.Cursor = [System.Windows.Forms.Cursors]::Default
        $script:Loading = $false
    }
}

function Test-ClientRunning {
    $p = Get-Process -Name 'DeepSeek Harness', 'DeepSeek Harness.exe' -ErrorAction SilentlyContinue
    return ($null -ne $p)
}

function Update-ClientWarn {
    if (Test-ClientRunning) {
        $warn.Height = 30
        $warn.Text = '⚠ 客户端正在运行，删除可能失败（文件被占用）。建议先完全退出 DSH 客户端再操作。'
    } else {
        $warn.Height = 0
    }
}

# ---------------- 事件 ----------------
$txtSearch.Add_TextChanged({ if (-not $script:Loading) { Render-List } })
$cboWs.Add_SelectedIndexChanged({ if (-not $script:Loading) { Render-List } })
$cboArc.Add_SelectedIndexChanged({ if (-not $script:Loading) { Render-List } })
$cboKind.Add_SelectedIndexChanged({ if (-not $script:Loading) { Render-List } })
$btnRefresh.Add_Click({ Load-Data; Update-ClientWarn })

$list.Add_ColumnClick({
    param($s, $e)
    if ($sortCol -eq $e.Column) { $script:sortAsc = -not $sortAsc } else { $script:sortCol = $e.Column; $script:sortAsc = $true }
    $sortCol = $script:sortCol; $sortAsc = $script:sortAsc
    Render-List
})
$list.Add_ItemChecked({ if (-not $script:Loading) { Update-Stat } })
$list.Add_DoubleClick({
    if ($list.SelectedItems.Count -gt 0) {
        $it = $list.SelectedItems[0]
        $it.Checked = -not $it.Checked
    }
})

$btnAll.Add_Click({
    $script:Loading = $true
    foreach ($li in $list.Items) { $li.Checked = $true }
    $script:Loading = $false
    Update-Stat
})
$btnInvert.Add_Click({
    $script:Loading = $true
    foreach ($li in $list.Items) { $li.Checked = -not $li.Checked }
    $script:Loading = $false
    Update-Stat
})
$btnClear.Add_Click({
    $script:Loading = $true
    foreach ($li in $list.Items) { $li.Checked = $false }
    $script:Loading = $false
    Update-Stat
})

$btnTrash.Add_Click({
    if (-not (Test-Path -LiteralPath $script:TrashRoot)) { [void][System.IO.Directory]::CreateDirectory($script:TrashRoot) }
    Start-Process explorer.exe $script:TrashRoot
})

$ctx = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $ctx.Items.Add('打开会话所在目录')
$miCopy = $ctx.Items.Add('复制完整会话 ID')
$miLog  = $ctx.Items.Add('查看诊断日志')
$list.ContextMenuStrip = $ctx
$miLog.Add_Click({
    if (-not (Test-Path -LiteralPath $script:LogFile)) { Set-Content -LiteralPath $script:LogFile -Value '(暂无日志)' -Encoding UTF8 }
    Start-Process notepad.exe $script:LogFile
})
$miOpen.Add_Click({
    $sel = $list.SelectedItems
    if ($sel.Count -gt 0) { Start-Process explorer.exe $sel[0].Tag.Dir }
})
$miCopy.Add_Click({
    $sel = $list.SelectedItems
    if ($sel.Count -gt 0) { [System.Windows.Forms.Clipboard]::SetText($sel[0].Tag.Id) }
})

$btnDel.Add_Click({
    $checked = Get-Checked
    if ($checked.Count -eq 0) {
        [void][System.Windows.Forms.MessageBox]::Show('请先勾选要删除的会话。', '提示')
        return
    }
    $perm = $chkPerm.Checked
    $mb = 0; foreach ($x in $checked) { $mb += $x.SizeBytes }
    $modeText = if ($perm) { '永久删除（不可恢复）' } else { "移动到备份目录：`n$script:TrashRoot" }
    $msg = "即将删除 $($checked.Count) 个会话，合计 $('{0:N2}' -f ($mb/1MB)) MB。`n`n方式：$modeText`n`n确认继续？"
    if ([System.Windows.Forms.MessageBox]::Show($msg, '确认删除', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning) -ne 'Yes') { return }

    if (Test-ClientRunning) {
        $r = [System.Windows.Forms.MessageBox]::Show('检测到 DSH 客户端仍在运行，可能有个别文件被占用导致删除失败。仍要继续吗？', '客户端运行中', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
        if ($r -ne 'Yes') { return }
    }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $res = Invoke-DeleteSessions -Items $checked -Permanent $perm -Stamp $stamp
    $okIds = @($res.Ok)
    $errors = @($res.Errors)

    $text = "已删除 $($okIds.Count) 个会话。"
    if (-not $perm -and $okIds.Count -gt 0) { $text += "`n备份位置：$($res.Trash)" }
    if ($errors.Count -gt 0) { $text += "`n`n以下 $($errors.Count) 项未能删除：`n" + (($errors | Select-Object -First 15) -join "`n") }
    [void][System.Windows.Forms.MessageBox]::Show($text, '完成')

    Load-Data
})

$form.Add_Shown({
    Load-Data
    Update-ClientWarn
})
$form.Add_FormClosing({
    # 关闭窗口时不做任何破坏性动作
})

[void]$form.ShowDialog()