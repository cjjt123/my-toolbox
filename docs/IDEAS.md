# Ideas for later

Things we can't or shouldn't do yet, and improvements to come back to.

## If we ever get big

- **Captions inside the game picture, even in exclusive fullscreen.** It needs code injected into the game, which VRChat's anti-cheat (Easy Anti-Cheat) blocks and VRChat's Terms of Service forbid. Only possible as an overlay the anti-cheat vendor and the game approve, as Steam's and NVIDIA's are. Needs a company, code signing and a relationship with VRChat / Epic.
- **Captions above each speaker's head.** VRChat doesn't give outside apps other players' positions or separate voice streams. Possible only if VRChat adds that to its official OSC/OSCQuery API: ask them, with enough users behind the request.
- **Code-signing certificate.** Stops Windows SmartScreen's "unknown publisher" warning on the installer, and makes the app look trustworthy to anti-cheat and antivirus.
- **Official VRChat listing / partnership** (their creator and tool pages), and an Oculus/Steam store page.

## Optimizations

- **A Korean speech model** (sherpa-onnx has a zipformer trained on KsponSpeech): SenseVoice puts stray spaces inside Korean words.
- **Two voices at once**: the language detector can pick the other (or louder) speaker's language. Separating voices first, or detecting per word, would fix it.
- **Smaller RAM use**: each Parakeet model holds about 1 GB of RAM while loaded; an fp16 or smaller build, or sharing one process for both, could cut it.
- **One GPU device for everything**: Whisper's WebGPU and the overlay textures share one D3D11 device to cut VRAM overhead (Whisper's runtime overhead is most of its 0.8 GB).
- **Translation cache** for repeated phrases ("hi", "how are you"), which are most of VRChat chat.
- **Lower the caption bar's redraw rate** when nothing changes (it's already idle when empty).
- **Desktop FPS on the Stats page** through Windows' frame-presentation events (what PresentMon reads, MIT-licensed). It needs admin rights or the "Performance Log Users" group, so it would be an opt-in.

## Quality of life

- **Push-to-talk key.** Electron's global shortcuts only see key presses, not releases, so it needs a low-level keyboard hook (a native module such as uiohook-napi). That reads keys system-wide, so it must be clearly opt-in.
- **SteamVR controller binds** (an action manifest) next to the keyboard binds, so you can mute from your controller.
- **Telling speakers apart without game data**: a small voice-fingerprint model (speaker diarization) on the mixed game audio could label lines "Speaker 1 / 2", VRChat-safe.
- **Chatbox messages longer than 144 characters** split into parts with a short pause, and VRChat's rate limit handled.
- **Caption history** you can scroll back through in VR.
- **A draggable desktop caption bar**, and a choice of monitor.
- **Caption themes**: font, size and background opacity.
- **A word filter** for captions and the chatbox.
- **Per-game profiles**: different settings when a different game is running (the Stats page already detects the game).
