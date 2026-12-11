param([Parameter(Mandatory = $true)][string]$Fixture, [long]$InspectorHandle, [switch]$Geometry)
$ErrorActionPreference = 'Stop'
$hosts = @(Get-Process -Name inspector-smoke | Where-Object { $_.Path -eq $Fixture })
if ($hosts.Count -ne 1) { throw 'Expected one running inspector fixture.' }

# Inspect the tagged DevTools HWND even while hidden. Host DOM visibility cannot detect a sibling HWND.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class InspectorProbe {
    delegate bool Visit(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr state);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetProp(IntPtr hwnd, string key);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern int GetWindowRgnBox(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(
        IntPtr parent, IntPtr after, string className, string title);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    public static object Placement(IntPtr hwnd, uint process) {
        IntPtr parent = GetParent(hwnd);
        uint owner;
        GetWindowThreadProcessId(parent, out owner);
        if (owner != process || GetProp(hwnd, "RemoteAI.Inspector") == IntPtr.Zero)
            throw new InvalidOperationException("Inspector is no longer docked in the fixture");
        IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            Rect window, region, content;
            if (!GetWindowRect(hwnd, out window) || GetWindowRgnBox(hwnd, out region) == 0)
                throw new InvalidOperationException("Missing inspector clipping region");
            var renderer = FindWindowEx(hwnd, IntPtr.Zero, "Chrome_RenderWidgetHostHWND", null);
            if (renderer == IntPtr.Zero || !GetWindowRect(renderer, out content))
                throw new InvalidOperationException("Missing inspector renderer");
            return new { parent = parent.ToInt64(), x = window.Left + region.Left, y = window.Top + region.Top,
                width = region.Right - region.Left, height = region.Bottom - region.Top, rendererTop = content.Top };
        } finally { SetThreadDpiAwarenessContext(previous); }
    }
    public static IntPtr Find(IntPtr parent) {
        if (parent == IntPtr.Zero) throw new InvalidOperationException("Missing fixture window");
        IntPtr found = IntPtr.Zero;
        EnumChildWindows(parent, (hwnd, state) => {
            if (GetProp(hwnd, "RemoteAI.Inspector") == IntPtr.Zero) return true;
            found = hwnd;
            return false;
        }, IntPtr.Zero);
        if (found == IntPtr.Zero) throw new InvalidOperationException("Missing docked DevTools");
        return found;
    }
}
'@
$inspector = if ($InspectorHandle) {
    [IntPtr]::new($InspectorHandle)
} else {
    [InspectorProbe]::Find($hosts[0].MainWindowHandle)
}
$result = @{ handle = $inspector.ToInt64(); visible = [InspectorProbe]::IsWindowVisible($inspector) }
if ($Geometry) { $result.placement = [InspectorProbe]::Placement($inspector, $hosts[0].Id) }
$result | ConvertTo-Json -Compress
