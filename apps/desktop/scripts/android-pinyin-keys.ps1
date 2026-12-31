# Opt-in interactive WebView2 test. Only the fixed scan codes for "beijing" and Space are allowed.
param([int]$TestProcessId, [int]$X, [int]$Y)
$ErrorActionPreference = 'Stop'
$process = Get-Process -Id $TestProcessId
if ($env:REMOTEAI_ANDROID_PINYIN -ne '1' -or $process.ProcessName -notmatch '^codex_switch_lib_tests-[a-f0-9]+$') {
    throw 'Expected the isolated Windows dashboard test.'
}

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PinyinTest {
    delegate bool ChildProc(IntPtr window, IntPtr param);
    [StructLayout(LayoutKind.Sequential)]
    struct Gui {
        public uint size, flags;
        public IntPtr active, focus, capture, owner, move, caret;
        public int left, top, right, bottom;
    }
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct Input {
        [FieldOffset(0)] public uint type;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
    }
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr root, ChildProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref Gui info);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flag);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint msg, UIntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] keys, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr window, StringBuilder text, int count);

    static bool WebView(IntPtr window, IntPtr root) {
        var text = new StringBuilder(64);
        GetClassName(window, text, text.Capacity);
        return GetAncestor(window, 2) == root && text.ToString() == "Chrome_WidgetWin_1";
    }
    // CDP clicks in an off-screen test window do not give its WebView native keyboard focus.
    public static void Activate(IntPtr root, uint expected, int x, int y) {
        uint pid;
        GetWindowThreadProcessId(root, out pid);
        if (IntPtr.Size != 8 || pid != expected || !SetForegroundWindow(root)) {
            throw new Exception("Cannot activate the test window.");
        }
        // Foreground activation is asynchronous across input queues. Wait for Tauri to take focus
        // before clicking its child so the window activation does not steal focus back.
        System.Threading.Thread.Sleep(250);
        if (GetForegroundWindow() != root) throw new Exception("The dashboard is not active.");
        bool sent = false;
        EnumChildWindows(root, (window, unused) => {
            if (!WebView(window, root)) return true;
            IntPtr point = (IntPtr)(x | (y << 16));
            sent = PostMessage(window, 0x201, (UIntPtr)1, point)
                && PostMessage(window, 0x202, (UIntPtr)0, point);
            return false;
        }, IntPtr.Zero);
        if (!sent) throw new Exception("Cannot focus the isolated WebView.");
    }
    public static void Press(IntPtr root, uint expected, ushort scan) {
        uint pid;
        uint thread = GetWindowThreadProcessId(root, out pid);
        Gui info = new Gui();
        info.size = (uint)Marshal.SizeOf(info);
        if (pid != expected || !GetGUIThreadInfo(thread, ref info) || !WebView(info.focus, root)) {
            throw new Exception("The isolated WebView lost focus.");
        }
        if ((GetKeyboardLayout(thread).ToInt64() & 0xffff) != 0x804) {
            throw new Exception("The test needs Simplified Chinese selected.");
        }
        // Shift, Ctrl, Alt and the two Windows keys could turn test input into shortcuts.
        foreach (int key in new[] { 0x10, 0x11, 0x12, 0x5b, 0x5c }) {
            if (GetAsyncKeyState(key) < 0) throw new Exception("A keyboard modifier is held.");
        }
        var down = new Input { type = 1, scan = scan, flags = 8 };
        var up = down;
        up.flags = 10;
        if (GetForegroundWindow() != root || SendInput(2, new[] {down, up}, 40) != 2) {
            throw new Exception("The isolated dashboard lost focus.");
        }
    }
}
'@

$window = $process.MainWindowHandle
$previous = [PinyinTest]::GetForegroundWindow()
try {
    [PinyinTest]::Activate($window, $TestProcessId, $X, $Y)
    Start-Sleep -Milliseconds 220
    [Console]::WriteLine('focused')
    if ([Console]::ReadLine() -ne 'compose') { return }
    foreach ($scan in @(0x30, 0x12, 0x17, 0x24, 0x17, 0x31, 0x22)) {
        [PinyinTest]::Press($window, $TestProcessId, $scan)
        Start-Sleep -Milliseconds 85
    }
    [Console]::WriteLine('typed')
    if ([Console]::ReadLine() -ne 'choose') { return }
    [PinyinTest]::Press($window, $TestProcessId, 0x39)
    [Console]::WriteLine('chosen')
    $null = [Console]::ReadLine()
} finally {
    if ([PinyinTest]::GetForegroundWindow() -eq $window) {
        $null = [PinyinTest]::SetForegroundWindow($previous)
    }
}
