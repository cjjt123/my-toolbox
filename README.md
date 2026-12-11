# My Toolbox

Live captions and translation for games, in VR and on the desktop. My Toolbox listens to the other players, turns what they say into subtitles in your language, and can type your own speech into the game's chat, translated. Everything runs offline on your own PC: no account, no subscription, nothing sent to a server.

## Download

**[Download the latest version for Windows](../../releases/latest)**: get `My Toolbox Setup x.y.z.exe` from the release's Assets and run it.

- Windows 10 (version 2004 or newer) or Windows 11, 64-bit. SteamVR is optional.
- The installer isn't code-signed yet, so Windows SmartScreen may say "Windows protected your PC". Click **More info → Run anyway**.
- Speech and translation models download the first time they're needed (a few hundred MB each), then work offline.

## What it does

- **Subtitles of what others say.** It listens to the game's sound (only the game's, not your music or voice chat), writes down what people say and translates it. The captions can sit in your view in VR, on your wrist, pinned next to someone, or along the bottom of your desktop screen on top of the game.
- **Focus on who's in front of me.** When several people talk at once, it keeps mostly the voice of the person you're facing, using the game's stereo sound.
- **Your voice to the game's chat.** Speak and your words appear in the chatbox (games with an OSC chatbox, such as VRChat), or are typed into the chat of other games. Turn on translation and only the translation is sent.
- **Captions inside games.** In exclusive fullscreen through RivaTuner (RTSS) if you have it, or with a small caption add-on in games that have no anti-cheat. It checks for anti-cheat first and never touches a game that has it.
- **Game chat mods.** It adds a small BepInEx plugin to the Unity games on your PC by itself (never to games with anti-cheat), so what you say goes straight into the game's chat without opening the chat box, and you keep moving. Tested in R.E.P.O.; in other games it finds the chat in some, not all, and where it can't, your speech is typed in like before. For .NET games like Terraria it asks first, since Steam needs one launch option for them. There's also a Vintage Story mod.
- **Key binds** that work while the game has focus, and a **Stats** page (GPU, VRAM, temperatures, CPU and RAM, SteamVR frame timing) with plain-language hints.

## How it hears and translates

- **Speech recognition** runs on your CPU, using no video memory. NVIDIA Parakeet is used for English and 24 other European languages, plus Japanese. SenseVoice Small covers Chinese, Cantonese and Korean, and Whisper handles everything else.
- **Noticing when someone talks:** a voice detector (Silero VAD) picks out speech by its shape, so quiet or far-away players are heard and explosions aren't mistaken for talking.
- **Translation:** Firefox's offline translator (Mozilla Bergamot), about 0.3 s a line. Meta's M2M100 covers languages Bergamot doesn't have. Both run on your CPU.

## VRChat

My Toolbox uses only VRChat's official OSC API and SteamVR's overlay API. It doesn't mod VRChat, inject into it or read its memory. In VRChat, turn on Action Menu → Options → OSC → **Enabled**.

## Building from source

```
npm install
npm run vendor       # copies the speech runtime and downloads the bundled models (once)
npm start
npm run dist         # Windows installer + latest.yml for the in-app Update button
npm run dist:public  # the same installer without the private report link, for public downloads
npm run dist:linux   # AppImage (run on Linux)
```

`node tools/gen-openvr.mjs` regenerates the OpenVR function-table slots from `vendor/openvr/openvr_capi.h` after an SDK update. Ideas for later are in [docs/IDEAS.md](docs/IDEAS.md).

## Licence

My Toolbox is released under the [MIT licence](LICENSE). Copyright (c) 2026 cjjt123, InconsolableCellist and AeroScripts.

It is built on other people's open-source work, and those parts keep their own licences. They include OpenVR, sherpa-onnx, ONNX Runtime, Transformers.js, Bergamot, BepInEx, Electron, and models from NVIDIA, Alibaba, OpenAI, Mozilla, Meta and Silero. The full list and licence texts are in [build/licenses](build/licenses/THIRD-PARTY-NOTICES.txt). In the app, the **Open-source licences** button opens them.
