# Grab the D2R window into a PNG, yo (for checking visuals during tests). Only a picture of the
# game window: no mouse, no keys, nothing on the desktop gets touched.
# Usage: pwsh tools/screenshot.ps1 [-Out build/screenshot.png] [-Scale 0.5]
param([string]$Out = (Join-Path (Split-Path $PSScriptRoot) "build\screenshot.png"), [double]$Scale = 1.0)

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class D2Shot {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[void][D2Shot]::SetProcessDPIAware()  # real pixels on scaled monitors, else the rect is busted

# D2RLoader runs the game in its own process (D2RLoader.exe); the plain game is D2R.exe
$p = Get-Process -Name "D2RLoader", "D2R" -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
if (-not $p) { "game window not found"; exit 1 }
$r = New-Object D2Shot+RECT
[void][D2Shot]::GetWindowRect($p.MainWindowHandle, [ref]$r)
$w = $r.R - $r.L; $h = $r.B - $r.T
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size)
if ($Scale -ne 1.0) {
    $small = New-Object System.Drawing.Bitmap ([int]($w * $Scale)), ([int]($h * $Scale))
    $gs = [System.Drawing.Graphics]::FromImage($small)
    $gs.DrawImage($bmp, 0, 0, $small.Width, $small.Height)
    $gs.Dispose(); $bmp.Dispose(); $bmp = $small
}
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"saved $Out ($($p.ProcessName), window $w x $h at $($r.L),$($r.T))"
