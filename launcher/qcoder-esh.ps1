# Side-by-side entry for the existing QUENCH QCoder pane. No profile writes.
[CmdletBinding()]
param(
    [switch]$Manual,
    [switch]$Check,
    [guid]$PaneId
)
$ErrorActionPreference = 'Stop'
$profileRoot = if ($IsWindows) { $env:USERPROFILE } else { $HOME }
$base = Join-Path $profileRoot '.qwen/echo-esh'
$entry = Join-Path $base 'Start-EchoPane.ps1'
$hook = Join-Path $PSScriptRoot 'finisher-hook.cjs'
foreach ($required in @($entry, $hook, (Join-Path $PSScriptRoot 'finisher.mjs'))) {
    if (!(Test-Path -LiteralPath $required -PathType Leaf)) { throw "Missing QCoder component $required" }
}

if ($Check -or $PSBoundParameters.ContainsKey('PaneId')) {
    $before = $env:NODE_OPTIONS
    $preload = '--require="' + $hook.Replace('\','/') + '"'
    try {
        $env:NODE_OPTIONS = "$before $preload".Trim()
        if ($Check) {
            & $entry -Provider qwen -Check
        } else {
            & $entry -Provider qwen -Manual:$Manual -RunKey $PaneId
        }
    } finally {
        $env:NODE_OPTIONS = $before
    }
    return
}

# Preserve the existing mode selector and the matching ESH alerts pane.
$alerts = Join-Path $base 'alerts.py'
if (!(Test-Path -LiteralPath $alerts -PathType Leaf)) { throw 'Missing ESH alerts pane.' }
$id = [guid]::NewGuid().ToString()
$launch = @('-w','0','new-tab','--title','ESH QCoder','-d',$PSScriptRoot,
    'pwsh.exe','-NoLogo','-NoProfile','-File',$PSCommandPath,'-PaneId',$id)
if ($Manual) { $launch += '-Manual' }
$launch += @(';','split-pane','-H','--size','0.20','-d',$base,
    'python.exe','-X','utf8',$alerts,'watch',$id,'qwen',';','move-focus','up')
& wt.exe @launch
