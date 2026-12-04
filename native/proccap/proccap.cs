// proccap: records the sound of ONE program (and its child processes) with Windows' process-loopback audio,
// the same Windows feature OBS's "Application Audio Capture" uses. Works on Windows 10 2004 (build 19041) and newer.
// Built by tools/build-proccap.mjs with the C# compiler that ships with Windows (.NET Framework 4).
//
//   proccap.exe sessions            programs with an audio session, one per line: pid <TAB> state <TAB> flow <TAB> exe <TAB> device
//   proccap.exe windows             top-level windows like OBS lists them: pid <TAB> exe <TAB> title
//   proccap.exe borderless <pid>    makes that program's main window borderless and the size of its screen
//                                   (like the Borderless Gaming tool: only the window changes, nothing inside the program)
//   proccap.exe capture <pid>       16 kHz, stereo, 16-bit PCM of that process tree on stdout until stdin closes
//                                   or the process exits (exit code 3). Status lines go to stderr.
//   proccap.exe rtss                hands caption text to RivaTuner Statistics Server, which draws it in games (even
//                                   exclusive-fullscreen DirectX 8/9 ones). Reads lines on stdin: "T <text>" (\n for a
//                                   new line) or "C" (clear). Prints "rtss up" / "rtss down" when RTSS starts or stops.
//                                   Uses RTSS's documented shared memory for other programs' text (RTSSSharedMemoryV2),
//                                   the way hardware monitors add their readings; our own text slot is freed on exit.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

[ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivateAudioInterfaceAsyncOperation { void GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }
[ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivateAudioInterfaceCompletionHandler { void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op); }
[ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAgileObject { }

[ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioClient {
  [PreserveSig] int Initialize(int shareMode, uint flags, long bufferDuration, long periodicity, IntPtr format, IntPtr session);
  [PreserveSig] int GetBufferSize(out uint frames);
  [PreserveSig] int GetStreamLatency(out long lat);
  [PreserveSig] int GetCurrentPadding(out uint pad);
  [PreserveSig] int IsFormatSupported(int mode, IntPtr fmt, out IntPtr closest);
  [PreserveSig] int GetMixFormat(out IntPtr fmt);
  [PreserveSig] int GetDevicePeriod(out long def, out long min);
  [PreserveSig] int Start();
  [PreserveSig] int Stop();
  [PreserveSig] int Reset();
  [PreserveSig] int SetEventHandle(IntPtr h);
  [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object svc);
}
[ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioCaptureClient {
  [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong pos, out ulong qpc);
  [PreserveSig] int ReleaseBuffer(uint frames);
  [PreserveSig] int GetNextPacketSize(out uint frames);
}

// device and session enumeration (for "sessions")
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCo { }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
  [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
}
[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection { [PreserveSig] int GetCount(out uint n); [PreserveSig] int Item(uint i, out IMMDevice d); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
}
[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore {
  [PreserveSig] int GetCount(out uint n);
  [PreserveSig] int GetAt(uint i, IntPtr key);
  [PreserveSig] int GetValue(ref PropertyKey key, IntPtr pv);
}
[StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid fmtid; public int pid; }
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 {
  [PreserveSig] int GetAudioSessionControl(IntPtr guid, int flags, out IntPtr ctl);
  [PreserveSig] int GetSimpleAudioVolume(IntPtr guid, int flags, out IntPtr vol);
  [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e);
}
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator { [PreserveSig] int GetCount(out int n); [PreserveSig] int GetSession(int i, out IAudioSessionControl2 s); }
[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
  [PreserveSig] int GetState(out int state);
  [PreserveSig] int GetDisplayName(out IntPtr name);
  [PreserveSig] int SetDisplayName(string n, IntPtr ctx);
  [PreserveSig] int GetIconPath(out IntPtr p);
  [PreserveSig] int SetIconPath(string p, IntPtr ctx);
  [PreserveSig] int GetGroupingParam(out Guid g);
  [PreserveSig] int SetGroupingParam(ref Guid g, IntPtr ctx);
  [PreserveSig] int RegisterAudioSessionNotification(IntPtr n);
  [PreserveSig] int UnregisterAudioSessionNotification(IntPtr n);
  [PreserveSig] int GetSessionIdentifier(out IntPtr id);
  [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
  [PreserveSig] int GetProcessId(out uint pid);
}

class Handler : IActivateAudioInterfaceCompletionHandler, IAgileObject {
  public ManualResetEvent Done = new ManualResetEvent(false);
  public int Hr; public object Client;
  public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op) { op.GetActivateResult(out Hr, out Client); Done.Set(); }
}

static class ProcCap {
  [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
  static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid iid, IntPtr activationParams,
    IActivateAudioInterfaceCompletionHandler handler, out IActivateAudioInterfaceAsyncOperation op);
  [DllImport("ole32.dll")] static extern int PropVariantClear(IntPtr pv);

  const int RATE = 16000, CH = 2;

  delegate bool EnumProc(IntPtr hwnd, IntPtr lp);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLengthW(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int idx);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

  // the same windows OBS's window list shows: visible, titled, not tool windows, not owned popups, not cloaked
  [DllImport("user32.dll")] static extern int SetWindowLongW(IntPtr h, int idx, int v);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfoW(IntPtr m, ref MONITORINFO mi);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public int dwFlags; }

  static int Borderless(uint want) {
    IntPtr best = IntPtr.Zero; long bestArea = 0;
    EnumWindows((h, lp) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != want || !IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      RECT r; GetWindowRect(h, out r); long area = (long)(r.R - r.L) * (r.B - r.T);
      if (area > bestArea) { bestArea = area; best = h; }
      return true;
    }, IntPtr.Zero);
    if (best == IntPtr.Zero) { Console.Error.WriteLine("error no window"); return 2; }
    const int WS_CAPTION = 0x00C00000, WS_THICKFRAME = 0x00040000, WS_SYSMENU = 0x00080000, WS_MINIMIZEBOX = 0x00020000, WS_MAXIMIZEBOX = 0x00010000;
    const int WS_EX_DLGMODALFRAME = 0x1, WS_EX_WINDOWEDGE = 0x100, WS_EX_CLIENTEDGE = 0x200, WS_EX_STATICEDGE = 0x20000;
    SetWindowLongW(best, -16, GetWindowLongW(best, -16) & ~(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX));
    SetWindowLongW(best, -20, GetWindowLongW(best, -20) & ~(WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE));
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(mi);
    GetMonitorInfoW(MonitorFromWindow(best, 2), ref mi); // MONITOR_DEFAULTTONEAREST
    var m = mi.rcMonitor;
    SetWindowPos(best, IntPtr.Zero, m.L, m.T, m.R - m.L, m.B - m.T, 0x0020 | 0x0040 | 0x0004); // FRAMECHANGED | SHOWWINDOW | NOZORDER
    Console.WriteLine("ok " + (m.R - m.L) + "x" + (m.B - m.T));
    return 0;
  }

  static int Windows() {
    var names = new Dictionary<uint, string>();
    EnumWindows((h, lp) => {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true; // GW_OWNER
      if ((GetWindowLongW(h, -20) & 0x80) != 0) return true; // WS_EX_TOOLWINDOW
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true; // DWMWA_CLOAKED
      int len = GetWindowTextLengthW(h); if (len == 0) return true;
      var sb = new System.Text.StringBuilder(len + 1); GetWindowTextW(h, sb, len + 1);
      uint pid; GetWindowThreadProcessId(h, out pid);
      string exe;
      if (!names.TryGetValue(pid, out exe)) { try { exe = Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch { exe = ""; } names[pid] = exe; }
      if (exe != "") Console.WriteLine(pid + "	" + exe + "	" + sb.ToString().Replace('	', ' '));
      return true;
    }, IntPtr.Zero);
    return 0;
  }

  /* ---- RTSS on-screen display (layout from RTSS's SDK, RTSSSharedMemory.h) ---- */
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr OpenFileMappingW(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr MapViewOfFile(IntPtr h, uint access, uint hi, uint lo, UIntPtr size);
  [DllImport("kernel32.dll")] static extern bool UnmapViewOfFile(IntPtr p);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  const uint FILE_MAP_ALL_ACCESS = 0xF001F;
  const string RTSS_OWNER = "My Toolbox captions";
  const int OSD_TEXT = 0, OSD_OWNER = 256, OSD_TEXT_EX = 512, OSD_TEXT_EX_SIZE = 4096;
  static IntPtr rtssMap = IntPtr.Zero, rtssView = IntPtr.Zero;

  static bool RtssOpen() {
    if (rtssView != IntPtr.Zero) {
      if ((uint)Marshal.ReadInt32(rtssView, 0) == 0x52545353) return true; // 'RTSS': still running
      RtssClose();
    }
    rtssMap = OpenFileMappingW(FILE_MAP_ALL_ACCESS, false, "RTSSSharedMemoryV2");
    if (rtssMap == IntPtr.Zero) return false;
    rtssView = MapViewOfFile(rtssMap, FILE_MAP_ALL_ACCESS, 0, 0, UIntPtr.Zero);
    if (rtssView == IntPtr.Zero || (uint)Marshal.ReadInt32(rtssView, 0) != 0x52545353 || (uint)Marshal.ReadInt32(rtssView, 4) < 0x00020000) { RtssClose(); return false; }
    return true;
  }
  static void RtssClose() {
    if (rtssView != IntPtr.Zero) UnmapViewOfFile(rtssView);
    if (rtssMap != IntPtr.Zero) CloseHandle(rtssMap);
    rtssView = rtssMap = IntPtr.Zero;
  }
  static IntPtr RtssEntry(int i) {
    int size = Marshal.ReadInt32(rtssView, 20), offset = Marshal.ReadInt32(rtssView, 24);
    return new IntPtr(rtssView.ToInt64() + offset + (long)i * size);
  }
  static string ReadAnsi(IntPtr p, int max) { var b = new byte[max]; Marshal.Copy(p, b, 0, max); int n = Array.IndexOf(b, (byte)0); return System.Text.Encoding.Default.GetString(b, 0, n < 0 ? max : n); }
  static void WriteAnsi(IntPtr p, string s, int max) {
    var b = System.Text.Encoding.Default.GetBytes(s ?? ""); int n = Math.Min(b.Length, max - 1);
    Marshal.Copy(b, 0, p, n); Marshal.WriteByte(p, n, 0);
  }
  // our slot: the one we already own, or else the first free one (slot 0 is left to Afterburner/Precision, as RTSS asks)
  static IntPtr RtssSlot(bool claim) {
    int count = Marshal.ReadInt32(rtssView, 28);
    for (int pass = 0; pass < (claim ? 2 : 1); pass++)
      for (int i = 1; i < count; i++) {
        IntPtr e = RtssEntry(i); string owner = ReadAnsi(new IntPtr(e.ToInt64() + OSD_OWNER), 256);
        if (pass == 1 && owner.Length == 0) { WriteAnsi(new IntPtr(e.ToInt64() + OSD_OWNER), RTSS_OWNER, 256); owner = RTSS_OWNER; }
        if (owner == RTSS_OWNER) return e;
      }
    return IntPtr.Zero;
  }
  static unsafe bool RtssWrite(string text) {
    IntPtr e = RtssSlot(true); if (e == IntPtr.Zero) return false;
    uint version = (uint)Marshal.ReadInt32(rtssView, 4);
    int* busy = (int*)(rtssView.ToInt64() + 36);
    if (version >= 0x0002000e) { // RTSS 2.14+: take its lock so the game never draws a half-written line
      if ((Interlocked.CompareExchange(ref *busy, 1, 0) & 1) != 0) return false; // RTSS is drawing right now: try again shortly
    }
    try {
      if (version >= 0x00020007) WriteAnsi(new IntPtr(e.ToInt64() + OSD_TEXT_EX), text, OSD_TEXT_EX_SIZE);
      else WriteAnsi(new IntPtr(e.ToInt64() + OSD_TEXT), text, 256);
    } finally { if (version >= 0x0002000e) *busy = 0; }
    Marshal.WriteInt32(rtssView, 32, Marshal.ReadInt32(rtssView, 32) + 1); // dwOSDFrame: tells RTSS the text changed
    return true;
  }
  static void RtssRelease() {
    if (!RtssOpen()) return;
    IntPtr e = RtssSlot(false); if (e == IntPtr.Zero) return;
    int size = Marshal.ReadInt32(rtssView, 20);
    Marshal.Copy(new byte[size], 0, e, size);
    Marshal.WriteInt32(rtssView, 32, Marshal.ReadInt32(rtssView, 32) + 1);
  }
  static int Rtss() {
    string want = "", written = null; bool done = false; int up = -1; // -1: not reported yet
    var gate = new object();
    var reader = new Thread(() => {
      string line;
      var input = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false)); // My Toolbox sends UTF-8
      while ((line = input.ReadLine()) != null) {
        lock (gate) { if (line == "C") want = ""; else if (line.StartsWith("T ")) want = line.Substring(2).Replace("\\n", "\n"); }
      }
      lock (gate) done = true;
    }) { IsBackground = true };
    reader.Start();
    int tick = 0;
    for (;;) {
      string w; bool quit; lock (gate) { w = want; quit = done; }
      if (quit) break;
      bool now = RtssOpen();
      if ((now ? 1 : 0) != up) { up = now ? 1 : 0; written = null; Console.WriteLine(now ? "rtss up" : "rtss down"); Console.Out.Flush(); }
      // rewrite every few seconds too, in case RTSS restarted and lost it
      if (now && (w != written || ++tick % 40 == 0) && RtssWrite(w)) written = w;
      Thread.Sleep(50);
    }
    RtssRelease(); RtssClose();
    return 0;
  }

  // ---- typing your messages into a game's own chat (for games without an OSC chatbox) ----
  // stdin lines: <chat key vk>\t<game exe, or * for any full-screen window>\t<text>. Before typing it checks the window
  // in front is that game (never types into anything else) and answers "typed" or "skip <why>".
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  const uint KEY_UP = 2, KEY_UNICODE = 4, KEY_SCANCODE = 8;
  static void Send(ushort vk, ushort scan, uint flags) {
    var i = new INPUT[1]; i[0].type = 1; i[0].ki.wVk = vk; i[0].ki.wScan = scan; i[0].ki.dwFlags = flags;
    SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
  }
  // a real key (by its scan code, which games reading the keyboard directly also see), pressed and released
  static void Key(ushort vk) {
    ushort sc = (ushort)MapVirtualKeyW(vk, 0);
    Send(0, sc, KEY_SCANCODE); Thread.Sleep(30); Send(0, sc, KEY_SCANCODE | KEY_UP); Thread.Sleep(30);
  }
  static string Front(out IntPtr h) {
    h = GetForegroundWindow(); uint pid; GetWindowThreadProcessId(h, out pid);
    try { return Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch { return ""; }
  }
  static bool FillsScreen(IntPtr h) {
    RECT r; if (!GetWindowRect(h, out r)) return false;
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfoW(MonitorFromWindow(h, 2), ref mi)) return false;
    return r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B;
  }
  static readonly HashSet<string> NEVER = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "My Toolbox.exe", "electron.exe", "explorer.exe", "Discord.exe", "firefox.exe", "chrome.exe", "msedge.exe", "steam.exe",
    "steamwebhelper.exe", "Telegram.exe", "Code.exe", "notepad.exe", "cmd.exe", "powershell.exe", "WindowsTerminal.exe", "Claude.exe" };
  static int TypeChat() {
    Console.OutputEncoding = new System.Text.UTF8Encoding(false);
    var input = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false));
    string line;
    while ((line = input.ReadLine()) != null) {
      var p = line.Split(new[] { '\t' }, 3); if (p.Length < 3) continue;
      ushort vk = ushort.Parse(p[0]); string want = p[1], text = p[2].Replace("\n", " ");
      IntPtr h; string front = Front(out h);
      bool ok = front.Length > 0 && !NEVER.Contains(front) && (want == "*" ? FillsScreen(h) : string.Equals(front, want, StringComparison.OrdinalIgnoreCase));
      if (!ok) { Console.WriteLine("skip " + (front.Length > 0 ? front : "nothing") + " is in front"); Console.Out.Flush(); continue; }
      Key(vk); Thread.Sleep(150); // open the chat
      foreach (char c in text) { Send(0, c, KEY_UNICODE); Thread.Sleep(4); Send(0, c, KEY_UNICODE | KEY_UP); Thread.Sleep(4); }
      Thread.Sleep(60); Key(0x0D); // Enter sends it
      Console.WriteLine("typed"); Console.Out.Flush();
    }
    return 0;
  }

  [DllImport("powrprof.dll")] static extern bool SetSuspendState(bool hibernate, bool force, bool disableWake);

  // Monitor gamma (every screen): 1 = normal, lower = darker mid tones. Windows refuses curves too far from
  // normal, so if it says no the curve is eased back toward normal until it is accepted.
  [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateDC(string driver, string device, string output, IntPtr init);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool SetDeviceGammaRamp(IntPtr dc, ushort[] ramp);
  static int Gamma(double g) {
    g = Math.Max(0.2, Math.Min(3, g));
    int done = 0;
    foreach (var s in System.Windows.Forms.Screen.AllScreens) {
      IntPtr dc = CreateDC(null, s.DeviceName, null, IntPtr.Zero);
      if (dc == IntPtr.Zero) continue;
      try {
        for (double mix = 1; mix > 0.05; mix -= 0.15) {
          double e = 1 + (1 / g - 1) * mix; var ramp = new ushort[768];
          for (int i = 0; i < 256; i++) { ushort v = (ushort)Math.Round(Math.Pow(i / 255.0, e) * 65535); ramp[i] = ramp[256 + i] = ramp[512 + i] = v; }
          if (SetDeviceGammaRamp(dc, ramp)) { done++; Console.WriteLine("ok " + s.DeviceName + " " + Math.Round(1 / e, 2)); break; }
        }
      } finally { DeleteDC(dc); }
    }
    return done > 0 ? 0 : 1;
  }

  [MTAThread]
  static int Main(string[] a) {
    Console.OutputEncoding = new System.Text.UTF8Encoding(false);
    try {
      if (a.Length >= 1 && a[0] == "sessions") return Sessions();
      if (a.Length >= 1 && a[0] == "windows") return Windows();
      if (a.Length >= 2 && a[0] == "borderless") return Borderless(uint.Parse(a[1]));
      if (a.Length >= 2 && a[0] == "capture") return Capture(int.Parse(a[1]));
      if (a.Length >= 1 && a[0] == "rtss") return Rtss();
      if (a.Length >= 1 && a[0] == "type") return TypeChat();
      if (a.Length >= 2 && a[0] == "gamma") return Gamma(double.Parse(a[1], System.Globalization.CultureInfo.InvariantCulture));
      if (a.Length >= 1 && a[0] == "sleep") { SetSuspendState(false, false, false); return 0; } // Sleep (not hibernate)
    } catch (Exception e) { Console.Error.WriteLine("error " + e.Message); return 1; }
    Console.Error.WriteLine("usage: proccap sessions | capture <pid>");
    return 64;
  }

  static string DeviceName(IMMDevice d) {
    IPropertyStore ps; if (d.OpenPropertyStore(0, out ps) != 0) return "";
    var key = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 }; // PKEY_Device_FriendlyName
    IntPtr pv = Marshal.AllocHGlobal(24);
    try {
      for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
      if (ps.GetValue(ref key, pv) != 0) return "";
      string s = Marshal.ReadInt16(pv) == 31 ? Marshal.PtrToStringUni(Marshal.ReadIntPtr(pv, 8)) : ""; // VT_LPWSTR
      PropVariantClear(pv); return s ?? "";
    } finally { Marshal.FreeHGlobal(pv); }
  }

  static int Sessions() {
    var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCo();
    var seen = new HashSet<string>();
    for (int flow = 0; flow <= 1; flow++) { // 0 render (playing), 1 capture (recording)
      IMMDeviceCollection col; if (en.EnumAudioEndpoints(flow, 1, out col) != 0) continue;
      uint n; col.GetCount(out n);
      for (uint i = 0; i < n; i++) {
        IMMDevice dev; if (col.Item(i, out dev) != 0) continue;
        string devName = DeviceName(dev);
        Guid iid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"); object o;
        if (dev.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) continue;
        IAudioSessionEnumerator se; if (((IAudioSessionManager2)o).GetSessionEnumerator(out se) != 0) continue;
        int count; se.GetCount(out count);
        for (int k = 0; k < count; k++) {
          IAudioSessionControl2 s; if (se.GetSession(k, out s) != 0) continue;
          uint pid; int state; s.GetProcessId(out pid); s.GetState(out state);
          if (pid == 0 || state == 2) continue; // system sounds / expired
          string name = "";
          try { name = Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch { continue; }
          string line = pid + "\t" + (state == 1 ? "active" : "idle") + "\t" + (flow == 0 ? "play" : "record") + "\t" + name + "\t" + devName;
          if (seen.Add(line)) Console.WriteLine(line);
        }
      }
    }
    return 0;
  }

  // Has the program closed? Some games (anti-cheat, or run as administrator) refuse to let other programs ask them
  // directly ("Access is denied"), so this looks them up in the process list instead, which needs no permission.
  static bool Gone(int pid, string name) {
    try { return Process.GetProcessById(pid).ProcessName != name; } catch (ArgumentException) { return true; } catch { return false; }
  }
  static int Capture(int pid) {
    string name = Process.GetProcessById(pid).ProcessName;
    // AUDIOCLIENT_ACTIVATION_PARAMS { PROCESS_LOOPBACK, pid, INCLUDE_TARGET_PROCESS_TREE } inside a VT_BLOB PROPVARIANT
    IntPtr p = Marshal.AllocHGlobal(12);
    Marshal.WriteInt32(p, 0, 1); Marshal.WriteInt32(p, 4, pid); Marshal.WriteInt32(p, 8, 0);
    IntPtr pv = Marshal.AllocHGlobal(24);
    for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
    Marshal.WriteInt16(pv, 0, 65); Marshal.WriteInt32(pv, 8, 12); Marshal.WriteIntPtr(pv, 16, p);
    Guid iid = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    var h = new Handler(); IActivateAudioInterfaceAsyncOperation op;
    ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, pv, h, out op);
    if (!h.Done.WaitOne(5000)) { Console.Error.WriteLine("error activation timed out"); return 4; }
    if (h.Hr != 0) { Console.Error.WriteLine("error activation failed 0x" + h.Hr.ToString("X8")); return 4; }
    var ac = (IAudioClient)h.Client;
    IntPtr wf = Marshal.AllocHGlobal(18); // WAVEFORMATEX: 16 kHz stereo 16-bit PCM (Windows converts for us)
    Marshal.WriteInt16(wf, 0, 1); Marshal.WriteInt16(wf, 2, CH); Marshal.WriteInt32(wf, 4, RATE); Marshal.WriteInt32(wf, 8, RATE * CH * 2);
    Marshal.WriteInt16(wf, 12, CH * 2); Marshal.WriteInt16(wf, 14, 16); Marshal.WriteInt16(wf, 16, 0);
    const uint LOOPBACK = 0x00020000, AUTOCONVERT = 0x80000000, SRC_DEFAULT_QUALITY = 0x08000000;
    int hr = ac.Initialize(0, LOOPBACK | AUTOCONVERT | SRC_DEFAULT_QUALITY, 200 * 10000, 0, wf, IntPtr.Zero);
    if (hr != 0) { Console.Error.WriteLine("error initialize failed 0x" + hr.ToString("X8")); return 5; }
    Guid cIid = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"); object svc;
    hr = ac.GetService(ref cIid, out svc); if (hr != 0) { Console.Error.WriteLine("error capture service 0x" + hr.ToString("X8")); return 6; }
    var cc = (IAudioCaptureClient)svc;

    bool quit = false; // stop when My Toolbox closes our stdin (or dies)
    var watcher = new Thread(() => { try { Console.OpenStandardInput().Read(new byte[16], 0, 16); } catch { } quit = true; });
    watcher.IsBackground = true; watcher.Start();

    Stream outp = Console.OpenStandardOutput();
    byte[] buf = new byte[RATE * CH * 2];
    ac.Start();
    Console.Error.WriteLine("capturing " + pid);
    int exitCheck = 0;
    while (!quit) {
      Thread.Sleep(10);
      if (++exitCheck >= 50) { exitCheck = 0; if (Gone(pid, name)) { ac.Stop(); Console.Error.WriteLine("exited"); return 3; } }
      uint n;
      while (cc.GetNextPacketSize(out n) == 0 && n > 0) {
        IntPtr data; uint got, flags; ulong pos, qpc;
        if (cc.GetBuffer(out data, out got, out flags, out pos, out qpc) != 0) break;
        int bytes = (int)got * CH * 2;
        if (bytes > buf.Length) buf = new byte[bytes];
        if ((flags & 2) != 0) Array.Clear(buf, 0, bytes); else Marshal.Copy(data, buf, 0, bytes); // AUDCLNT_BUFFERFLAGS_SILENT
        cc.ReleaseBuffer(got);
        try { outp.Write(buf, 0, bytes); outp.Flush(); } catch { quit = true; break; }
      }
    }
    ac.Stop();
    return 0;
  }
}
