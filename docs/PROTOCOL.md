# xTool laser protocol notes (F2 focus)

Status: 2026-12-28. Our code speaks sections 2 and 3 to a simulated F2 only. Nothing has been tested against a laser yet.

Evidence labels:

- **[log]** seen in xTool Studio 1.6.6's own logs of a real job on an F2 (firmware 40.56.020.00.ht6)
- **[studio]** read in Studio's F2 extension (`xcs-ext-gs006` 1.2.15) or app bundle
- **[file]** read from a job file Studio generated for that F2
- **[community]** from the projects listed at the end, not checked by us

## 1. Which protocol does a laser speak?

There are several generations. Firmware decides, not just the model.

| Generation | Transport | Models |
|---|---|---|
| V2 | Encrypted UDP discovery, then TLS WebSocket on port 28900 | F1/F2 families, M1 Ultra, P2S, P3, MetalFab on newer firmware |
| V1 | Plain UDP discovery (port 20000), then HTTP on port 8080 | The same models on older firmware, plus M1, P1, P2 |
| D-series | HTTP 8080, status WebSocket 8081 | D1, D1 Pro |
| S1 | G-code over WebSocket 8081, HTTP 8080 | S1 |

An F2 on 40.56.020.00.ht6 connects as V2 **[log]**. The community table gives 40.56.021.08 as the F2's
first V2 firmware, so detect the generation from the discovery reply, not from a version table.

## 2. Discovery (V2)

**[community]** and **[studio]**; the reply's shape is confirmed by **[log]**.

- Send an AES-256-CBC packet (`16-byte IV + ciphertext`, PKCS#7) to multicast `224.0.0.251:5353`,
  `224.0.0.252:5354`, `239.0.1.251:25353` and `239.0.1.252:25354`. For a known IP, unicast to ports 25353 and 25454.
- The keys are fixed strings shipped in Studio, one for requests and one for replies. The ha-xtool spec lists them.
- Request: `{"type":"deviceFind","method":"request","data":{version, clientType, requestId, key}}`
- Reply: `deviceName, deviceCode ("GS006" = F2), deviceSn, deviceIp, firmwareVersion, netType, requestId`

V1 discovery is plain JSON, `{"requestId": <n>}`, to `224.0.1.77:20000` or broadcast; the reply has `ip, name, version`.

Identify lasers by serial number. The F2 here changed IP address between sessions **[log]**.

## 3. Session (V2)

**[community]** and **[studio]**.

1. Open `wss://<ip>:28900/websocket?id=<ms timestamp>&function=instruction`, and again with the same `id` and
   `function=file_stream`. The certificate is self-signed.
2. First request: `GET /v1/user/parity` with a guest user ID and a fixed key.
   Studio 1.6.6 sends no pairing token **[studio]**; versions from 1.10 do **[community]**.
   Newer firmware on some models answers `406` until someone presses the laser's button, then issues a token to keep.
   Whether any F2 firmware requires this is unknown.
3. Every 3 s: `GET /v1/user/ping`, transaction ID 65510.

Every message is a binary frame:

| Bytes | Meaning |
|---|---|
| 0-1 | `BA BE` |
| 2-4 | payload length, big-endian |
| 5 | type: 4 = JSON, 33 = file data. High bit set = no payload CRC |
| 6-7 | payload CRC-16/ARC |
| 8-9 | CRC-16/ARC of bytes 0-7 |

Requests look like REST inside JSON: `{type, method, url, params, data, timestamp, transactionId}`.
Messages without a matching transaction ID are pushed events.

Read-only requests our code uses:

| Request | Reply |
|---|---|
| `/v1/device/runtime-infos` | `{curMode:{mode, subMode, desc, taskId}}` **[studio]**; `P_IDLE` seen in **[log]** |
| `/v1/device/alarms` | `{alarm:null, desc}` **[log]** |
| `/v1/device/machineInfo` | Name, serial, model, firmware, laser power. The raw field names are **inferred**: the log shows them only after Studio renames them. Check this first on a real F2 |

## 4. Sending a job to an F2

The sequence below is **[log]** and **[studio]**, except the packet layout in step 2, which is **[studio]** and **[community]**.

1. `PUT /v1/filetransfer/upload` with
   `{filetype:1, filename:"tmp.xf", filesize, digesttype:1, digestdata:<md5>, channel, packetsize:1048576}`
2. The laser *pulls* the file over `file_stream`:
   - it sends `01 | channel | offset (5 bytes) | window (3 bytes)`
   - we answer `81 | channel | offset (5 bytes) | data`
3. The laser reports `{channel, code:0, message:"success"}`.
4. `PUT /v1/processing/upload/config` with `{fileType:"xf", autoStart:0, taskId:<new UUID>}`
5. Events: `MODE_CHANGE P_WORK`, then `WORK_PREPARED`. The job is loaded; the laser is not firing.
6. **Someone presses the button on the laser**: `BUTTON PRESS_DOWN`, `MODE_CHANGE P_WORKING`, `WORK_STARTED`.
7. `WORK_RESULT / WORK_FINISHED` with `timeUse` in seconds, then `P_WORK_DONE`.

Pause or stop: `PUT /v1/processing/state`, `params:{action:"pause"|"stop"}` **[studio]**.

Framing uploads `border.gcode` as `tmpFrame.gcode`, then calls `upload/config` with `fileType:"txt", autoStart:1`
and a loop flag **[studio]**. It starts **without** a button press.

On V1 firmware the F2 takes the same `.xf` as an HTTP body:
`POST :8080/processing/upload?gcodeType=processing&fileType=xf` **[studio]**.

## 5. The `.xf` job file

A plain, uncompressed tar with four files in this order **[file]** **[studio]**:

| File | Contents |
|---|---|
| `preview.jpg` | 200x200 picture of the artwork |
| `border.gcode` | Framing rectangle |
| `motion.gcode` | The job |
| `description.json` | Mode, laser source, material ID, per-layer power/speed/passes/density, device details |

`description.json` contains the laser's **serial number, IP and MAC address**. Strip these before sharing a job.
Whether the laser checks them is unknown.

Studio rebuilds the file before each upload and overwrites the previous one:
`~/Library/Application Support/xTool Studio/atomm/GS006/<serial>/xtool.xf`

## 6. G-code dialect (F2)

It is text G-code, from one raster job **[file]**:

- `G0`/`G1` with `X Y` in mm, absolute (`G90`); feed `F` in mm/min (300 mm/s = `F18000`)
- `S` = power x 10, so 35% = `S350`. `S` and `F` persist until changed. `S0` with `G1` is a move with the beam off
- `M4 S0` at the start, `M6 P1` at the end
- `G198 P<port> "<M-code>"`, `M9039`, `M9064`: accessory commands (purifier, fan)
- `# key=value` comments carry canvas size, power, density and mode
- **No Z or focus command in this sample.** The file does not record focus height
- `border.gcode` frames at `S42` (4.2% power) with real laser output, not a harmless pointer

Not yet seen: infrared-laser jobs, vector cuts, jobs mixing both lasers, rotary, curved surfaces.

## 7. Job format by model

From which upload names each Studio 1.6.6 extension contains **[studio]**. Every row still needs a real sample.

| Format | Models |
|---|---|
| `.xf` | F2, F2 Ultra, F2 Ultra Single, F2 Ultra UV, F1 Ultra (both versions) |
| G-code text | F1, F1 Lite, M1 Ultra, MetalFab, D1 family, P1, S1, M1, P2, P2S, P3 |
| Packed binary G-code (`.bgcode`) | P2S **[community]**; other models may use it when their firmware reports support |

On the P2S, text G-code reportedly moves the head but the laser does not fire **[community]**.

## Sources

- [thecodingdad/ha-xtool](https://github.com/thecodingdad/ha-xtool/blob/main/docs/PROTOCOL.md) (MIT): the fullest spec, all generations
- [Jacobfreida/BetterLaser](https://github.com/Jacobfreida/BetterLaser/blob/main/PROTOCOL.md) (GPL-3.0): P2S, uploads, binary G-code
- [1RandomDev/xTool-Connect](https://github.com/1RandomDev/xTool-Connect) (GPL-3.0): D1 family
- [sfn-tools/BeamInk](https://github.com/sfn-tools/BeamInk) (MIT): F1 live G-code streaming over TCP 8780
- [fritzw/xtm1_toolkit](https://github.com/fritzw/xtm1_toolkit) (MIT): M1
