# OpenReel AI Agent — User Guide

OpenReel can be edited by an AI agent of your choice. The same tool layer powers
three surfaces:

- **Web BYOK chat** — chat with a model inside the browser editor.
- **Desktop MCP server** — connect external MCP clients (Claude Desktop, Cursor,
  Cline) to the running desktop app.
- **Headless runner** — edit a stored project from a server/CLI with no app open.

Desktop MCP exposes the [full tool catalog](./AGENT-CAPABILITIES.md). In-app chat works on an isolated draft with a smaller validated set of tools. Ask for available edits with `get_capabilities`. The headless runner can modify project data but needs a live renderer for frame inspection.

## Bring Your Own Key (web & desktop chat)

1. Open **Settings → AI** and pick a provider (**OpenAI**, **Anthropic** or an
   OpenAI-compatible endpoint), a model, and paste your API key.
2. The chat reads the connection from the in-app AI connection store. The key is held in memory by default. Desktop users can opt into **Remember on this device** to keep a key in the OS keychain. Requests go **directly from the app to the provider** (or to your
   endpoint) using HTTPS, or HTTP on localhost; there is no OpenReel proxy in the
   path, on web or on desktop.
3. Open or create a project, then open the **AI Editor** panel (the robot icon
   in the toolbar).
4. Use the AI settings button in the panel header to pick a provider and model.
   Choose a listed model or select **Custom model ID…** and enter any
   tool-calling model ID enabled for your provider account.
5. Describe an edit in plain language, e.g.
   _"trim the first clip to 5s, add a fade-in, and put a title card at the start."_

### Any OpenAI-compatible endpoint

Choose **OpenAI-compatible** to use a hosted alternative, self-hosted model, or
local runtime that implements the OpenAI Chat Completions tool-calling format.

1. Enter its base URL, for example `https://provider.example/v1` or
   `http://localhost:11434/v1`. Pasting the complete `/chat/completions` URL is
   also supported.
2. Enter the exact model ID exposed by that endpoint.
3. If authentication is required, add the optional **OpenAI-compatible** key in
   **Settings → API Keys**. Keyless endpoints work without secure-storage setup.

Requests go directly from the renderer to the configured endpoint and are never
relayed through an OpenReel proxy. Because the renderer makes the call, the
endpoint must allow CORS for the OpenReel origin. HTTP is accepted only for
localhost. URL credentials, query strings and fragments are rejected; put bearer
credentials in the API-key field instead.

The selected model must support the standard `tools` and `tool_calls` fields.
A text-only OpenAI-compatible model can chat, but cannot control the editor.

### Controls

- **Confirm gate** — destructive or expensive actions (delete, remove, export,
  AI jobs) pause for your approval by default.
- **Auto-approve** (shield icon) — run destructive actions without prompting.
- **Dry-run** (flask icon) — plan the tool calls without applying any mutation.
- **Undo this turn** — reverts an entire AI turn as one history entry.
- **Stop** — aborts the in-flight turn and rolls back any partial edits.
- **Token meter** — shows cumulative input/output tokens for the conversation.

### Visual editing

In-app chat and desktop MCP share the following tools. A model must support tool calls. To see pictures it must also accept image input. In chat, **Send requested frames to the model** is on by default. Turn it off in the AI connection dialog to send measurements and IDs without images. External MCP clients control their own forwarding of images. Keep untrusted clients disconnected.

1. Use `list_media` and `list_clips` to find IDs. Call `review_timeline` for candidate issues. Use `inspectAt` from a finding or request adjacent frames directly.
2. Call `inspect_frames` with `{"frames":[29,30,31]}` for zero-based frames or `{"times":[0.5,2.5,5]}` for seconds. Add `mediaId` for library footage. Omit it for the active sequence. A request accepts 1–9 samples, with the end time excluded. The returned sheet follows request order, left to right. A single frame has no time label. Set `includeImage` to false for measurements only. In chat, expand a completed tool call to see its picture.
3. For an inset, pass `{"mediaId":"YOUR_MEDIA_ID","startTime":1,"duration":2,"position":"top-right","scale":0.32}` to `add_media_overlay`. The video starts muted on a new top track. Use the returned clip ID to adjust it.
4. Use `describe_video_effects` to list ingredients. Pass `{"types":["saturation","vignette"]}` to retrieve parameter ranges. For example, call `create_custom_effect` with the following arguments.

```json
{
  "name": "Memory fade",
  "clipId": "YOUR_CLIP_ID",
  "steps": [
    {"type":"saturation","animation":[
      {"param":"value","at":0,"value":1},
      {"param":"value","at":1,"value":0}
    ]},
    {"type":"vignette","params":{"amount":0.3}}
  ]
}
```

5. Reuse the returned `presetId` with `apply_effect_preset` on another clip. Relative keyframes stretch to fit each shot. Save the project to preserve the preset library.
6. Check the result with `inspect_frames` and `{"times":[0.25,1.5],"compareEffects":true}`. Each row shows bypass on the left and the edited result on the right. Compare up to four times. Luma is an approximate 0–255 value averaged over a 32 × 18 grid. `meanRgbChange` describes the difference from the previous sample, or the paired bypass image. Avoid interpreting it as a quality score.

### Audio changes you can check

Ask the assistant to pan a shot from left to right over its first two seconds and keep the volume curve. The assistant can call `add_audio_automation` with the clip ID and clip-local seconds.

```json
{
  "clipId": "YOUR_CLIP_ID",
  "lane": "pan",
  "mode": "replace",
  "points": [{"time": 0, "value": -1}, {"time": 2, "value": 1}]
}
```

`replace` affects only the chosen lane. Use `merge` to keep points at other times. To verify the change, call `sample_keyframes` for the clip with `"times": [0, 1, 2]` and `"includeAudio": true`. A linear sweep passes through the center at one second. Compare the sampled volume to its values before the edit.

### Prepare an export for review

In chat, try “Set up an MP4 at 1280 × 720, 24 fps, 5 Mbps constant bitrate. Show me the settings before exporting.”

The assistant uses `get_export_options` to check formats, codecs and presets available on this machine. For more video presets, pass the returned `nextOffset` as `offset`. It can then call `open_export` with settings like these.

```json
{
  "format": "mp4",
  "codec": "h264",
  "width": 1280,
  "height": 720,
  "frameRate": 24,
  "bitrateMode": "cbr",
  "bitrateKbps": 5000
}
```

After the turn commits, check **Custom Settings**. Change any field, cancel, or choose **Export Video**. The assistant cannot set a path or overwrite a file with `open_export`. An empty request opens manual setup. Discarding a draft also discards the request.

A bitrate alone selects `vbr1` for one-pass variable bitrate. Peak caps and two-pass `vbr2` require a compatible desktop encoder. Actual output bitrate depends on the footage and encoder. Desktop MCP clients can separately use `queue_export` or `export_video` with the configured permissions.

### Auto Zoom for screen recordings

Select a video clip and open **Inspector → AI → Auto Zoom**. Choose **Find zoom points** to look
for a cursor coming to rest or a small interface change. The scan runs locally on the source
video, including imported recordings. It has no access to mouse or keyboard events. Scrolling
and status messages can produce missed or extra suggestions, especially on longer clips.

Select a timestamp to review the shot. Click the picture to move the target or use the arrow
keys for small adjustments. Hold Shift for larger steps. The outline shows what fits in the
frame. Use **Add at playhead** to include a missed action. Remove a point with its × button.
Choose the magnification, duration and easing, then select **Apply zooms**. Nearby points share
one camera move. **Remove Auto Zoom** clears the generated position and scale keyframes.
Undo restores the previous framing. If the clip already has motion keyframes, use a separate shot.
Save the OpenReel project to keep the focus points editable. Portable edits carry the generated
position and scale keyframes. They omit the picker settings.

In-app chat scans and frames the current draft. Its changes reach the timeline together when
the turn succeeds. Desktop MCP edits the open project. In both cases, review the suggestions
before applying them. A scan samples up to 1,800 frames and suggests up to 64 focus points.
For long tutorials, split out the section you want to focus on. Frame images requested by
an in-app model follow your image sharing setting.

1. Call `suggest_auto_zooms` with the clip ID. Each point gives a clip-local time in seconds and
   normalized coordinates on the original picture, with the origin at the top left.
2. Check the timeline with `inspect_frames` at `clipStart + time`. Review the moments just
   before and after the proposed moves too.
3. Call `apply_auto_zoom` with `clipId`, the returned `analysisId` and the reviewed `points`.
   For manual placement, provide points directly and omit `analysisId`. Optionally set `zoom`
   from 1.1 to 4 and `duration` from 0.6 to 10 seconds. A new plan replaces the previous one.
4. Check the result with `inspect_frames`. Use `remove_auto_zoom` to restore the original framing.

### Troubleshooting

- **“No API key configured”** — enter a key for the provider currently selected in
  the AI settings. The key is session-only, so it is empty after a restart.
- **401 / authentication error** — replace the stored key and confirm it belongs
  to the selected provider.
- **Model not found / unavailable** — choose a listed model, or enter the exact
  model ID enabled for your provider account. Availability can differ by account.
- **Compatible endpoint cannot be reached** — verify the base URL, ensure the
  server implements `/chat/completions`, and enable CORS when using the browser.
- **An edit needs approval** — approve the inline confirmation, or enable the
  shield toggle only for a project and key you trust.

## Connecting external agents (desktop MCP)

The desktop app runs a local Model Context Protocol server so external clients
can drive your open project, with or without a visible editor window.

The short version: open **Settings → MCP**, copy the snippet for your client, and
restart the client. The panel shows a live tool count and flips from "Waiting for
a client…" to "Connected: <client>" once an agent connects.

Full per-client setup (Claude Code, Claude Desktop, Cursor, Cline, direct HTTP),
the allowed-folders policy, the `--doctor` check and troubleshooting are in
[MCP-SETUP.md](./MCP-SETUP.md).

By default, destructive or expensive tool calls over MCP run without a prompt
(**Allow agents to delete and export without asking** is on). Turn it off in
**Settings → MCP** to have those calls refused with `CONFIRMATION_REQUIRED` until
you re-enable it.

The HTTP transport binds to `127.0.0.1` only and rejects any request without the
bearer token.

## Headless / automated edits (CLI)

The `@openreel/agent-runner` package edits a stored project with no app open —
useful for batch edits, "apply this recipe to N projects", and scheduled jobs.

```bash
openreel-agent \
  --project ./reel.json \
  --prompt "Add a title that says Welcome for the first 3 seconds" \
  --provider anthropic --model claude-sonnet-5-5 \
  --out ./reel.edited.json
```

- The API key is read from `OPENREEL_API_KEY` (or `ANTHROPIC_API_KEY` /
  `OPENAI_API_KEY`) and is used per-request only — never stored or logged.
- `--dry-run` plans without applying mutations.
- In-app render/export jobs use the local web or desktop export engine. The
  headless CLI edits project files but does not submit work to a remote GPU.

## Safety & limits

- **Atomic turns** — every turn is one undoable transaction; a fatal error rolls
  back the whole turn.
- **Cost ceiling** — an optional per-turn token budget stops a runaway turn.
- **Rate limiting** — provider 429/5xx responses are retried with exponential
  backoff.

## Reference

- [Capability reference](./AGENT-CAPABILITIES.md) — every tool, auto-generated
  from the registry.
- Design: `docs/superpowers/specs/2026-06-18-ai-agent-editing-design.md`.
