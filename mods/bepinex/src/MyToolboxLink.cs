// My Toolbox Link for BepInEx (Unity games): connects to My Toolbox on this PC (127.0.0.1 only) and puts each thing
// you say into the game's own chat through the game's code, so you keep moving while you talk.
// One plugin for many games: each game gets a small adapter below that knows its chat function.
// Handshake: see src/main/gamelink.js in My Toolbox.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using BepInEx;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace MyToolboxLink
{
    [BepInPlugin("mytoolbox.link", "My Toolbox Link", Version)]
    public class Plugin : BaseUnityPlugin
    {
        public const string Version = "1.0.1";
        public const int Port = 47621;

        internal static readonly Queue<string> Inbox = new Queue<string>();
        internal static IChatAdapter Adapter;
        internal static BepInEx.Logging.ManualLogSource Log;
        volatile bool running;
        volatile TcpClient tcp;

        void Awake()
        {
            Log = Logger;
            Adapter = Adapters.Find();
            if (Adapter == null) { Logger.LogWarning("My Toolbox Link doesn't know this game's chat yet: " + Application.productName); return; }
            // our own object that survives scene changes (some games destroy the BepInEx manager object)
            var go = new GameObject("MyToolboxLink");
            DontDestroyOnLoad(go);
            go.hideFlags = HideFlags.HideAndDontSave;
            go.AddComponent<Pump>();
            // and from the game's own update (its chat's), in case the game removes our object
            var tick = Adapter.TickMethod;
            if (tick != null)
                try { new Harmony("mytoolbox.link").Patch(tick, postfix: new HarmonyMethod(typeof(Pump), nameof(Pump.Tick))); }
                catch (Exception e) { Logger.LogWarning("Couldn't hook the game's update: " + e.Message); }
            running = true;
            new Thread(Loop) { IsBackground = true, Name = "My Toolbox Link" }.Start();
            Logger.LogInfo("My Toolbox Link ready for " + Adapter.Game);
        }

        void OnDestroy() { /* the pump and connection keep going: they live on their own object/thread */ }

        void Loop()
        {
            int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
            while (running)
            {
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
                            var hello = new JObject { ["hello"] = "mytoolbox-link", ["v"] = 1, ["game"] = Adapter.Game, ["mod"] = "bepinex-" + Version, ["pid"] = pid };
                            writer.WriteLine(hello.ToString(Newtonsoft.Json.Formatting.None));
                            string line;
                            while (running && (line = reader.ReadLine()) != null) Handle(line);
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
                var o = JObject.Parse(line);
                if (o["ok"] != null) { Log.LogInfo("Connected to My Toolbox"); return; }
                var chat = o["chat"];
                if (chat != null && chat.Type == JTokenType.String)
                {
                    string text = Clean((string)chat);
                    if (text.Length > 0) { lock (Inbox) Inbox.Enqueue(text); Log.LogInfo("Got a message from My Toolbox (" + text.Length + " characters)"); }
                }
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
    }

    /// <summary>Hands queued messages to the game on Unity's main thread.</summary>
    public class Pump : MonoBehaviour
    {
        static readonly Queue<string> pieces = new Queue<string>();
        static float next;
        static int lastFrame = -1;
        void Update() => Tick();
        /// <summary>once a frame, on the main thread: hands the next line to the game</summary>
        public static void Tick()
        {
            if (Time.frameCount == lastFrame) return;
            lastFrame = Time.frameCount;
            lock (Plugin.Inbox) while (Plugin.Inbox.Count > 0) foreach (var p in Plugin.Adapter.Pieces(Plugin.Inbox.Dequeue())) pieces.Enqueue(p);
            if (pieces.Count == 0 || Time.unscaledTime < next) return;
            try
            {
                if (!Plugin.Adapter.InGame) { pieces.Clear(); Plugin.Log.LogInfo("Not in a game right now, message skipped"); return; }
                string line = pieces.Dequeue();
                Plugin.Adapter.Send(line);
                Plugin.Log.LogInfo("Said it in chat (" + line.Length + " characters)");
                next = Time.unscaledTime + 1.2f; // one line at a time, so long messages come out in order
            }
            catch (Exception e) { pieces.Clear(); Plugin.Log.LogWarning("Couldn't send to chat: " + (e.InnerException ?? e).Message); }
        }
    }

    public interface IChatAdapter
    {
        string Game { get; }
        /// <summary>false in menus, where there's no chat to say it in</summary>
        bool InGame { get; }
        /// <summary>a method the game runs every frame while you're in a game (we run our sending after it)</summary>
        MethodBase TickMethod { get; }
        /// <summary>the message cut to the game's chat length</summary>
        IEnumerable<string> Pieces(string text);
        void Send(string piece);
    }

    public static class Adapters
    {
        public static IChatAdapter Find()
        {
            if (AccessTools.TypeByName("ChatManager") != null && AccessTools.Method(AccessTools.TypeByName("PlayerAvatar"), "ChatMessageSend") != null) return new Repo();
            return null;
        }
    }

    /// <summary>R.E.P.O.: your player avatar's ChatMessageSend(text, locale) — the same call the chat box makes when you
    /// press Enter, so your character says it out loud and everyone sees it.</summary>
    public class Repo : IChatAdapter
    {
        static readonly Type chatType = AccessTools.TypeByName("ChatManager");
        readonly FieldInfo instance = AccessTools.Field(chatType, "instance");
        readonly FieldInfo avatarField = AccessTools.Field(chatType, "playerAvatar");
        readonly FieldInfo maxLen = AccessTools.Field(chatType, "chatMessageMaxLength");
        readonly MethodInfo say = AccessTools.Method(AccessTools.TypeByName("PlayerAvatar"), "ChatMessageSend");
        object Avatar { get { var cm = instance?.GetValue(null) as UnityEngine.Object; if (cm == null) return null; var a = avatarField?.GetValue(cm) as UnityEngine.Object; return a == null ? null : a; } }
        public string Game => "R.E.P.O.";
        public MethodBase TickMethod => AccessTools.Method(chatType, "Update");
        public bool InGame => Avatar != null;
        public void Send(string piece)
        {
            var args = say.GetParameters().Length == 2 ? new object[] { piece, null } : new object[] { piece };
            say.Invoke(Avatar, args);
        }
        public IEnumerable<string> Pieces(string text)
        {
            int max = 50;
            try { var cm = instance?.GetValue(null); if (cm != null && maxLen != null) max = Math.Max(10, Convert.ToInt32(maxLen.GetValue(cm))); } catch (Exception) { }
            return Split(text, max);
        }
        static IEnumerable<string> Split(string text, int max)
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
}
