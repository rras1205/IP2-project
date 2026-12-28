import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = homedir();
const modelDirectory =
  process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "IRIS", "whisper")
    : process.platform === "darwin"
      ? path.join(home, "Library", "Application Support", "IRIS", "whisper")
      : path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "IRIS", "whisper");
const modelPath =
  process.env.IRIS_WHISPER_MODEL || path.join(modelDirectory, "ggml-base.bin");
const port = Number(process.env.IRIS_WHISPER_PORT || 8080);
const serverPath = process.env.WHISPER_SERVER_BIN || "whisper-server";

let whisper;
let iris;
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  if (iris && iris.exitCode === null && iris.signalCode === null) iris.kill();
  if (whisper && whisper.exitCode === null && whisper.signalCode === null) whisper.kill();
}

function spawnError(child, name) {
  child.on("error", (error) => {
    console.error(`Could not start ${name}: ${error.message}`);
    stop(1);
  });
}

async function waitForWhisper() {
  const url = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + 60_000;

  while (!stopping && Date.now() < deadline) {
    if (whisper.exitCode !== null) {
      throw new Error("Whisper server exited before becoming ready.");
    }

    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
      // The server is expected to refuse connections while it is starting.
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  if (!stopping) throw new Error("Whisper server did not become ready in 60 seconds.");
}

async function main() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("IRIS_WHISPER_PORT must be a port number between 1 and 65535.");
  }
  if (!existsSync(modelPath)) {
    throw new Error(
      `Whisper model not found: ${modelPath}\n` +
        "Download ggml-base.bin to that location or set IRIS_WHISPER_MODEL.",
    );
  }
  const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  if (ffmpeg.error || ffmpeg.status !== 0) {
    throw new Error("FFmpeg is missing or unavailable on PATH. Install FFmpeg, then restart your terminal.");
  }

  process.on("SIGINT", () => stop(130));
  process.on("SIGTERM", () => stop(143));

  whisper = spawn(
    serverPath,
    [
      "--model",
      modelPath,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--convert",
      "--language",
      "auto",
    ],
    { stdio: "inherit" },
  );
  spawnError(whisper, "whisper-server");
  whisper.on("exit", (code, signal) => {
    if (!stopping) {
      console.error(
        signal
          ? `Whisper server stopped unexpectedly (${signal}).`
          : `Whisper server stopped unexpectedly (exit code ${code}).`,
      );
      stop(code ?? 1);
    }
  });

  await waitForWhisper();
  if (stopping) return;

  console.log("Local Whisper is ready. Starting IRIS with real audio transcription.");
  iris = spawn(process.execPath, [path.join(projectRoot, "src", "server.js")], {
    cwd: projectRoot,
    env: {
      ...process.env,
      IRIS_WHISPER_URL: `http://127.0.0.1:${port}/inference`,
    },
    stdio: "inherit",
  });
  spawnError(iris, "IRIS");

  const exitCode = await new Promise((resolve) => {
    iris.once("close", (code) => resolve(code ?? 1));
  });
  stop(exitCode);
}

async function startUnixAudioDemo() {
  const shell = spawn("sh", [path.join(projectRoot, "scripts", "start-audio-demo.sh")], {
    cwd: projectRoot,
    stdio: "inherit",
  });
  shell.on("error", (error) => {
    console.error(`Could not start the audio-demo shell script: ${error.message}`);
  });
  process.on("SIGINT", () => shell.kill("SIGINT"));
  process.on("SIGTERM", () => shell.kill("SIGTERM"));
  const exitCode = await new Promise((resolve) => {
    shell.once("close", (code) => resolve(code ?? 1));
  });
  process.exitCode = exitCode;
}

if (process.platform === "win32") {
  main().catch((error) => {
    console.error(error.message);
    stop(1);
  });
} else {
  startUnixAudioDemo();
}
