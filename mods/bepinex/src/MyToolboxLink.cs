// My Toolbox Link for BepInEx (Unity games): connects to My Toolbox on this PC (127.0.0.1 only) and puts each thing
// you say into the game's own chat through the game's code, so you keep moving while you talk.
// One plugin for many games: a game can get its own adapter below that knows its chat function; every other Unity game
// uses AnyUnityChat, which finds the game's chat box and sends through it without opening it.
// Handshake: see src/main/gamelink.js in My Toolbox.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using BepInEx;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.Events;

namespace MyToolboxLink
{
    [BepInPlugin("mytoolbox.link", "My Toolbox Link", Version)]
    public class Plugin : BaseUnityPlugin
    {
        public const string Version = "1.1.0";
        public const int DefaultPort = 47621;
        // MYTOOLBOX_LINK_PORT: only for testing next to a running My Toolbox
        static int Port => int.TryParse(Environment.GetEnvironmentVariable("MYTOOLBOX_LINK_PORT"), out var p) && p > 0 ? p : DefaultPort;

        internal static readonly Queue<string> Inbox = new Queue<string>();
        internal static IChatAdapter Adapter;
        internal static BepInEx.Logging.ManualLogSource Log;
        volatile bool running;
        static volatile TcpClient tcp;
        /// <summary>the game has a chat to send into right now (set on the main thread by Pump); only then do we connect,
        /// so My Toolbox goes back to typing into games where there's no chat box we can use</summary>
        internal static volatile bool Ready;
        internal static void Drop() { try { tcp?.Close(); } catch (Exception) { } }

        void Awake()
        {
            Log = Logger;
            Adapter = Adapters.Find();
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
        static float nextLook, lostAt = -1f;
        void Update() => Tick();
        /// <summary>once a frame, on the main thread: hands the next line to the game</summary>
        public static void Tick()
        {
            if (Time.frameCount == lastFrame) return;
            lastFrame = Time.frameCount;
            if (Time.unscaledTime >= nextLook)
            {
                nextLook = Time.unscaledTime + 2f;
                bool ready = false;
                try { ready = Plugin.Adapter.Ready; } catch (Exception) { }
                if (ready) { lostAt = -1f; if (!Plugin.Ready) Plugin.Log.LogInfo("Found the game's chat"); Plugin.Ready = true; }
                else if (Plugin.Ready)
                {
                    if (lostAt < 0f) lostAt = Time.unscaledTime;
                    else if (Time.unscaledTime - lostAt > 10f) { Plugin.Ready = false; lostAt = -1f; Plugin.Drop(); Plugin.Log.LogInfo("The game's chat is gone for now"); }
                }
            }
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

    public static class Adapters
    {
        public static IChatAdapter Find()
        {
            if (AccessTools.TypeByName("ChatManager") != null && AccessTools.Method(AccessTools.TypeByName("PlayerAvatar"), "ChatMessageSend") != null) return new Repo();
            return new AnyUnityChat();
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
        public bool Ready => true;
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

    /// <summary>Any other Unity game: finds the game's chat box (a Unity UI or TextMeshPro text field that a "Chat" class
    /// of the game holds, or that's named "chat" or sits inside something named "chat") and does what pressing Enter
    /// does: puts your text in it and runs the game's own send code (that chat class's Send/Submit method, or the box's
    /// "submitted" event). The box is never opened or focused, so you keep moving. Never a console, command or cheat box.</summary>
    public class AnyUnityChat : IChatAdapter
    {
        static readonly Type[] fieldTypes = new[] { AccessTools.TypeByName("TMPro.TMP_InputField"), AccessTools.TypeByName("UnityEngine.UI.InputField") }
            .Where(t => t != null).ToArray();
        // never sent to: a box (or anything it's inside, or the class holding it) with one of these in its name
        static readonly string[] never = { "console", "command", "cheat", "debug", "password", "search", "rename", "terminal" };
        // the game's send methods we'll call: Send, Submit, SendChat, SubmitChat, SendInput, SendChatMessage, OnSendText, PlayerEntersInput…
        static readonly System.Text.RegularExpressions.Regex sendName =
            new System.Text.RegularExpressions.Regex("^(On)?(Player)?(Send|Submit|Enters|Entered)(Chat)?(Input|Message|Text|Chat)?$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        readonly string game = Application.productName;
        List<KeyValuePair<Type, FieldInfo[]>> chatClasses;
        Component chatBox; UnityEngine.Object owner; MethodInfo ownerSend;

        public string Game => game;
        public MethodBase TickMethod => null;
        public bool Ready { get { Find(); return chatBox != null && (ownerSend != null || HasEvent(chatBox)); } }
        public bool InGame => chatBox != null;

        static bool Bad(string name) { name = name.ToLowerInvariant(); return never.Any(w => name.Contains(w)); }
        static bool IsBox(Type t) => fieldTypes.Any(ft => ft.IsAssignableFrom(t));

        // the game's own classes with "Chat" in their name that hold a text box (looked up once)
        List<KeyValuePair<Type, FieldInfo[]>> ChatClasses()
        {
            if (chatClasses != null) return chatClasses;
            chatClasses = new List<KeyValuePair<Type, FieldInfo[]>>();
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                string an = asm.GetName().Name;
                if (an.StartsWith("Unity") || an.StartsWith("System") || an.StartsWith("Mono") || an.StartsWith("BepInEx") || an.Contains("Harmony") || an == "mscorlib" || an == "netstandard" || an == "MyToolboxLink") continue;
                Type[] types; try { types = asm.GetTypes(); } catch (ReflectionTypeLoadException e) { types = e.Types; } catch (Exception) { continue; }
                foreach (var t in types)
                {
                    if (t == null || !t.Name.ToLowerInvariant().Contains("chat") || Bad(t.Name) || !typeof(MonoBehaviour).IsAssignableFrom(t)) continue;
                    var fields = new List<FieldInfo>();
                    for (var b = t; b != null && b != typeof(MonoBehaviour); b = b.BaseType)
                        foreach (var f in b.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                            if (IsBox(f.FieldType)) fields.Add(f);
                    if (fields.Count > 0) chatClasses.Add(new KeyValuePair<Type, FieldInfo[]>(t, fields.ToArray()));
                }
            }
            return chatClasses;
        }

        // what a send method takes: 0 nothing (it reads the box, like Enter), 1 the text, 2 a key/button event we pass
        // empty; -1 anything else
        static int Kind(MethodInfo m)
        {
            var ps = m.GetParameters();
            if (ps.Length == 0) return 0;
            if (ps.Length > 1 || ps[0].ParameterType.IsByRef) return -1;
            return ps[0].ParameterType == typeof(string) ? 1 : ps[0].ParameterType.IsValueType ? 2 : -1;
        }

        // the game's send method on its chat class (or a base class of the game's)
        static MethodInfo SendMethod(Type t)
        {
            MethodInfo best = null;
            for (var b = t; b != null && b != typeof(MonoBehaviour); b = b.BaseType)
                foreach (var m in b.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                {
                    if (!sendName.IsMatch(m.Name) || m.IsAbstract || m.ContainsGenericParameters) continue;
                    int k = Kind(m);
                    if (k >= 0 && (best == null || k < Kind(best))) best = m;
                }
            return best;
        }

        void Find()
        {
            Component best = null; UnityEngine.Object bestOwner = null; MethodInfo bestSend = null; int bestScore = 0;
            // a box held by the game's chat class
            foreach (var kv in ChatClasses())
            {
                var send = SendMethod(kv.Key);
                foreach (var o in Resources.FindObjectsOfTypeAll(kv.Key))
                {
                    var mb = o as MonoBehaviour;
                    if (mb == null || !mb.gameObject.scene.IsValid()) continue; // prefabs and assets, not in the game
                    foreach (var f in kv.Value)
                    {
                        var c = f.GetValue(mb) as Component;
                        if (c == null || !c.gameObject.scene.IsValid() || Bad(c.name)) continue;
                        int s = (send != null ? 30 : 15) + (mb.isActiveAndEnabled ? 2 : 0) + (f.Name.ToLowerInvariant().Contains("input") ? 1 : 0);
                        if (s > bestScore) { best = c; bestOwner = mb; bestSend = send; bestScore = s; }
                    }
                }
            }
            // or a box named "chat"
            foreach (var t in fieldTypes)
                foreach (var o in Resources.FindObjectsOfTypeAll(t))
                {
                    var c = o as Component;
                    if (c == null || !c.gameObject.scene.IsValid()) continue;
                    int s = Score(c.transform);
                    if (s > 0 && c.gameObject.activeInHierarchy) s += 1;
                    if (s > bestScore) { best = c; bestOwner = null; bestSend = null; bestScore = s; }
                }
            chatBox = best; owner = bestOwner; ownerSend = bestSend;
        }

        // "chat" in its own name scores highest, in a parent less the further up; a "never" word rules it out
        static int Score(Transform t)
        {
            int score = 0;
            for (int depth = 0; t != null && depth < 5; depth++, t = t.parent)
            {
                if (Bad(t.name)) return 0;
                if (score == 0 && t.name.ToLowerInvariant().Contains("chat")) score = 20 - depth * 3;
            }
            return score;
        }

        static UnityEventBase Event(Component f, string name) =>
            (f.GetType().GetProperty(name)?.GetValue(f, null) ?? AccessTools.Field(f.GetType(), "m_" + char.ToUpper(name[0]) + name.Substring(1))?.GetValue(f)) as UnityEventBase;

        static int Listeners(UnityEventBase e)
        {
            if (e == null) return 0;
            int n = e.GetPersistentEventCount();
            try { n += Traverse.Create(e).Field("m_Calls").Property("Count").GetValue<int>(); } catch (Exception) { }
            return n;
        }

        // the box's event the game sends from: "submit" (Enter) if anything listens to it, otherwise "end edit"
        static UnityEventBase SendEvent(Component f)
        {
            var submit = Event(f, "onSubmit");
            if (Listeners(submit) > 0) return submit;
            var end = Event(f, "onEndEdit");
            return Listeners(end) > 0 ? end : null;
        }
        static bool HasEvent(Component f) { try { return SendEvent(f) != null; } catch (Exception) { return false; } }

        public void Send(string piece)
        {
            if (chatBox == null) Find();
            if (chatBox == null) throw new Exception("no chat box");
            var text = chatBox.GetType().GetProperty("text");
            string old = text.GetValue(chatBox, null) as string ?? "";
            text.SetValue(chatBox, piece, null);
            if (ownerSend != null && owner != null)
            {
                int k = Kind(ownerSend);
                ownerSend.Invoke(owner, k == 0 ? new object[0] : new[] { k == 1 ? piece : Activator.CreateInstance(ownerSend.GetParameters()[0].ParameterType) });
            }
            else
            {
                var ev = SendEvent(chatBox) ?? throw new Exception("the chat box has nothing that sends");
                ev.GetType().GetMethod("Invoke", new[] { typeof(string) }).Invoke(ev, new object[] { piece });
            }
            if ((text.GetValue(chatBox, null) as string) == piece) text.SetValue(chatBox, old, null); // the game didn't clear it
            // never leave the box focused (that's what stops your movement)
            if (chatBox.GetType().GetProperty("isFocused")?.GetValue(chatBox, null) is bool f && f)
                chatBox.GetType().GetMethod("DeactivateInputField", Type.EmptyTypes)?.Invoke(chatBox, null);
        }

        public IEnumerable<string> Pieces(string text)
        {
            int max = 200;
            try { var lim = chatBox?.GetType().GetProperty("characterLimit")?.GetValue(chatBox, null); if (lim is int l && l > 0) max = Math.Max(10, l); } catch (Exception) { }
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
