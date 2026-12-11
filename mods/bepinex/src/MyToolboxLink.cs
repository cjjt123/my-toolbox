// My Toolbox Link for BepInEx (Unity games): connects to My Toolbox on this PC (127.0.0.1 only) and puts each thing
// you say into the game's own chat through the game's code, so you keep moving while you talk.
// One source, two builds: BepInEx 5 for Mono Unity games, and (with -define:IL2CPP) BepInEx 6 for IL2CPP Unity games.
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
using System.Text.RegularExpressions;
using System.Threading;
using BepInEx;
using HarmonyLib;
using UnityEngine;
using UnityEngine.Events;
#if IL2CPP
using BepInEx.Unity.IL2CPP;
using Il2CppInterop.Runtime;
#endif

namespace MyToolboxLink
{
#if IL2CPP
    [BepInPlugin("mytoolbox.link", "My Toolbox Link", Link.Version)]
    public class Plugin : BasePlugin
    {
        public override void Load()
        {
            Link.Log = Log;
            Link.Adapter = new AnyUnityChat();
            AddComponent<Pump>(); // our own object that survives scene changes, ticking on Unity's main thread
            Link.Start("bepinex6-");
        }
    }
#else
    [BepInPlugin("mytoolbox.link", "My Toolbox Link", Link.Version)]
    public class Plugin : BaseUnityPlugin
    {
        void Awake()
        {
            Link.Log = Logger;
            Link.Adapter = Adapters.Find();
            // our own object that survives scene changes (some games destroy the BepInEx manager object)
            var go = new GameObject("MyToolboxLink");
            DontDestroyOnLoad(go);
            go.hideFlags = HideFlags.HideAndDontSave;
            go.AddComponent<Pump>();
            // and from the game's own update (its chat's), in case the game removes our object
            var tick = Link.Adapter.TickMethod;
            if (tick != null)
                try { new Harmony("mytoolbox.link").Patch(tick, postfix: new HarmonyMethod(typeof(Pump), nameof(Pump.Tick))); }
                catch (Exception e) { Logger.LogWarning("Couldn't hook the game's update: " + e.Message); }
            Link.Start("bepinex-");
        }
    }
#endif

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
    public class Pump : MonoBehaviour
    {
#if IL2CPP
        public Pump(IntPtr ptr) : base(ptr) { }
#endif
        static readonly Queue<string> pieces = new Queue<string>();
        static float next;
        static int lastFrame = -1;
        static float nextLook, lostAt = -1f;
        public void Update() => Tick();
        /// <summary>once a frame, on the main thread: hands the next line to the game</summary>
        public static void Tick()
        {
            if (Time.frameCount == lastFrame) return;
            lastFrame = Time.frameCount;
            if (Time.unscaledTime >= nextLook)
            {
                nextLook = Time.unscaledTime + 2f;
                bool ready = false;
                try { ready = Link.Adapter.Ready; } catch (Exception) { }
                if (ready) { lostAt = -1f; if (!Link.Ready) Link.Log.LogInfo("Found the game's chat"); Link.Ready = true; }
                else if (Link.Ready)
                {
                    if (lostAt < 0f) lostAt = Time.unscaledTime;
                    else if (Time.unscaledTime - lostAt > 10f) { Link.Ready = false; lostAt = -1f; Link.Drop(); Link.Log.LogInfo("The game's chat is gone for now"); }
                }
            }
            lock (Link.Inbox) while (Link.Inbox.Count > 0) foreach (var p in Link.Adapter.Pieces(Link.Inbox.Dequeue())) pieces.Enqueue(p);
            if (pieces.Count == 0 || Time.unscaledTime < next) return;
            try
            {
                if (!Link.Adapter.InGame) { pieces.Clear(); Link.Log.LogInfo("Not in a game right now, message skipped"); return; }
                string line = pieces.Dequeue();
                Link.Adapter.Send(line);
                Link.Log.LogInfo("Said it in chat (" + line.Length + " characters)");
                next = Time.unscaledTime + 1.2f; // one line at a time, so long messages come out in order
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

#if !IL2CPP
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
            return Link.Split(text, max);
        }
    }
#endif

    /// <summary>The game's own code, through reflection: works the same on Mono and on IL2CPP (where the game's classes
    /// are generated wrappers, their fields are properties, and objects are found by their IL2CPP type).</summary>
    static class G
    {
        /// <summary>the game's own assemblies (not Unity's, the runtime's or the mod loader's)</summary>
        public static IEnumerable<Assembly> Assemblies()
        {
#if IL2CPP
            // the generated wrappers load on first use: load them all from BepInEx/interop
            try { foreach (var f in Directory.GetFiles(Path.Combine(Paths.BepInExRootPath, "interop"), "*.dll")) if (Mine(Path.GetFileNameWithoutExtension(f))) try { Assembly.LoadFrom(f); } catch (Exception) { } }
            catch (Exception) { }
#endif
            return AppDomain.CurrentDomain.GetAssemblies().Where(a => Mine(a.GetName().Name));
        }
        static readonly string[] notGame = { "Unity", "System", "Mono", "Microsoft", "Il2Cpp", "BepInEx", "0Harmony", "Harmony", "MonoMod", "Newtonsoft", "Steamworks", "Facepunch", "MyToolboxLink", "mscorlib", "netstandard", "Cpp2IL", "LibCpp2IL", "AsmResolver", "Iced", "Disarm", "SemanticVersioning" };
        static bool Mine(string name) => !notGame.Any(n => name.StartsWith(n, StringComparison.OrdinalIgnoreCase));

        public static IEnumerable<Type> Types(Assembly a)
        {
            try { return a.GetTypes(); } catch (ReflectionTypeLoadException e) { return e.Types.Where(t => t != null); } catch (Exception) { return new Type[0]; }
        }

        /// <summary>every loaded object of this type (including hidden ones), as that type</summary>
        public static IEnumerable<UnityEngine.Object> All(Type t)
        {
#if IL2CPP
            Il2CppSystem.Type it; try { it = Il2CppType.From(t, false); } catch (Exception) { yield break; }
            if (it == null) yield break;
            foreach (var o in Resources.FindObjectsOfTypeAll(it))
                if (o != null) yield return (UnityEngine.Object)Activator.CreateInstance(t, o.Pointer);
#else
            foreach (var o in Resources.FindObjectsOfTypeAll(t)) yield return o;
#endif
        }

        /// <summary>a type and its bases up to Unity's MonoBehaviour</summary>
        public static IEnumerable<Type> Chain(Type t) { for (var b = t; b != null && b != typeof(MonoBehaviour) && b != typeof(object); b = b.BaseType) yield return b; }
        public static bool DerivesFrom(Type t, string name) { for (var b = t; b != null; b = b.BaseType) if (b.Name == name) return true; return false; }

        const BindingFlags Inst = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        /// <summary>the fields of a type (properties on IL2CPP) whose type passes the test</summary>
        public static IEnumerable<MemberInfo> Members(Type t, Func<Type, bool> ofType)
        {
            foreach (var b in Chain(t))
            {
                foreach (var f in b.GetFields(Inst)) if (ofType(f.FieldType)) yield return f;
                foreach (var p in b.GetProperties(Inst)) if (p.GetIndexParameters().Length == 0 && p.GetGetMethod(true) != null && ofType(p.PropertyType)) yield return p;
            }
        }
        public static object Value(MemberInfo m, object o) => m is FieldInfo f ? f.GetValue(o) : ((PropertyInfo)m).GetValue(o, null);

        /// <summary>a field or property by name (any visibility, any base), or null</summary>
        public static object Get(object o, string name)
        {
            for (var t = o.GetType(); t != null; t = t.BaseType)
            {
                var p = t.GetProperty(name, Inst); if (p != null && p.GetIndexParameters().Length == 0) return p.GetValue(o, null);
                var f = t.GetField(name, Inst); if (f != null) return f.GetValue(o);
            }
            return null;
        }
        public static void Set(object o, string name, object v) => o.GetType().GetProperty(name)?.SetValue(o, v, null);
    }

    /// <summary>Any other Unity game. Finds the game's chat and sends through the game's own code, in this order:
    /// 1. a "Chat" class of the game that holds a text box and has a Send/Submit method (what Enter runs);
    /// 2. a "send chat" network command on your own player (online games: CmdSendChatMessage, SendChatServerRpc…);
    /// 3. a box named "chat" (or inside something named "chat") whose "submitted" event the game listens to.
    /// The chat box is never opened or focused, so you keep moving. Never a console, command or cheat box.</summary>
    public class AnyUnityChat : IChatAdapter
    {
        // never sent to: a box (or anything it's inside, or the class holding it) with one of these in its name
        static readonly string[] never = { "console", "command", "cheat", "debug", "password", "search", "rename", "terminal" };
        // the game's send methods we'll call: Send, Submit, SendChat, SubmitChat, SendInput, SendChatMessage, OnSendText, PlayerEntersInput…
        static readonly Regex sendName = new Regex("^(On)?(Player)?(Send|Submit|Enters|Entered)(Chat)?(Input|Message|Text|Chat)?$", RegexOptions.IgnoreCase);
        readonly string game;
        List<KeyValuePair<Type, MemberInfo[]>> chatClasses;
        List<KeyValuePair<Type, MethodInfo>> netClasses;
        Component chatBox; UnityEngine.Object owner; MethodInfo ownerSend;
        UnityEngine.Object netOwner; MethodInfo netSend;

        public AnyUnityChat() { try { game = Application.productName; } catch (Exception) { } if (string.IsNullOrEmpty(game)) game = "a Unity game"; }
        public string Game => game;
        public MethodBase TickMethod => null;
        public bool Ready { get { Find(); return (chatBox != null && (ownerSend != null || HasEvent(chatBox))) || netSend != null; } }
        public bool InGame => chatBox != null || netSend != null;

        static bool Bad(string name) { name = name.ToLowerInvariant(); return never.Any(w => name.Contains(w)); }
        static bool IsBox(Type t) => G.DerivesFrom(t, "TMP_InputField") || (G.DerivesFrom(t, "InputField") && t.Namespace != null && t.Namespace.EndsWith("UnityEngine.UI"));
        static bool Usable(UnityEngine.Object o) { var c = o as Component; return c != null && c.gameObject.scene.IsValid(); } // prefabs and assets aren't in the game

        // the game's own classes with "Chat" in their name that hold a text box (looked up once)
        List<KeyValuePair<Type, MemberInfo[]>> ChatClasses()
        {
            if (chatClasses != null) return chatClasses;
            chatClasses = new List<KeyValuePair<Type, MemberInfo[]>>();
            foreach (var asm in G.Assemblies())
                foreach (var t in G.Types(asm))
                {
                    if (!t.Name.ToLowerInvariant().Contains("chat") || Bad(t.Name) || !typeof(MonoBehaviour).IsAssignableFrom(t) || IsBox(t)) continue;
                    var boxes = G.Members(t, IsBox).ToArray();
                    if (boxes.Length > 0) chatClasses.Add(new KeyValuePair<Type, MemberInfo[]>(t, boxes));
                }
            Link.Log.LogInfo("Chat classes: " + (chatClasses.Count == 0 ? "none" : string.Join(", ", chatClasses.Select(kv => kv.Key.Name + (SendMethod(kv.Key) is MethodInfo m ? "." + m.Name : "")))));
            return chatClasses;
        }

        // the game's network classes with a "send chat" command that takes the text (looked up once)
        static readonly Regex netName = new Regex("chat", RegexOptions.IgnoreCase);
        static readonly Regex netVerb = new Regex("send|message|say|submit", RegexOptions.IgnoreCase);
        List<KeyValuePair<Type, MethodInfo>> NetClasses()
        {
            if (netClasses != null) return netClasses;
            netClasses = new List<KeyValuePair<Type, MethodInfo>>();
            foreach (var asm in G.Assemblies())
                foreach (var t in G.Types(asm))
                {
                    if (t.IsAbstract || !G.DerivesFrom(t, "NetworkBehaviour")) continue;
                    foreach (var b in G.Chain(t))
                        foreach (var m in b.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                        {
                            string n = m.Name;
                            // a request to the server ("Cmd…" in Mirror, "…ServerRpc" in Netcode), never the generated
                            // code behind it or a message coming back
                            if (!(n.StartsWith("Cmd") || n.EndsWith("ServerRpc")) || n.Contains("UserCode") || n.Contains("__") || n.Contains("Receive") || n.Contains("Emote")) continue;
                            if (!netName.IsMatch(n) || !netVerb.IsMatch(n) || Bad(n)) continue;
                            var ps = m.GetParameters();
                            if (ps.Length != 1 || ps[0].ParameterType != typeof(string)) continue;
                            netClasses.Add(new KeyValuePair<Type, MethodInfo>(t, m));
                        }
                }
            Link.Log.LogInfo("Network chat commands: " + (netClasses.Count == 0 ? "none" : string.Join(", ", netClasses.Select(kv => kv.Key.Name + "." + kv.Value.Name))));
            return netClasses;
        }
        static readonly string[] mine = { "isLocalPlayer", "IsLocalPlayer", "isOwned", "IsOwner", "hasAuthority" };
        static bool IsMine(object o) { foreach (var n in mine) try { if (G.Get(o, n) is bool b && b) return true; } catch (Exception) { } return false; }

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
            foreach (var b in G.Chain(t))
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
                foreach (var o in G.All(kv.Key))
                {
                    if (!Usable(o)) continue;
                    var mb = (MonoBehaviour)o;
                    foreach (var f in kv.Value)
                    {
                        Component c; try { c = G.Value(f, mb) as Component; } catch (Exception) { continue; }
                        if (c == null || !c.gameObject.scene.IsValid() || Bad(c.name)) continue;
                        int s = (send != null ? 30 : 15) + (mb.isActiveAndEnabled ? 2 : 0) + (f.Name.ToLowerInvariant().Contains("input") ? 1 : 0);
                        if (s > bestScore) { best = c; bestOwner = mb; bestSend = send; bestScore = s; }
                    }
                }
            }
            // or a box named "chat"
            foreach (var t in BoxTypes())
                foreach (var o in G.All(t))
                {
                    if (!Usable(o)) continue;
                    var c = (Component)o;
                    int s = Score(c.transform);
                    if (s > 0 && c.gameObject.activeInHierarchy) s += 1;
                    if (s > bestScore) { best = c; bestOwner = null; bestSend = null; bestScore = s; }
                }
            chatBox = best; owner = bestOwner; ownerSend = bestSend;
            // a "send chat" command on your own player
            netOwner = null; netSend = null;
            foreach (var kv in NetClasses())
            {
                foreach (var o in G.All(kv.Key))
                    if (Usable(o) && ((Behaviour)o).isActiveAndEnabled && IsMine(o)) { netOwner = o; netSend = kv.Value; break; }
                if (netSend != null) break;
            }
        }

        // Unity UI's and TextMeshPro's text box types (found once)
        static Type[] boxTypes;
        static Type[] BoxTypes()
        {
            if (boxTypes != null) return boxTypes;
            var found = new List<Type>();
            foreach (var a in AppDomain.CurrentDomain.GetAssemblies())
            {
                string n = a.GetName().Name;
                if (!(n.Contains("TextMeshPro") || n == "UnityEngine.UI")) continue;
                foreach (var t in G.Types(a)) if ((t.Name == "TMP_InputField" || (t.Name == "InputField" && t.Namespace != null && t.Namespace.EndsWith("UnityEngine.UI")))) found.Add(t);
            }
            return boxTypes = found.ToArray();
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

        static UnityEventBase Event(Component f, string name)
        {
            try { return (G.Get(f, name) ?? G.Get(f, "m_" + char.ToUpper(name[0]) + name.Substring(1))) as UnityEventBase; }
            catch (Exception) { return null; }
        }

        static int Listeners(UnityEventBase e)
        {
            if (e == null) return 0;
            int n = e.GetPersistentEventCount();
            try { var calls = G.Get(e, "m_Calls"); if (calls != null && G.Get(calls, "Count") is int c) n += c; } catch (Exception) { }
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
            if (!InGame) Find();
            if (chatBox != null && ownerSend != null && owner != null) { Through(() => { int k = Kind(ownerSend); ownerSend.Invoke(owner, k == 0 ? new object[0] : new[] { k == 1 ? piece : Activator.CreateInstance(ownerSend.GetParameters()[0].ParameterType) }); }, piece); return; }
            if (netSend != null && netOwner != null) { netSend.Invoke(netOwner, new object[] { piece }); return; }
            if (chatBox == null) throw new Exception("no chat box");
            var ev = SendEvent(chatBox) ?? throw new Exception("the chat box has nothing that sends");
            Through(() => ev.GetType().GetMethod("Invoke", new[] { typeof(string) }).Invoke(ev, new object[] { piece }), piece);
        }

        // puts the text in the box, runs the game's send, and leaves the box as it was (never focused)
        void Through(Action send, string piece)
        {
            string old = G.Get(chatBox, "text") as string ?? "";
            G.Set(chatBox, "text", piece);
            send();
            if ((G.Get(chatBox, "text") as string) == piece) G.Set(chatBox, "text", old); // the game didn't clear it
            if (G.Get(chatBox, "isFocused") is bool f && f) chatBox.GetType().GetMethod("DeactivateInputField", Type.EmptyTypes)?.Invoke(chatBox, null);
        }

        public IEnumerable<string> Pieces(string text)
        {
            int max = 200;
            try { if (chatBox != null && G.Get(chatBox, "characterLimit") is int l && l > 0) max = Math.Max(10, l); } catch (Exception) { }
            return Link.Split(text, max);
        }
    }
}
