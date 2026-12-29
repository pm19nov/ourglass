# Name spotter

Answers one question for [Jarvis](../../docs/voice.md): how likely is it that this moment of speech begins with
"Jarvis"? A small program around [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT, see
[LICENSE-whisper.cpp](LICENSE-whisper.cpp)), kept running by `server/src/voice/name.ts`. The protocol is at the top of
[main.cpp](main.cpp).

The built programs are in `bin/`, so neither a Pi nor a contributor needs a compiler: `linux-arm64` (Raspberry Pi OS 12
or later, 64-bit; goes into every release) and `darwin-arm64` (development on a Mac). To rebuild them after a change:

```bash
curl -L https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.9.6.tar.gz | tar xz -C /tmp
python3 -m pip install ziglang==0.17.1
native/name-spotter/build.sh /tmp/whisper.cpp-1.9.6
```

On a Pi 4 one look takes about 0.6 to 0.8 seconds on three cores and the program holds about 105 MB. Most of that time is the
encoder, which is why it listens to 2.2 seconds at most (`AUDIO_CONTEXT`) instead of Whisper's 30.
