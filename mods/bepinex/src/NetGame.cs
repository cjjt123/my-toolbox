// The .NET-games part of My Toolbox Link (see MyToolboxLink.cs): the plugin for BepInEx 6 .NET (games built on XNA,
// FNA or MonoGame, like Terraria), and AnyNetChat, which finds such a game's "send chat" code.
#if NETGAME
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using BepInEx;
using BepInEx.NET.Common;
using HarmonyLib;

namespace MyToolboxLink
{
    [BepInPlugin("mytoolbox.link", "My Toolbox Link", Link.Version)]
    public class Plugin : BasePlugin
    {
        static int frames;
        public override void Load()
        {
            Link.Log = Log;
            Link.Adapter = new AnyNetChat();
            var clock = Stopwatch.StartNew();
            Pump.Now = () => (float)clock.Elapsed.TotalSeconds;
            Pump.Frame = () => frames;
            // hooking the game's update before the game has started breaks its startup (Terraria), so wait a little
            new System.Threading.Thread(() =>
            {
                for (int i = 0; i < 60 && !hooked; i++) { System.Threading.Thread.Sleep(i == 0 ? 15000 : 5000); Hook(); }
            }) { IsBackground = true, Name = "My Toolbox Link hook" }.Start();
            Link.Start("bepinex6net-");
        }

        // sends from the game's own update (XNA/FNA/MonoGame's Game.Update), on its main thread
        static bool hooked;
        static bool Hook()
        {
            foreach (var t in Net.GameTypes())
            {
                if (t.IsAbstract || !Net.DerivesFrom(t, "Microsoft.Xna.Framework.Game")) continue;
                var update = t.GetMethod("Update", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly);
                if (update == null) continue;
                try
                {
                    new Harmony("mytoolbox.link").Patch(update, postfix: new HarmonyMethod(typeof(Plugin), nameof(AfterUpdate)));
                    hooked = true;
                    Link.Log.LogInfo("Sending from " + t.Name + ".Update");
                    return true;
                }
                catch (Exception e) { Link.Log.LogWarning("Couldn't hook " + t.Name + ".Update: " + e.Message); }
            }
            return false;
        }
        static void AfterUpdate() { frames++; Pump.Tick(); }
    }

    static class Net
    {
        static readonly string[] notGame = { "System", "Microsoft", "Mono", "BepInEx", "0Harmony", "Harmony", "MonoMod", "Newtonsoft", "Steamworks", "Facepunch", "MyToolboxLink", "mscorlib", "netstandard", "FNA", "MonoGame", "SemanticVersioning", "ReLogic", "CsvHelper", "Ionic", "log4net", "NVorbis" };
        public static IEnumerable<Type> GameTypes()
        {
            foreach (var a in AppDomain.CurrentDomain.GetAssemblies())
            {
                string n = a.GetName().Name;
                if (notGame.Any(x => n.StartsWith(x, StringComparison.OrdinalIgnoreCase))) continue;
                Type[] types; try { types = a.GetTypes(); } catch (ReflectionTypeLoadException e) { types = e.Types.Where(t => t != null).ToArray(); } catch (Exception) { continue; }
                foreach (var t in types) yield return t;
            }
        }
        public static bool DerivesFrom(Type t, string fullName) { for (var b = t.BaseType; b != null; b = b.BaseType) if (b.FullName == fullName) return true; return false; }
    }

    /// <summary>A .NET game's "send chat" code: a static Send…/Submit… method with "Chat" or "Message" in its name, on one
    /// of the game's classes with "Chat" in its name, that takes the text (or a message object made from the text).
    /// Terraria: ChatHelper.SendChatMessageFromClient(new ChatMessage(text)). Never a console, command or cheat.</summary>
    public class AnyNetChat : IChatAdapter
    {
        static readonly string[] never = { "console", "command", "cheat", "debug", "server", "toclient", "broadcast", "receive", "display" };
        static readonly Regex sendName = new Regex("^(Send|Submit|Say)\\w*(Chat|Message)\\w*$", RegexOptions.IgnoreCase);
        MethodInfo send; Func<string, object> make; bool looked;
        readonly string game;

        public AnyNetChat()
        {
            try { game = System.IO.Path.GetFileNameWithoutExtension(Paths.ExecutablePath); } catch (Exception) { }
            if (string.IsNullOrEmpty(game)) game = "a .NET game";
        }
        public string Game => game;
        public MethodBase TickMethod => null;
        public bool Ready { get { Find(); return send != null; } }
        public bool InGame => send != null;

        static bool Bad(string name) { name = name.ToLowerInvariant(); return never.Any(w => name.Contains(w)); }

        void Find()
        {
            if (looked) return;
            looked = true;
            foreach (var t in Net.GameTypes())
            {
                if (!t.Name.ToLowerInvariant().Contains("chat") || Bad(t.Name)) continue;
                foreach (var m in t.GetMethods(BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                {
                    if (!sendName.IsMatch(m.Name) || Bad(m.Name) || m.ContainsGenericParameters) continue;
                    var ps = m.GetParameters();
                    if (ps.Length != 1) continue;
                    var pt = ps[0].ParameterType;
                    if (pt == typeof(string)) { send = m; make = s => s; }
                    else
                    {
                        // a message object made from the text, like Terraria's new ChatMessage(text)
                        var ctor = pt.IsClass ? pt.GetConstructor(new[] { typeof(string) }) : null;
                        if (ctor == null) continue;
                        send = m; make = s => ctor.Invoke(new object[] { s });
                    }
                    Link.Log.LogInfo("Found the game's chat: " + t.Name + "." + m.Name);
                    return;
                }
            }
            Link.Log.LogInfo("No chat found in this game");
        }

        public void Send(string piece)
        {
            Find();
            if (send == null) throw new Exception("no chat");
            send.Invoke(null, new[] { make(piece) });
        }

        public IEnumerable<string> Pieces(string text) => Link.Split(text, 200);
    }
}
#endif
