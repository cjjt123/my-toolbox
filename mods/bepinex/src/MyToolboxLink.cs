// My Toolbox Link for BepInEx (Unity games): connects to My Toolbox on this PC (127.0.0.1 only) and puts each thing
// you say into the game's own chat through the game's code, so you keep moving while you talk.
// One source, three builds: BepInEx 5 for Mono Unity games, BepInEx 6 for IL2CPP Unity games (-define:IL2CPP), and
// BepInEx 6 for .NET games such as Terraria (-define:NETGAME). This file is shared; Unity.cs is the Unity part and
// NetGame.cs the .NET-games part.
// A game can get its own adapter below that knows its chat function (R.E.P.O.); every other Unity game uses
// AnyUnityChat, which finds the game's chat and sends through the game's own send code without opening the chat box.
// Handshake: see src/main/gamelink.js in My Toolbox.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;

namespace MyToolboxLink
{

    /// <summary>The connection to My Toolbox, on its own thread.</summary>
    public static class Link
    {
        public const string Version = "1.2.0";
        public const int DefaultPort = 47621;
        // MYTOOLBOX_LINK_PORT: only for testing next to a running My Toolbox
        static int Port => int.TryParse(Environment.GetEnvironmentVariable("MYTOOLBOX_LINK_PORT"), out var p) && p > 0 ? p : DefaultPort;

        internal static readonly Queue<string> Inbox = new Queue<string>();
        internal static IChatAdapter Adapter;
        internal static BepInEx.Logging.ManualLogSource Log;
        static volatile TcpClient tcp;
        static string mod;
        /// <summary>the game has a chat to send into right now (set on the main thread by Pump); only then do we connect,
        /// so My Toolbox goes back to typing into games where there's no chat we can use</summary>
        internal static volatile bool Ready;
        internal static void Drop() { try { tcp?.Close(); } catch (Exception) { } }

        internal static void Start(string loader)
        {
            mod = loader + Version;
            new Thread(Loop) { IsBackground = true, Name = "My Toolbox Link" }.Start();
            Log.LogInfo("My Toolbox Link ready for " + Adapter.Game);
        }

        static void Loop()
        {
            int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
            while (true)
            {
                if (!Ready) { Thread.Sleep(1000); continue; }
                try
                {
                    using (var client = new TcpClient())
                    {
                        tcp = client;
                        client.Connect("127.0.0.1", Port);
                        using (var stream = client.GetStream())
                        {
                            var reader = new StreamReader(stream, new UTF8Encoding(false));
                            var writer = new StreamWriter(stream, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
                            writer.WriteLine("{\"hello\":\"mytoolbox-link\",\"v\":1,\"game\":" + Json.Quote(Adapter.Game) + ",\"mod\":" + Json.Quote(mod) + ",\"pid\":" + pid + "}");
                            string line;
                            while ((line = reader.ReadLine()) != null) Handle(line);
                        }
                    }
                }
                catch (Exception) { /* My Toolbox isn't running: try again shortly */ }
                tcp = null;
                Thread.Sleep(5000);
            }
        }

        static void Handle(string line)
        {
            try
            {
                if (Json.Has(line, "ok")) { Log.LogInfo("Connected to My Toolbox"); return; }
                var chat = Json.String(line, "chat");
                if (chat == null) return;
                string text = Clean(chat);
                if (text.Length > 0) { lock (Inbox) Inbox.Enqueue(text); Log.LogInfo("Got a message from My Toolbox (" + text.Length + " characters)"); }
            }
            catch (Exception) { /* not a message we understand */ }
        }

        /// <summary>Plain chat text only: no line breaks, and never a command (anything starting with / or .).</summary>
        public static string Clean(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            var sb = new StringBuilder(s.Length);
            foreach (char c in s) sb.Append(char.IsControl(c) ? ' ' : c);
            string t = sb.ToString().Trim().TrimStart('/', '.', ' ');
            return t.Length > 500 ? t.Substring(0, 500) : t;
        }

        public static IEnumerable<string> Split(string text, int max)
        {
            string cur = "";
            foreach (var w in text.Split(' '))
            {
                if (cur.Length > 0 && cur.Length + 1 + w.Length > max) { yield return cur; cur = w; }
                else cur = cur.Length > 0 ? cur + " " + w : w;
            }
            if (cur.Length > 0) yield return cur.Length > max ? cur.Substring(0, max) : cur;
        }
    }

    /// <summary>Just enough JSON for the handshake (one flat object per line).</summary>
    static class Json
    {
        public static string Quote(string s)
        {
            var sb = new StringBuilder("\"");
            foreach (char c in s ?? "")
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            return sb.Append('"').ToString();
        }
        static int After(string json, string key)
        {
            int i = json.IndexOf("\"" + key + "\"", StringComparison.Ordinal);
            if (i < 0) return -1;
            i = json.IndexOf(':', i + key.Length + 2);
            if (i < 0) return -1;
            i++; while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            return i;
        }
        public static bool Has(string json, string key) => After(json, key) >= 0;
        /// <summary>the string value of key, or null</summary>
        public static string String(string json, string key)
        {
            int i = After(json, key);
            if (i < 0 || i >= json.Length || json[i] != '"') return null;
            var sb = new StringBuilder();
            for (i++; i < json.Length; i++)
            {
                char c = json[i];
                if (c == '"') return sb.ToString();
                if (c != '\\') { sb.Append(c); continue; }
                if (++i >= json.Length) break;
                c = json[i];
                switch (c)
                {
                    case 'n': sb.Append('\n'); break;
                    case 't': sb.Append('\t'); break;
                    case 'r': sb.Append('\r'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'u': if (i + 4 < json.Length) { sb.Append((char)Convert.ToInt32(json.Substring(i + 1, 4), 16)); i += 4; } break;
                    default: sb.Append(c); break;
                }
            }
            return null;
        }
    }

    /// <summary>Hands queued messages to the game on Unity's main thread.</summary>
    public static class Pump
    {
        /// <summary>the game's clock (seconds) and frame number, set by the Unity or .NET host</summary>
        public static Func<float> Now;
        public static Func<int> Frame;
        static readonly Queue<string> pieces = new Queue<string>();
        static float next;
        static int lastFrame = -1;
        static float nextLook, lostAt = -1f;
        /// <summary>once a frame, on the main thread: hands the next line to the game</summary>
        public static void Tick()
        {
            if (Frame() == lastFrame) return;
            lastFrame = Frame();
            if (Now() >= nextLook)
            {
                nextLook = Now() + 2f;
                bool ready = false;
                try { ready = Link.Adapter.Ready; } catch (Exception) { }
                if (ready) { lostAt = -1f; if (!Link.Ready) Link.Log.LogInfo("Found the game's chat"); Link.Ready = true; }
                else if (Link.Ready)
                {
                    if (lostAt < 0f) lostAt = Now();
                    else if (Now() - lostAt > 10f) { Link.Ready = false; lostAt = -1f; Link.Drop(); Link.Log.LogInfo("The game's chat is gone for now"); }
                }
            }
            lock (Link.Inbox) while (Link.Inbox.Count > 0) foreach (var p in Link.Adapter.Pieces(Link.Inbox.Dequeue())) pieces.Enqueue(p);
            if (pieces.Count == 0 || Now() < next) return;
            try
            {
                if (!Link.Adapter.InGame) { pieces.Clear(); Link.Log.LogInfo("Not in a game right now, message skipped"); return; }
                string line = pieces.Dequeue();
                Link.Adapter.Send(line);
                Link.Log.LogInfo("Said it in chat (" + line.Length + " characters)");
                next = Now() + 1.2f; // one line at a time, so long messages come out in order
            }
            catch (Exception e) { pieces.Clear(); Link.Log.LogWarning("Couldn't send to chat: " + (e.InnerException ?? e).Message); }
        }
    }


    public interface IChatAdapter
    {
        string Game { get; }
        /// <summary>there's a chat to send into (checked every 2 s on the main thread)</summary>
        bool Ready { get; }
        /// <summary>false in menus, where there's no chat to say it in</summary>
        bool InGame { get; }
        /// <summary>a method the game runs every frame while you're in a game (we run our sending after it)</summary>
        MethodBase TickMethod { get; }
        /// <summary>the message cut to the game's chat length</summary>
        IEnumerable<string> Pieces(string text);
        void Send(string piece);
    }

}
