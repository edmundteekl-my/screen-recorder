# Screen Recorder

> A portable Windows screen recorder. No install, no login, no telemetry — just open it and record.
> Full-screen or single-window capture · system audio loopback + mic mixing · live preview · filename templates · auto MP4 conversion.

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?logo=windows)](https://www.microsoft.com/windows)
[![Electron](https://img.shields.io/badge/Electron-32-47848F?logo=electron)](https://www.electronjs.org/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

![UI](docs/screenshot.png)

*[中文说明见 README.md](README.md)*

## Why this one

Most recorders sit at one of two extremes: OBS-class power with a steep learning curve, or system tools that are easy but limited (Xbox Game Bar is single-window and capped at 4 hours; some built-in recorders cannot pick an audio source). This project does one job and does it properly:

| Capability | Detail |
| --- | --- |
| **Portable** | The packaged output is a single folder — copy it to any Windows machine and double-click. No installer, no registry, no service. |
| **Live preview before recording** | See the actual pixels before you hit start, so you never discover after a 40-minute session that you captured the wrong window. |
| **System audio + mic** | WASAPI loopback for system sound, mixed with the microphone inside an `AudioContext`. No virtual audio cable needed. |
| **Auto MP4** | Recording is streamed to WebM (constant memory), then transcoded to H.264/AAC MP4 with ffmpeg once stopped. |
| **Filename templates** | Name files with `{date}{time}{source}` placeholders instead of `untitled(3).webm`. |
| **No telemetry** | No uploads, no analytics, no network calls. Works offline. |

## Quick start

**Option 1 — download and run.** Grab `ScreenRecorder-<version>-win-x64.zip` from [Releases](../../releases), unzip, double-click `ScreenRecorder.exe`. Output lands in `output\` next to the exe.

> The binary is not code-signed, so SmartScreen may warn about an unknown publisher. Choose "More info" → "Run anyway".

**Option 2 — from source** (Node.js 18+):

```powershell
git clone https://github.com/<your-name>/screen-recorder.git
cd screen-recorder
npm install
npm start
```

**Option 3 — build the portable folder:** `npm run pack` → `build\ScreenRecorder\ScreenRecorder.exe`.

## Usage

1. Pick a source in the left column — "Entire screen", or a thumbnail under "Windows".
2. The preview pane shows the live picture (~12 fps lightweight stream, it does not affect recording quality).
3. Adjust frame rate, bitrate, audio mode (system / mic / mix / mute), countdown, minimize-on-record.
4. Write a filename template; the resolved filename is shown underneath in real time.
5. Start with the button or `Ctrl+Shift+F9`. `Esc` cancels the countdown.
6. Stop with the same shortcut or the button. If auto-convert is on, the MP4 is produced in the background.

### Filename placeholders

Default template: `rec_{date}_{time}` → `rec_20261230_135013.mp4`.

| Placeholder | Meaning | Example |
| --- | --- | --- |
| `{date}` / `{time}` / `{datetime}` | date / time / both | `20261230` / `135013` / `20261230_135013` |
| `{yyyy}` `{yy}` `{mm}` `{dd}` `{hh}` `{nn}` `{ss}` | individual fields | `2026` `26` `12` `30` `13` `50` `13` |
| `{source}` | capture source name | `Entire screen` |
| `{fps}` | frame rate | `30` |

Behaviour worth knowing:

- If the template contains **no time placeholder at all**, a timestamp is appended automatically — otherwise back-to-back recordings would collide.
- Windows-illegal characters (`\ / : * ? " < > |`) are replaced with `_`; leading/trailing spaces and dots are trimmed.
- Unknown placeholders are not an error: `{foo}` becomes the literal `foo`, so `{date}_v2` works.
- Existing files are never overwritten — `_1`, `_2` suffixes are appended.

## How it works

| Stage | Implementation |
| --- | --- |
| Capture | Chromium's built-in capturer; `desktopCapturer` for sources + `setDisplayMediaRequestHandler` for grants |
| Screen | DXGI Desktop Duplication (default path) |
| Window | Windows Graphics Capture (`AllowWgcWindowCapturer`) |
| Encoding | `MediaRecorder`, VP9 → WebM |
| System audio | `audio: 'loopback'` (WASAPI), mixed with mic in `AudioContext` |
| Writing | Renderer calls `requestData()` every second; main process appends via `fs.createWriteStream` |
| Transcode | ffmpeg `libx264 -crf 18 -preset veryfast`, `-fps_mode cfr`, `+faststart` |

## Measured behaviour

Numbers from Windows 11 Build 26300 / RTX 3060, reproducible through the scripted self-test below.

- 1920×1080, constant 30 fps output, AAC 48 kHz stereo.
- **System loopback works**: a 440 Hz test tone during capture measured `volumedetect max -5.8 dB` in the output, confirming real system audio rather than a silent track.
- **WebM streams to disk**: first chunk lands ~1.0 s after start, then one per second; memory stays flat, so long sessions are safe.
- **MP4 cannot stream**: Chromium's MP4 muxer has no fragmented mode — a 5-second capture emits its first chunk at 4.5 s (fully buffered in the renderer). That is why the default container is WebM and MP4 is produced afterwards.
- **WGC screen capturer is unusable on this machine**: enabling `AllowWgcScreenCapturer` (alone or combined with `AllowWgcZeroHz`, `disable-gpu-sandbox`, `ignore-gpu-blocklist`, `use-angle=d3d11`) always throws `NotReadableError: Could not start video source`, while GPU acceleration itself is fine. Hence no `enable-features` switch for full-screen capture.
- **Window capture requires WGC**, since DXGI can only grab a desktop output. `AllowWgcWindowCapturer` is enabled on its own.
- **Window capture still fails on this machine**, most likely because it was tested inside a remote-desktop session or against protected windows. The UI keeps the window group and surfaces a clear hint to fall back to full screen.

## Known limitations

1. **DRM content**: DXGI and WGC sit at different capture layers; some OPM-protected playback yields black frames on DXGI. Test with a 3-second capture first.
2. Mobile capture is out of scope (Android `FLAG_SECURE`, iOS ReplayKit).
3. **ffmpeg is not bundled.** It is looked up in `PATH`, WinGet Links, `Program Files\ffmpeg\bin`, `C:\ffmpeg\bin`. Without it, recording still works — you just get WebM instead of MP4.
4. Window recording still captures **system-wide** audio, because WASAPI loopback is machine-level.
5. Preview and recording are mutually exclusive: they share the same capture source, so preview stops before recording and resumes ~400 ms after.

More in [docs/FAQ.md](docs/FAQ.md).

## Troubleshooting

```powershell
# write main + renderer logs to a file
$env:SR_LOG="D:\tmp\sr.log"; .\node_modules\electron\dist\electron.exe .

# unattended run: start -> record 4.5s -> stop -> transcode
$env:SR_SELFTEST="1"
$env:SR_SELFTEST_SOURCE="screen"   # screen | window
$env:SR_SELFTEST_AUDIO="none"      # none | system | mic | mix
$env:SR_SELFTEST_PATTERN="rec_{date}_{time}"
.\node_modules\electron\dist\electron.exe .

# or simply: npm run selftest
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Note that `pack.ps1` must stay pure ASCII — Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI, and non-ASCII characters break quote pairing.

## License

[MIT](LICENSE). Commercial use allowed; keep the copyright notice.

Third-party: Electron (MIT), Chromium (BSD and others), ffmpeg (LGPL/GPL — installed by the user, not distributed here).
