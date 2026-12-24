#!/bin/sh
set -eu

MODEL_PATH="${IRIS_WHISPER_MODEL:-$HOME/Library/Application Support/IRIS/whisper/ggml-base.bin}"
WHISPER_PORT="${IRIS_WHISPER_PORT:-8080}"
WHISPER_SERVER_BIN="${WHISPER_SERVER_BIN:-$(command -v whisper-server || true)}"

if [ -z "$WHISPER_SERVER_BIN" ]; then
  echo "whisper-server is missing. Install it with: brew install whisper.cpp" >&2
  exit 1
fi

if [ ! -f "$MODEL_PATH" ]; then
  echo "Whisper model not found: $MODEL_PATH" >&2
  echo "Download ggml-base.bin into that path, or set IRIS_WHISPER_MODEL." >&2
  exit 1
fi

"$WHISPER_SERVER_BIN" \
  --model "$MODEL_PATH" \
  --host 127.0.0.1 \
  --port "$WHISPER_PORT" \
  --convert \
  --language auto &
WHISPER_PID=$!

cleanup() {
  kill "$WHISPER_PID" 2>/dev/null || true
  wait "$WHISPER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

attempt=0
while ! curl --silent --fail "http://127.0.0.1:$WHISPER_PORT/" >/dev/null; do
  if ! kill -0 "$WHISPER_PID" 2>/dev/null; then
    echo "Whisper server exited before becoming ready." >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 60 ]; then
    echo "Whisper server did not become ready in 60 seconds." >&2
    exit 1
  fi
  sleep 1
done

export IRIS_WHISPER_URL="http://127.0.0.1:$WHISPER_PORT/inference"
echo "Local Whisper is ready. Starting IRIS with real audio transcription."
npm start
