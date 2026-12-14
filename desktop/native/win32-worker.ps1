$ErrorActionPreference = 'Stop'
[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::InvariantCulture
[System.Threading.Thread]::CurrentThread.CurrentUICulture = [System.Globalization.CultureInfo]::InvariantCulture
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class Win32Bridge {
    public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);
    private const int DWMWA_CLOAKED = 14;

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    public static extern uint GetDpiForSystem();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public int mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    public const uint INPUT_MOUSE = 0;
    public const uint INPUT_KEYBOARD = 1;

    public const uint MOUSEEVENTF_MOVE = 0x0001;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public const ushort VK_MENU = 0x12;
    public const int SW_RESTORE = 9;

    public static void EnsureDpiAware() {
        try {
            if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) {
                SetProcessDPIAware();
            }
        } catch {
            try { SetProcessDPIAware(); } catch {}
        }
    }

    public static bool IsWindowCloaked(IntPtr hWnd) {
        try {
            int cloaked = 0;
            int hr = DwmGetWindowAttribute(hWnd, DWMWA_CLOAKED, out cloaked, Marshal.SizeOf(typeof(int)));
            return hr == 0 && cloaked != 0;
        } catch {
            return false;
        }
    }

    private static string GetProcessNameSafe(IntPtr hWnd) {
        try {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid == 0) return "";
            using (var proc = Process.GetProcessById((int)pid)) {
                return proc.ProcessName ?? "";
            }
        } catch {
            return "";
        }
    }

    private static void ToAbsoluteCoords(double u, double v, out int absX, out int absY) {
        int w = Math.Max(1, GetSystemMetrics(0));
        int h = Math.Max(1, GetSystemMetrics(1));
        double cu = Math.Min(1.0, Math.Max(0.0, u));
        double cv = Math.Min(1.0, Math.Max(0.0, v));
        int px = (int)Math.Round(cu * (w - 1));
        int py = (int)Math.Round(cv * (h - 1));
        absX = (int)Math.Round(px * 65535.0 / Math.Max(1, w - 1));
        absY = (int)Math.Round(py * 65535.0 / Math.Max(1, h - 1));
    }

    public static void ClickNormalized(double u, double v, string button, int count) {
        int absX, absY;
        ToAbsoluteCoords(u, v, out absX, out absY);

        uint downFlag = button == "right" ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
        uint upFlag = button == "right" ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;

        INPUT[] move = new INPUT[] {
            new INPUT {
                type = INPUT_MOUSE,
                u = new InputUnion {
                    mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE }
                }
            }
        };
        SendInput(1, move, Marshal.SizeOf(typeof(INPUT)));
        Thread.Sleep(25);

        int clicks = Math.Max(1, Math.Min(2, count));
        for (int i = 0; i < clicks; i++) {
            INPUT[] down = new INPUT[] {
                new INPUT {
                    type = INPUT_MOUSE,
                    u = new InputUnion {
                        mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = downFlag | MOUSEEVENTF_ABSOLUTE }
                    }
                }
            };
            SendInput(1, down, Marshal.SizeOf(typeof(INPUT)));
            Thread.Sleep(22);

            INPUT[] up = new INPUT[] {
                new INPUT {
                    type = INPUT_MOUSE,
                    u = new InputUnion {
                        mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = upFlag | MOUSEEVENTF_ABSOLUTE }
                    }
                }
            };
            SendInput(1, up, Marshal.SizeOf(typeof(INPUT)));
            if (i + 1 < clicks) {
                Thread.Sleep(45);
            }
        }
    }

    public static void ScrollNormalized(double u, double v, int wheelDelta) {
        int absX, absY;
        ToAbsoluteCoords(u, v, out absX, out absY);

        INPUT[] move = new INPUT[] {
            new INPUT {
                type = INPUT_MOUSE,
                u = new InputUnion {
                    mi = new MOUSEINPUT { dx = absX, dy = absY, dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE }
                }
            }
        };
        SendInput(1, move, Marshal.SizeOf(typeof(INPUT)));
        Thread.Sleep(20);

        INPUT[] wheel = new INPUT[] {
            new INPUT {
                type = INPUT_MOUSE,
                u = new InputUnion {
                    mi = new MOUSEINPUT { dx = absX, dy = absY, mouseData = wheelDelta, dwFlags = MOUSEEVENTF_WHEEL }
                }
            }
        };
        SendInput(1, wheel, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendKeyCombo(ushort vk, ushort[] modifiers) {
        var list = new List<INPUT>();
        foreach (var mod in modifiers) {
            list.Add(new INPUT {
                type = INPUT_KEYBOARD,
                u = new InputUnion { ki = new KEYBDINPUT { wVk = mod, dwFlags = 0 } }
            });
        }
        list.Add(new INPUT {
            type = INPUT_KEYBOARD,
            u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, dwFlags = 0 } }
        });
        list.Add(new INPUT {
            type = INPUT_KEYBOARD,
            u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, dwFlags = KEYEVENTF_KEYUP } }
        });
        for (int i = modifiers.Length - 1; i >= 0; i--) {
            list.Add(new INPUT {
                type = INPUT_KEYBOARD,
                u = new InputUnion { ki = new KEYBDINPUT { wVk = modifiers[i], dwFlags = KEYEVENTF_KEYUP } }
            });
        }
        INPUT[] arr = list.ToArray();
        SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendUnicodeString(string text) {
        if (string.IsNullOrEmpty(text)) return;
        var list = new List<INPUT>();
        foreach (char ch in text) {
            list.Add(new INPUT {
                type = INPUT_KEYBOARD,
                u = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = (ushort)ch, dwFlags = KEYEVENTF_UNICODE } }
            });
            list.Add(new INPUT {
                type = INPUT_KEYBOARD,
                u = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = (ushort)ch, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } }
            });
        }
        INPUT[] arr = list.ToArray();
        SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    }

    public static IntPtr FindTargetWindow(string titleNeedle, string[] processNames) {
        var targets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (processNames != null) {
            foreach (var p in processNames) {
                if (!string.IsNullOrWhiteSpace(p)) targets.Add(p.Trim());
            }
        }
        string lowerTitle = (titleNeedle ?? "").Trim().ToLowerInvariant();
        IntPtr byProcess = IntPtr.Zero;
        IntPtr byTitle = IntPtr.Zero;

        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd) || IsWindowCloaked(hWnd)) return true;

            string procName = GetProcessNameSafe(hWnd);
            if (targets.Count > 0) {
                if (targets.Contains(procName)) {
                    byProcess = hWnd;
                    return false;
                }
                if (string.Equals(procName, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) {
                    bool childMatched = false;
                    EnumChildWindows(hWnd, (child, childParam) => {
                        string childProc = GetProcessNameSafe(child);
                        if (targets.Contains(childProc)) {
                            childMatched = true;
                            return false;
                        }
                        return true;
                    }, IntPtr.Zero);
                    if (childMatched) {
                        byProcess = hWnd;
                        return false;
                    }
                }
            }

            if (byTitle == IntPtr.Zero && !string.IsNullOrEmpty(lowerTitle)) {
                int len = GetWindowTextLength(hWnd);
                if (len > 0) {
                    var sb = new StringBuilder(len + 1);
                    GetWindowText(hWnd, sb, sb.Capacity);
                    if (sb.ToString().ToLowerInvariant().Contains(lowerTitle)) {
                        byTitle = hWnd;
                    }
                }
            }
            return true;
        }, IntPtr.Zero);

        return byProcess != IntPtr.Zero ? byProcess : byTitle;
    }

    public static bool FocusWindow(IntPtr target) {
        if (target == IntPtr.Zero) return false;
        if (IsIconic(target)) {
            ShowWindow(target, SW_RESTORE);
            Thread.Sleep(60);
        }

        IntPtr fg = GetForegroundWindow();
        uint dummy;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
        uint curThread = GetCurrentThreadId();
        if (fgThread != 0 && fgThread != curThread) {
            AttachThreadInput(curThread, fgThread, true);
        }
        BringWindowToTop(target);
        bool ok = SetForegroundWindow(target);
        if (fgThread != 0 && fgThread != curThread) {
            AttachThreadInput(curThread, fgThread, false);
        }

        Thread.Sleep(25);
        if (GetForegroundWindow() != target) {
            // Bypass Windows Foreground Lock by tapping synthetic Alt (VK_MENU).
            INPUT[] altDown = new INPUT[] {
                new INPUT { type = INPUT_KEYBOARD, u = new InputUnion { ki = new KEYBDINPUT { wVk = VK_MENU, dwFlags = 0 } } }
            };
            INPUT[] altUp = new INPUT[] {
                new INPUT { type = INPUT_KEYBOARD, u = new InputUnion { ki = new KEYBDINPUT { wVk = VK_MENU, dwFlags = KEYEVENTF_KEYUP } } }
            };
            SendInput(1, altDown, Marshal.SizeOf(typeof(INPUT)));
            BringWindowToTop(target);
            ok = SetForegroundWindow(target);
            SendInput(1, altUp, Marshal.SizeOf(typeof(INPUT)));
        }
        return ok;
    }
}
'@

[Win32Bridge]::EnsureDpiAware()

$script:TargetAppName = $null
$script:TargetProcessNames = @()

function Resolve-ProcessAliases([string]$appName) {
    $lower = $appName.Trim().ToLowerInvariant()
    switch ($lower) {
        'calculator' { return @('CalculatorApp', 'Calculator', 'calc') }
        'calc'       { return @('CalculatorApp', 'Calculator', 'calc') }
        'whatsapp'   { return @('WhatsApp', 'WhatsApp.Root') }
        'notepad'    { return @('Notepad') }
        default      { return @($appName.Trim()) }
    }
}

function Get-VirtualKey([string]$key) {
    if ([string]::IsNullOrWhiteSpace($key)) { return 0 }
    $k = $key.Trim().ToLowerInvariant()
    switch ($k) {
        'return'    { return 0x0D }
        'enter'     { return 0x0D }
        'escape'    { return 0x1B }
        'esc'       { return 0x1B }
        'tab'       { return 0x09 }
        'backspace' { return 0x08 }
        'delete'    { return 0x2E }
        'space'     { return 0x20 }
        'pageup'    { return 0x21 }
        'pagedown'  { return 0x22 }
        'up'        { return 0x26 }
        'down'      { return 0x28 }
        'left'      { return 0x25 }
        'right'     { return 0x27 }
        'home'      { return 0x24 }
        'end'       { return 0x23 }
        'f1'        { return 0x70 }
        'f2'        { return 0x71 }
        'f3'        { return 0x72 }
        'f4'        { return 0x73 }
        'f5'        { return 0x74 }
        'f6'        { return 0x75 }
        'f7'        { return 0x76 }
        'f8'        { return 0x77 }
        'f9'        { return 0x78 }
        'f10'       { return 0x79 }
        'f11'       { return 0x7A }
        'f12'       { return 0x7B }
        '+'         { return 0x6B } # VK_ADD
        '-'         { return 0x6D } # VK_SUBTRACT
        '*'         { return 0x6A } # VK_MULTIPLY
        '/'         { return 0x6F } # VK_DIVIDE
        '.'         { return 0x6E } # VK_DECIMAL
        '='         { return 0x0D } # Calculator equals via Enter
    }
    if ($k.Length -eq 1) {
        $ch = [int][char]$k.ToUpperInvariant()[0]
        if (($ch -ge 0x30 -and $ch -le 0x39) -or ($ch -ge 0x41 -and $ch -le 0x5A)) {
            return [ushort]$ch
        }
    }
    return 0
}

function Get-ModifierVirtualKey([string]$mod) {
    switch ($mod.Trim().ToLowerInvariant()) {
        'ctrl'    { return 0x11 }
        'control' { return 0x11 }
        'cmd'     { return 0x11 }
        'command' { return 0x11 }
        'shift'   { return 0x10 }
        'alt'     { return 0x12 }
        'option'  { return 0x12 }
        default   { return 0 }
    }
}

function Find-AndFocusTarget([string]$appName, [string[]]$procNames) {
    if ([string]::IsNullOrWhiteSpace($appName) -and ($null -eq $procNames -or $procNames.Count -eq 0)) {
        return $false
    }
    $hwnd = [Win32Bridge]::FindTargetWindow($appName, $procNames)
    if ($hwnd -ne [IntPtr]::Zero) {
        return [Win32Bridge]::FocusWindow($hwnd)
    }
    return $false
}

function Launch-DesktopApp([string]$appName) {
    $trimmed = $appName.Trim()
    $script:TargetAppName = $trimmed
    $script:TargetProcessNames = Resolve-ProcessAliases $trimmed
    $lower = $trimmed.ToLowerInvariant()

    if ($lower -eq 'calculator' -or $lower -eq 'calc') {
        Start-Process 'calc.exe'
    } elseif ($lower -eq 'notepad') {
        Start-Process 'notepad.exe'
    } else {
        $startApp = Get-StartApps | Where-Object { $_.Name -like "*$trimmed*" } | Select-Object -First 1
        if ($null -ne $startApp -and $startApp.AppID) {
            Start-Process 'explorer.exe' -ArgumentList "shell:AppsFolder\$($startApp.AppID)"
        } else {
            try {
                Start-Process $trimmed
            } catch {
                throw "APP_NOT_INSTALLED: Application '$trimmed' is not installed on this Windows PC."
            }
        }
    }

    for ($i = 0; $i -lt 14; $i++) {
        Start-Sleep -Milliseconds 150
        if (Find-AndFocusTarget $trimmed $script:TargetProcessNames) {
            return $true
        }
    }
    return $true
}

function Check-WindowsReadiness() {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    $elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $dpi = [Win32Bridge]::GetDpiForSystem()
    $scale = [Math]::Round($dpi / 96.0, 2)

    $waStartApp = Get-StartApps | Where-Object { $_.Name -like '*WhatsApp*' } | Select-Object -First 1
    $waExe = Join-Path $env:LOCALAPPDATA 'WhatsApp\WhatsApp.exe'
    $whatsappInstalled = ($null -ne $waStartApp) -or (Test-Path $waExe)

    return @{
        ok = $true
        platform = 'win32'
        elevated = $elevated
        dpiScale = $scale
        physWidth = [Win32Bridge]::GetSystemMetrics(0)
        physHeight = [Win32Bridge]::GetSystemMetrics(1)
        installedApps = @{
            calculator = $true
            whatsapp = [bool]$whatsappInstalled
        }
    }
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }

    $id = ''
    try {
        $cmd = $line | ConvertFrom-Json
        $id = [string]$cmd.id
        $action = [string]$cmd.action

        switch ($action) {
            'ping' {
                $res = @{ id = $id; ok = $true }
            }
            'check_permissions' {
                $info = Check-WindowsReadiness
                $res = @{ id = $id; ok = $true; data = $info }
            }
            'launch_app' {
                $appName = [string]$cmd.appName
                $null = Launch-DesktopApp $appName
                $res = @{ id = $id; ok = $true; data = @{ launched = $appName } }
            }
            'focus_target' {
                $focused = Find-AndFocusTarget $script:TargetAppName $script:TargetProcessNames
                $res = @{ id = $id; ok = $true; data = @{ focused = $focused } }
            }
            'click' {
                $null = Find-AndFocusTarget $script:TargetAppName $script:TargetProcessNames
                $btn = if ($cmd.button) { [string]$cmd.button } else { 'left' }
                $cnt = if ($cmd.count) { [int]$cmd.count } else { 1 }
                [Win32Bridge]::ClickNormalized([double]$cmd.u, [double]$cmd.v, $btn, $cnt)
                $res = @{ id = $id; ok = $true }
            }
            'scroll' {
                $null = Find-AndFocusTarget $script:TargetAppName $script:TargetProcessNames
                $lines = if ($cmd.lines) { [int]$cmd.lines } else { 3 }
                $dir = if ($cmd.direction -eq 'up') { 1 } else { -1 }
                $delta = $dir * $lines * 120
                [Win32Bridge]::ScrollNormalized([double]$cmd.u, [double]$cmd.v, $delta)
                $res = @{ id = $id; ok = $true }
            }
            'key_press' {
                $null = Find-AndFocusTarget $script:TargetAppName $script:TargetProcessNames
                $vk = Get-VirtualKey ([string]$cmd.key)
                if ($vk -eq 0) {
                    throw "Unsupported key: $($cmd.key)"
                }
                $modList = New-Object System.Collections.Generic.List[uint16]
                if ($cmd.modifiers) {
                    foreach ($m in $cmd.modifiers) {
                        $mk = Get-ModifierVirtualKey ([string]$m)
                        if ($mk -ne 0) { $modList.Add([uint16]$mk) }
                    }
                }
                [Win32Bridge]::SendKeyCombo([uint16]$vk, $modList.ToArray())
                $res = @{ id = $id; ok = $true }
            }
            'type_keys' {
                $null = Find-AndFocusTarget $script:TargetAppName $script:TargetProcessNames
                $text = [string]$cmd.text
                foreach ($ch in $text.ToCharArray()) {
                    $s = [string]$ch
                    $vk = Get-VirtualKey $s
                    if ($vk -ne 0) {
                        [Win32Bridge]::SendKeyCombo([uint16]$vk, @())
                    } else {
                        [Win32Bridge]::SendUnicodeString($s)
                    }
                    Start-Sleep -Milliseconds 25
                }
                $res = @{ id = $id; ok = $true }
            }
            default {
                $res = @{ id = $id; ok = $false; error = "Unknown action: $action" }
            }
        }
    } catch {
        $res = @{ id = $id; ok = $false; error = $_.Exception.Message }
    }

    $json = $res | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}
