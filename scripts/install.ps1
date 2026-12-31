<#
.SYNOPSIS
  AirPilot Windows one-line installer.
.DESCRIPTION
  Downloads the latest AirPilot Windows portable zip from GitHub Releases,
  verifies SHA-256 against SHA256SUMS, extracts to %LOCALAPPDATA%\AirPilot\app,
  and creates a Start Menu + Desktop shortcut.
  Supports -DryRun preview, -Mirror (China mainland GitHub mirror), and -InstallLlamaCpp.
#>
[CmdletBinding()]
param(
  [string]$Repo = "li-xiu-qi/AirPilot",
  [string]$Version = "latest",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "AirPilot\app"),
  [string]$Mirror = $env:AIRPILOT_GH_MIRROR,
  [switch]$ChinaMirror,
  [switch]$InstallLlamaCpp,
  [switch]$DryRun,
  [switch]$NoShortcut,
  [switch]$SkipSetup
)

$ErrorActionPreference = "Stop"
# Disable PowerShell 5.1 per-chunk progress bar redraw, which slows Invoke-WebRequest by 10x-100x
$ProgressPreference = "SilentlyContinue"

function Resolve-Url([string]$Url, [string]$MirrorPrefix) {
  if ([string]::IsNullOrWhiteSpace($MirrorPrefix)) { return $Url }
  $prefix = $MirrorPrefix.TrimEnd("/")
  return "$prefix/$Url"
}

function Get-Sha256Hex([string]$FilePath) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $fs = [System.IO.File]::OpenRead($FilePath)
    try {
      return ([System.BitConverter]::ToString($sha.ComputeHash($fs)) -replace "-", "").ToLowerInvariant()
    } finally {
      $fs.Dispose()
    }
  } finally {
    $sha.Dispose()
  }
}

if ($ChinaMirror -and [string]::IsNullOrWhiteSpace($Mirror)) {
  $Mirror = "https://gh-proxy.com"
}

Write-Host "[AirPilot] Target repository : $Repo ($Version)" -ForegroundColor Cyan
Write-Host "[AirPilot] Install directory : $InstallDir" -ForegroundColor Cyan
if ($Mirror) {
  Write-Host "[AirPilot] Download mirror   : $Mirror" -ForegroundColor Yellow
}

# 1. Resolve latest release tag & asset URLs
$apiUrl = if ($Version -eq "latest") {
  "https://api.github.com/repos/$Repo/releases/latest"
} else {
  "https://api.github.com/repos/$Repo/releases/tags/$Version"
}

$headers = @{ "User-Agent" = "AirPilot-Installer" }
if ($env:GITHUB_TOKEN) { $headers["Authorization"] = "Bearer $($env:GITHUB_TOKEN)" }

$tag = $Version
$zipUrl = $null
$sumUrl = $null

if ($DryRun) {
  Write-Host "[DryRun] Would query GitHub Releases API: $apiUrl"
  $sampleTag = if ($Version -eq "latest") { "v0.1.0" } else { $Version }
  $verNum = $sampleTag.TrimStart("v")
  $rawZip = "https://github.com/$Repo/releases/download/$sampleTag/AirPilot-$verNum-win-x64.zip"
  $rawSum = "https://github.com/$Repo/releases/download/$sampleTag/SHA256SUMS"
  Write-Host "[DryRun] Would download package : $(Resolve-Url $rawZip $Mirror)"
  Write-Host "[DryRun] Would verify checksum  : $(Resolve-Url $rawSum $Mirror)"
  Write-Host "[DryRun] Would extract to       : $InstallDir"
  if (-not $NoShortcut) {
    Write-Host "[DryRun] Would create Desktop & Start Menu shortcuts -> $InstallDir\AirPilot.exe"
  }
  if ($InstallLlamaCpp) {
    Write-Host "[DryRun] Would run: winget install ggml.llamacpp"
    Write-Host "[DryRun] Recommended HF mirror for China mainland: `$env:HF_ENDPOINT='https://hf-mirror.com'"
  }
  Write-Host "[DryRun] Done (no changes made)." -ForegroundColor Green
  return
}

try {
  $rel = Invoke-RestMethod -Uri $apiUrl -Headers $headers -TimeoutSec 20
  $tag = $rel.tag_name
  $zipAsset = $rel.assets | Where-Object { $_.name -like "AirPilot-*-win-x64.zip" } | Select-Object -First 1
  $sumAsset = $rel.assets | Where-Object { $_.name -eq "SHA256SUMS" } | Select-Object -First 1
  if (-not $zipAsset) { throw "No win-x64.zip asset found in release $tag." }
  $zipUrl = $zipAsset.browser_download_url
  $zipName = $zipAsset.name
  if ($sumAsset) { $sumUrl = $sumAsset.browser_download_url }
} catch {
  if ($Version -eq "latest") {
    throw "Failed to query GitHub Releases API ($apiUrl). If the repo is private or rate-limited, pass -Version v0.1.0 or set `$env:GITHUB_TOKEN. Error: $($_.Exception.Message)"
  }
  $verNum = $Version.TrimStart("v")
  $zipName = "AirPilot-$verNum-win-x64.zip"
  $zipUrl = "https://github.com/$Repo/releases/download/$Version/$zipName"
  $sumUrl = "https://github.com/$Repo/releases/download/$Version/SHA256SUMS"
}

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("airpilot-install-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null

try {
  $zipPath = Join-Path $tmpDir $zipName
  $dlZipUrl = Resolve-Url $zipUrl $Mirror
  Write-Host "[AirPilot] Downloading $zipName ..." -ForegroundColor Cyan
  Invoke-WebRequest -Uri $dlZipUrl -OutFile $zipPath -Headers $headers -UseBasicParsing

  if ($sumUrl) {
    $sumPath = Join-Path $tmpDir "SHA256SUMS"
    $sumDownloaded = $false
    try {
      Invoke-WebRequest -Uri (Resolve-Url $sumUrl $Mirror) -OutFile $sumPath -Headers $headers -UseBasicParsing
      $sumDownloaded = $true
    } catch {
      Write-Warning "[AirPilot] SHA256SUMS download skipped: $($_.Exception.Message)"
    }
    if ($sumDownloaded) {
      $expectedLine = Get-Content $sumPath | Where-Object { $_ -match [regex]::Escape($zipName) } | Select-Object -First 1
      if ($expectedLine) {
        $expectedHash = ($expectedLine.Trim() -split "\s+")[0].ToLowerInvariant()
        $actualHash = Get-Sha256Hex $zipPath
        if ($actualHash -ne $expectedHash) {
          throw "SHA-256 mismatch! expected=$expectedHash actual=$actualHash"
        }
        Write-Host "[AirPilot] SHA-256 verified OK." -ForegroundColor Green
      }
    }
  }

  Write-Host "[AirPilot] Extracting to $InstallDir ..." -ForegroundColor Cyan
  if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $InstallDir)

  $exePath = Join-Path $InstallDir "AirPilot.exe"
  if (-not (Test-Path $exePath)) { throw "AirPilot.exe not found after extraction at $exePath" }

  if (-not $NoShortcut) {
    $ws = New-Object -ComObject WScript.Shell
    foreach ($lnkDir in @(
      [Environment]::GetFolderPath("Desktop"),
      (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs")
    )) {
      if ($lnkDir -and (Test-Path $lnkDir)) {
        $sc = $ws.CreateShortcut((Join-Path $lnkDir "AirPilot.lnk"))
        $sc.TargetPath = $exePath
        $sc.WorkingDirectory = $InstallDir
        $sc.Description = "AirPilot Desktop Agent"
        $sc.Save()
      }
    }
    Write-Host "[AirPilot] Desktop & Start Menu shortcuts created." -ForegroundColor Green
  }

  if ($InstallLlamaCpp) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      Write-Host "[AirPilot] Installing llama.cpp via winget ..." -ForegroundColor Cyan
      winget install --id ggml.llamacpp --accept-package-agreements --accept-source-agreements
    } else {
      Write-Warning "winget not found. Install llama.cpp manually from https://github.com/ggml-org/llama.cpp/releases"
    }
  }

  Write-Host ""
  Write-Host "[AirPilot] Installed $tag successfully!" -ForegroundColor Green
  Write-Host "  Launch : $exePath"

  # Optional 2-step interactive model & API key setup (keys saved to User env vars only, never plaintext in settings.json)
  if (-not $SkipSetup -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
    Write-Host ""
    Write-Host "  Tip    : AirPilot opens a built-in UI setup wizard on first launch." -ForegroundColor DarkGray
    $doCfg = Read-Host "[AirPilot] Configure models in terminal now? (y/N, default uses UI wizard)"
    if ($doCfg -match "^(?i)y(es)?$") {
      function Read-SecretLine([string]$PromptText) {
        $sec = Read-Host $PromptText -AsSecureString
        if (-not $sec -or $sec.Length -eq 0) { return "" }
        $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
        try { return [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() }
        finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
      }

      $cfgDir = Join-Path $env:APPDATA "AirPilot"
      $cfgPath = Join-Path $cfgDir "settings.json"
      $cfgObj = @{ roles = @{ asr = "local-asr"; policy = "deepseek" }; profiles = @{} }
      if (Test-Path $cfgPath) {
        try {
          $prev = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
          if ($prev) {
            foreach ($prop in $prev.PSObject.Properties) {
              if ($prop.Name -eq "roles" -and $prop.Value) {
                foreach ($rp in $prop.Value.PSObject.Properties) { $cfgObj.roles[$rp.Name] = $rp.Value }
              } elseif ($prop.Name -eq "profiles" -and $prop.Value) {
                foreach ($pp in $prop.Value.PSObject.Properties) { $cfgObj.profiles[$pp.Name] = $pp.Value }
              } else {
                $cfgObj[$prop.Name] = $prop.Value
              }
            }
          }
        } catch {}
      }

      Write-Host ""
      Write-Host "1) Vision Model (screen control):" -ForegroundColor Cyan
      Write-Host "   [1] DeepSeek Cloud (deepseek-flash)"
      Write-Host "   [2] Custom OpenAI-Compatible (OpenAI / Qwen DashScope / Kimi / etc.)"
      Write-Host "   [3] Local Qwen4 via llama.cpp (http://127.0.0.1:8080/v1)"
      Write-Host "   [4] Skip (configure later in GUI)"
      $vChoice = (Read-Host "   Select [1-4] (default 1)").Trim()
      if (-not $vChoice) { $vChoice = "1" }

      if ($vChoice -eq "1") {
        $cfgObj.roles.policy = "deepseek"
        $k = Read-SecretLine "   Enter DEEPSEEK_API_KEY (leave blank to skip)"
        if ($k) { [Environment]::SetEnvironmentVariable("DEEPSEEK_API_KEY", $k, "User"); $env:DEEPSEEK_API_KEY = $k; Write-Host "   Saved DEEPSEEK_API_KEY to User env." -ForegroundColor Green }
      } elseif ($vChoice -eq "2") {
        $cUrl = (Read-Host "   Base URL (e.g. https://dashscope.aliyuncs.com/compatible-mode/v1)").Trim()
        $cModel = (Read-Host "   Model ID (e.g. qwen-vl-max or gpt-4o)").Trim()
        $k = Read-SecretLine "   API Key (saved to User env AIRPILOT_VISION_API_KEY, blank to skip)"
        if ($cUrl -and $cModel) {
          $cfgObj.roles.policy = "custom-vision"
          $cfgObj.profiles["custom-vision"] = @{ label = "Custom Vision"; kind = "vision"; provider = "custom"; url = $cUrl; model = $cModel; apiKeyEnv = "AIRPILOT_VISION_API_KEY"; protocol = "assist"; coordinateSpace = "unit" }
          if ($k) { [Environment]::SetEnvironmentVariable("AIRPILOT_VISION_API_KEY", $k, "User"); $env:AIRPILOT_VISION_API_KEY = $k; Write-Host "   Saved AIRPILOT_VISION_API_KEY to User env." -ForegroundColor Green }
        }
      } elseif ($vChoice -eq "3") {
        $cfgObj.roles.policy = "qwen4-local"
        Write-Host "   Selected Local Qwen4 (llama.cpp). Start with: llama-server -hf unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL --port 8080" -ForegroundColor Green
      }

      Write-Host ""
      Write-Host "2) Voice Mode (optional):" -ForegroundColor Cyan
      Write-Host "   [1] Text only / Local ASR later"
      Write-Host "   [2] Realtime Voice — ModelBest MiniCPM-o 5.5"
      Write-Host "   [3] Realtime Voice — Alibaba Cloud Qwen-Omni Realtime"
      Write-Host "   [4] Realtime Voice — StepFun StepAudio 3 Realtime"
      Write-Host "   [5] Realtime Voice — Custom OpenAI Realtime (wss:// or local ws://127.0.0.1)"
      $rChoice = (Read-Host "   Select [1-5] (default 1)").Trim()
      if ($rChoice -in @("2","3","4","5")) {
        $cfgObj.voiceFront = "realtime"
        $cfgObj.rtVoiceOut = $true
        if ($rChoice -eq "2") {
          $cfgObj.profiles["realtime-o5"] = @{ kind = "realtime"; provider = "modelbest"; url = "wss://api.modelbest.cn/v1/realtime"; model = "minicpm-o5-realtime"; apiKeyEnv = "AIRPILOT_REALTIME_API_KEY" }
        } elseif ($rChoice -eq "3") {
          $qUrl = (Read-Host "   Realtime URL (Enter for wss://dashscope.aliyuncs.com/api-ws/v1/realtime)").Trim()
          if (-not $qUrl) { $qUrl = "wss://dashscope.aliyuncs.com/api-ws/v1/realtime" }
          $qModel = (Read-Host "   Model ID (Enter for qwen3.8-omni-flash-realtime)").Trim()
          if (-not $qModel) { $qModel = "qwen3.8-omni-flash-realtime" }
          $cfgObj.profiles["realtime-o5"] = @{ kind = "realtime"; provider = "qwen_realtime"; url = $qUrl; model = $qModel; apiKeyEnv = "AIRPILOT_REALTIME_API_KEY" }
        } elseif ($rChoice -eq "4") {
          $sUrl = (Read-Host "   Realtime URL (Enter for wss://api.stepfun.com/v1/realtime; Step Plan: wss://api.stepfun.com/step_plan/v1/realtime)").Trim()
          if (-not $sUrl) { $sUrl = "wss://api.stepfun.com/v1/realtime" }
          $sModel = (Read-Host "   Model ID (Enter for stepaudio-3-realtime)").Trim()
          if (-not $sModel) { $sModel = "stepaudio-3-realtime" }
          $cfgObj.profiles["realtime-o5"] = @{ kind = "realtime"; provider = "stepfun_realtime"; url = $sUrl; model = $sModel; apiKeyEnv = "AIRPILOT_REALTIME_API_KEY" }
        } else {
          $oUrl = (Read-Host "   Realtime URL (Enter for wss://api.openai.com/v1/realtime)").Trim()
          if (-not $oUrl) { $oUrl = "wss://api.openai.com/v1/realtime" }
          $oModel = (Read-Host "   Model ID (Enter for gpt-4o-realtime-preview)").Trim()
          if (-not $oModel) { $oModel = "gpt-4o-realtime-preview" }
          $cfgObj.profiles["realtime-o5"] = @{ kind = "realtime"; provider = "openai_realtime"; url = $oUrl; model = $oModel; apiKeyEnv = "AIRPILOT_REALTIME_API_KEY" }
        }
        $rk = Read-SecretLine "   Realtime API Key (saved to User env AIRPILOT_REALTIME_API_KEY, blank to skip)"
        if ($rk) { [Environment]::SetEnvironmentVariable("AIRPILOT_REALTIME_API_KEY", $rk, "User"); $env:AIRPILOT_REALTIME_API_KEY = $rk; Write-Host "   Saved AIRPILOT_REALTIME_API_KEY to User env." -ForegroundColor Green }
      }

      if ($vChoice -ne "4" -or $rChoice -in @("2","3","4","5")) {
        New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null
        [System.IO.File]::WriteAllText($cfgPath, ($cfgObj | ConvertTo-Json -Depth 6))
        Write-Host "[AirPilot] Saved config (no plaintext keys): $cfgPath" -ForegroundColor Green
      }
    }
  } else {
    Write-Host "  Next   : Open Settings -> Models to configure your Vision & Voice models, or run local llama.cpp (set HF_ENDPOINT=https://hf-mirror.com in China mainland)."
  }
} finally {
  Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
}
