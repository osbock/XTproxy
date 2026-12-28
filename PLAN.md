# XTproxy plan

Goal: a searchable library of ready-to-run laser jobs that can be sent to an xTool laser without xTool Studio.
Protocol detail is in [docs/PROTOCOL.md](docs/PROTOCOL.md).

## Decisions

1. **Store Studio's finished jobs; don't generate toolpaths.** The F2's `.xf` file already bundles the G-code,
   a framing path, a picture and the settings. Generating our own is a separate, much larger project.
2. **Capture by watching Studio's output file**, not by intercepting network traffic. The connection is encrypted,
   and the file on disk is what gets uploaded. Importing files by hand is the fallback.
3. **Mac desktop app, in TypeScript with Electron.** A web page can't discover lasers, and
   can't connect to one without certificate warnings. Electron can do both, plus watch Studio's folder,
   in one language. ha-xtool (MIT, Python) can be ported with attribution. The GPL projects are for reference only,
   unless this project is GPL too.
4. **Keep the original file untouched**, one folder per job, with the details in a small
   JSON file beside it. No database: a folder is easy to back up, and one job is easy to hand to a friend.
   Jobs are told apart by their laser commands, because Studio stamps the time into every file it writes.
5. **The physical button starts every job.** Never send a job with `autoStart:1`.

## What each library entry holds

- From the file: picture, laser source, power, speed, passes, density, size and position, created date, target model
- Computed: toolpath drawing, estimated time
- **Entered by the user, because the file lacks it:** name, tags, material and thickness, focus height,
  jig or placement notes
- History: when it ran, on which laser, actual time, result

## Phases

| # | Build | Done when |
|---|---|---|
| 1 | `.xf` reader, toolpath drawing, command-line import | **Done 2026-12-28.** The sample's settings, size and drawing match Studio's |
| 2 | Desktop app: library with pictures, search and notes; drag-in import; automatic capture from Studio | **Built 2026-12-28**, tested with a simulated Studio folder. Still to check: a live send from Studio |
| 3 | Read-only laser connection: discover, identify, status | **Written 2026-12-28**, tested against a simulated F2 only. Done when a real F2 shows the same model, firmware and state as in Studio |
| 4 | Replay: upload, frame, wait for button, follow progress, stop | A saved job on scrap matches the original from Studio |
| 5 | Signed, notarized Mac `.dmg`, and job sharing with device details removed | A friend installs it and opens a shared job unaided |
| 6 | Friends' lasers: P3 first, then S1 | Each model has a sample job and a passed replay on scrap |

Phases 1 and 2 never talk to a laser and are useful alone. Phase 4 is first tested against a simulated laser.

## Replay safety rules

- Refuse a job made for a different model or laser module. Never convert between models.
- Check that all coordinates are inside the work area and the power is in range before uploading.
- Show material, thickness and focus as a checklist before sending.
- Warn before framing: it fires the laser at low power and starts with no button press.
- Someone is at the machine, with eye protection, for every run.

## Open questions

| Question | How to answer it |
|---|---|
| Does the F2 accept a job after its device details are stripped or belong to another F2? | Phase 4, on scrap |
| Is there a Studio menu item to export `.xf` for the plain F2? | Look in Studio with the F2 connected |
| Does newer F2 firmware require pairing? | Phase 3; the current firmware is the baseline |
| What do infrared, vector, mixed and rotary jobs look like? | Collect one sample of each |
| Which firmware do the friends' P3 and S1 run, and is the S1 definitely an S1? | Ask them |
| Does our connection disturb Studio, or the reverse? | Phase 3: close Studio first, then try with it open |

## Friends' lasers

| | P3 | S1 (model to be confirmed) |
|---|---|---|
| Connection | V2, like the F2. Discovery and the session should work as they are | Its own: G-code text over a plain WebSocket on port 8081. Needs separate code |
| Discovery | V2 | The older plain-text search, not written yet |
| Differences | Different names for job states and events; no alarm report | Only one program can connect at a time |
| Job format | G-code text (`tmp.gcode`), not `.xf` | G-code text, uploaded over HTTP |
| Needs from the friend | Firmware version, one sample job, a `find` and `status` run | The same, except our commands can't talk to it yet |

Neither makes an `.xf`, so automatic capture and import need a second job format, with the picture and settings taken
from elsewhere. Some S1 commands are known to crash it or drop its Wi-Fi settings, so nothing is sent to an S1 by guesswork.

## First test with the F2

Everything here is read-only. Close xTool Studio first, because it is not known whether two programs can connect at once.

1. `npm run laser -- find`
2. `npm run laser -- status --record captures/f2.jsonl`
3. `npm run laser -- watch --record captures/f2.jsonl`, then wake or sleep the laser and see the state change.
4. Repeat step 2 with Studio open and connected, and check that Studio stays connected.
5. With the XTproxy app open, send a job from Studio and check it is captured.

If macOS asks to allow access to the local network, allow it. Recordings hold the serial number, so git ignores `captures/`.

## Risks

- **Firmware updates can change the protocol.** Record the version with every test, and hold off updating the F2
  until replay works.
- **Studio updates can move or change the cached file.** The watcher should report when it stops recognising it.
- **Only one job is cached per laser.** Anything sent while the watcher is off is lost once the next job is sent.

- **Signing an Electron app the PrintVoyant way is untested.** `printvoyant/tool/macos_release.sh` uses Xcode's
  cloud-managed Developer ID, so no certificate is needed on the Mac. The Electron app has no Xcode project, so it must
  first be wrapped in an archive Xcode will accept. Fallback: create a Developer ID Application certificate.

## Alternatives

LightBurn 2.2 added preliminary F2 network support in October 2026. It is worth trying if the aim is only to avoid Studio;
it does not replace the shared library of finished jobs.

## Using what exists today

Needs Node 23.6 or newer. `npm start` opens the app, which keeps its library in
`~/Library/Application Support/XTproxy/library`. The command-line tools use `library/` here, which git ignores.

```
npm start
npm run test:app
npm run sim                         # a pretend F2 on this Mac
npm run laser -- status 127.0.0.1   # talk to it
npm run xtproxy -- info job.xf
npm run xtproxy -- draw job.xf toolpath.svg
npm run xtproxy -- import job.xf --name "Slate coaster"
npm run xtproxy -- list
npm test
```
