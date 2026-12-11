param([int]$X, [int]$Y, [int]$Width, [int]$Height, [string]$Path)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PopupScreen {
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
# Capture the desktop composition so the child page and its separate owned popup are both visible.
$previousDpi = [PopupScreen]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
$bitmap = [System.Drawing.Bitmap]::new($Width, $Height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
    $graphics.CopyFromScreen($X, $Y, 0, 0, $bitmap.Size)
    $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
    $graphics.Dispose()
    $bitmap.Dispose()
    $null = [PopupScreen]::SetThreadDpiAwarenessContext($previousDpi)
}
