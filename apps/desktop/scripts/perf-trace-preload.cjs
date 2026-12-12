/**
 * Loaded only by perf-harness with Electron --require. Electron 45 writes
 * contentTracing output as Perfetto protobuf. The analyzer needs trace-event
 * JSON, so request that format directly from the Chromium tracing service.
 * Hold the first navigation until recording starts to include the entry chunk.
 */
const { BrowserWindow } = require("electron");
const fs = require("node:fs/promises");

let session;
let starting;
let startError;

async function start(contents) {
  session = contents.debugger;
  session.attach();
  await session.sendCommand("Tracing.start", {
    transferMode: "ReturnAsStream",
    streamFormat: "json",
    traceConfig: {
      recordMode: "recordUntilFull",
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "v8",
        "blink.user_timing",
        "loading",
        ...(process.env.OPENREEL_PERF_TRACE_EXTRA?.split(",") ?? []),
      ],
    },
  });
}

for (const method of ["loadURL", "loadFile"]) {
  const original = BrowserWindow.prototype[method];
  BrowserWindow.prototype[method] = function (...args) {
    starting ??= start(this.webContents).catch(error => { startError = error; });
    return starting.then(() => original.apply(this, args));
  };
}

globalThis.__openreelStopTrace = async (file) => {
  if (startError) throw startError;
  if (!session) throw new Error("No editor navigation to trace");
  let timeout;
  const complete = new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error("Timed out stopping desktop trace")), 30000);
    session.on("message", (_event, method, params) => {
      if (method === "Tracing.tracingComplete") resolve(params.stream);
    });
  });
  try {
    const [handle] = await Promise.all([complete, session.sendCommand("Tracing.end")]);
    const output = await fs.open(file, "w");
    try {
      for (;;) {
        const chunk = await session.sendCommand("IO.read", { handle });
        await output.writeFile(chunk.base64Encoded ? Buffer.from(chunk.data, "base64") : chunk.data);
        if (chunk.eof) break;
      }
    } finally {
      await output.close();
      await session.sendCommand("IO.close", { handle });
    }
  } finally {
    clearTimeout(timeout);
    session.detach();
  }
};
