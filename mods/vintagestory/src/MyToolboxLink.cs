// My Toolbox Link: a client-side Vintage Story mod. It connects to My Toolbox on this PC (127.0.0.1 only) and
// puts each thing you say into the chat, as if you typed it, through the game's own modding API.
// No key presses, so it works while the game is in the background or you're in VR, and on any server
// (the server doesn't need the mod). Handshake: see src/main/gamelink.js in My Toolbox.
using System;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using Vintagestory.API.Client;
using Vintagestory.API.Common;

namespace MyToolboxLink
{
    public class MyToolboxLinkSystem : ModSystem
    {
        public const int Port = 47621;
        public const string Version = "1.0.0";

        ICoreClientAPI capi;
        Thread thread;
        volatile bool running;
        volatile TcpClient tcp;

        public override bool ShouldLoad(EnumAppSide forSide) => forSide == EnumAppSide.Client;

        public override void StartClientSide(ICoreClientAPI api)
        {
            capi = api;
            running = true;
            thread = new Thread(Loop) { IsBackground = true, Name = "My Toolbox Link" };
            thread.Start();
        }

        void Loop()
        {
            while (running)
            {
                try
                {
                    using var client = new TcpClient();
                    tcp = client;
                    client.Connect("127.0.0.1", Port);
                    using var stream = client.GetStream();
                    var reader = new StreamReader(stream, new UTF8Encoding(false));
                    var writer = new StreamWriter(stream, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
                    writer.WriteLine("{\"hello\":\"mytoolbox-link\",\"v\":1,\"game\":\"Vintage Story\",\"mod\":\"" + Version + "\",\"pid\":" + Environment.ProcessId + "}");
                    string line;
                    while (running && (line = reader.ReadLine()) != null) Handle(line);
                }
                catch (Exception) { /* My Toolbox isn't running (or closed): try again shortly */ }
                tcp = null;
                for (int i = 0; i < 50 && running; i++) Thread.Sleep(100); // every 5 s
            }
        }

        void Handle(string line)
        {
            try
            {
                using var doc = JsonDocument.Parse(line);
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object) return;
                if (root.TryGetProperty("ok", out _)) { capi.Logger.Notification("[My Toolbox Link] Connected to My Toolbox"); return; }
                if (root.TryGetProperty("chat", out var chat) && chat.ValueKind == JsonValueKind.String)
                {
                    string text = Clean(chat.GetString());
                    if (text.Length > 0) capi.Event.EnqueueMainThreadTask(() => capi.SendChatMessage(text), "mytoolboxlink");
                }
            }
            catch (Exception) { /* not a message we understand: ignored */ }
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

        public override void Dispose()
        {
            running = false;
            try { tcp?.Close(); } catch (Exception) { }
        }
    }
}
