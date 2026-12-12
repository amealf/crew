param(
  [switch]$NoLaunch,
  [switch]$AgentSetup,
  [switch]$NoShortcut
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$launcherDir = $PSScriptRoot
$crewDir = Split-Path -Parent $launcherDir
$rootDir = Split-Path -Parent $crewDir
$crewWebDir = Join-Path $rootDir 'crew-web'
$vbsPath = Join-Path $launcherDir 'launch-crew-ui.vbs'
$iconPath = Join-Path $launcherDir 'crew-icon.ico'

function Stop-CrewSetup([string]$Message) {
  Write-Host $Message -ForegroundColor Red
  if (-not $AgentSetup -and -not $NoLaunch) { Read-Host 'Press Enter to exit' | Out-Null }
  exit 1
}

function Install-CrewDependencies([string]$Folder) {
  Push-Location -LiteralPath $Folder
  try {
    # A failed npm ci can leave node_modules incomplete. Check the local tree before reusing it.
    if (Test-Path -LiteralPath 'node_modules\.package-lock.json' -PathType Leaf) {
      & npm.cmd ls --offline --all --include=dev --silent *> $null
      if ($LASTEXITCODE -eq 0) { return }
    }
    Write-Host "Installing dependencies in $Folder..." -ForegroundColor Yellow
    & npm.cmd ci --include=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed in $Folder. Check the npm error above and retry setup." }
  } finally {
    Pop-Location
  }
}

Write-Host '=== Crew desktop setup ===' -ForegroundColor Cyan

if (-not (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue)) {
  Stop-CrewSetup 'Install Node.js 24 LTS with npm from https://nodejs.org/ and reopen the terminal.'
}
$nodeVerRaw = (& node.exe -p "process.versions.node").Trim()
$nodeVersion = $nodeVerRaw -as [version]
$nodeSupported = ($nodeVersion.Major -eq 20 -and $nodeVersion.Minor -ge 19) -or
                 ($nodeVersion.Major -eq 22 -and $nodeVersion.Minor -ge 13) -or
                 ($nodeVersion -ge [version]'23.5.0')
if (-not $nodeSupported) {
  Stop-CrewSetup "Found Node.js $nodeVerRaw. Crew requires 20.19+ in 20.x, 22.13+ in 22.x, or 23.5.0 and later. Install Node.js 24 LTS from https://nodejs.org/ and reopen the terminal."
}
Write-Host "Node.js detected  v$nodeVerRaw" -ForegroundColor Green

if (-not (Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue)) {
  Stop-CrewSetup 'npm.cmd is missing. Install npm with Node.js from https://nodejs.org/ and reopen the terminal.'
}
if (-not (Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue)) {
  Stop-CrewSetup 'Install Git for Windows from https://git-scm.com/ and reopen the terminal.'
}
Write-Host ("Git detected  " + (& git.exe --version).Trim()) -ForegroundColor Green

foreach ($folder in @($crewDir, $crewWebDir)) {
  foreach ($file in @('package.json', 'package-lock.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $folder $file) -PathType Leaf)) {
      Stop-CrewSetup "Missing $file in $folder. Download the full Crew checkout with both crew and crew-web."
    }
  }
}

Install-CrewDependencies $crewDir
$distIndex = Join-Path $crewWebDir 'dist\index.html'
if ($AgentSetup -or -not (Test-Path -LiteralPath $distIndex -PathType Leaf)) {
  Install-CrewDependencies $crewWebDir
  Write-Host 'Building the workspace...' -ForegroundColor Yellow
  Push-Location -LiteralPath $crewWebDir
  try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Crew could not build the workspace. Check the build error above and retry setup.' }
  } finally {
    Pop-Location
  }
}

$wscriptExe = Join-Path $env:WINDIR 'System32\wscript.exe'
if (-not $NoShortcut) {
  $desktopDir = [Environment]::GetFolderPath('Desktop')
  $shortcutPath = Join-Path $desktopDir 'Crew.lnk'

  $wsh = New-Object -ComObject WScript.Shell
  $shortcut = $wsh.CreateShortcut($shortcutPath)
  $shortcut.TargetPath = $wscriptExe
  $shortcut.Arguments = "`"$vbsPath`""
  $shortcut.WorkingDirectory = $crewDir
  $shortcut.Description = 'Open Crew for local meetings and code relays'
  if (Test-Path -LiteralPath $iconPath) {
    $shortcut.IconLocation = "$iconPath,0"
  }
  $shortcut.Save()

  try {
    Add-Type -TypeDefinition @"
  using System;
  using System.Runtime.InteropServices;
  public static class CrewShellNotify {
    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(int wEventId, int uFlags, IntPtr dwItem1, IntPtr dwItem2);
  }
"@ -ErrorAction SilentlyContinue
    [CrewShellNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
  } catch {}

  Write-Host "Created desktop shortcut at $shortcutPath" -ForegroundColor Green
}

if ($NoLaunch) { exit 0 }
if ($AgentSetup) {
  & node.exe (Join-Path $launcherDir 'launch-ui.mjs') --new-task
  exit $LASTEXITCODE
}

$answer = Read-Host 'Open Crew now? [Y/n]'
if ($answer -ne 'n' -and $answer -ne 'N') {
  Start-Process -FilePath $wscriptExe -ArgumentList "`"$vbsPath`"" -WindowStyle Hidden
}
