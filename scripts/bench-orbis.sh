#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

OUTPUT_JSON=false
RUNS=5
SETTLE_SECONDS=2
READINESS_TIMEOUT_MS=30000

usage() {
  cat <<'EOF'
Usage: scripts/bench-orbis.sh [--json] [--runs N] [--help]

Safe, read-only cold-start, idle RSS/CPU, live app snapshot, and bundle size
benchmark for Orbis. Never touches ~/.t3/userdata or kills external processes.

Options:
  --json      Emit machine-readable JSON only
  --runs N    Number of isolated cold-start runs (default: 5)
  --help, -h  Show this help text
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --json)
      OUTPUT_JSON=true
      shift
      ;;
    --runs)
      if [[ $# -lt 2 ]] || ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
        echo "Error: --runs requires a positive integer" >&2
        exit 2
      fi
      RUNS="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown argument '$1'" >&2
      usage >&2
      exit 2
      ;;
  esac
done

SERVER_PID=""
ACTIVE_TMP_DIR=""

cleanup() {
  if [[ -n "${SERVER_PID}" ]] && kill -0 "${SERVER_PID}" 2>/dev/null; then
    kill -TERM "${SERVER_PID}" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      if ! kill -0 "${SERVER_PID}" 2>/dev/null; then
        break
      fi
      sleep 0.1
    done
    if kill -0 "${SERVER_PID}" 2>/dev/null; then
      kill -KILL "${SERVER_PID}" 2>/dev/null || true
    fi
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  SERVER_PID=""
  if [[ -n "${ACTIVE_TMP_DIR}" ]] && [[ -d "${ACTIVE_TMP_DIR}" ]]; then
    rm -rf "${ACTIVE_TMP_DIR}"
  fi
  ACTIVE_TMP_DIR=""
}

trap cleanup EXIT INT TERM

# Locate Node binary: prefer bundled Orbis Node if present, else PATH node.
if [[ -x "/Applications/Orbis.app/Contents/Resources/server/node" ]]; then
  NODE_BIN="/Applications/Orbis.app/Contents/Resources/server/node"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  echo "Error: Node.js binary not found" >&2
  exit 1
fi

# Locate server entrypoint: prefer local workspace build, else Orbis.app bundle.
if [[ -f "$REPO_ROOT/apps/server/dist/bin.mjs" ]]; then
  SERVER_ENTRY="$REPO_ROOT/apps/server/dist/bin.mjs"
  SERVER_SOURCE="workspace"
elif [[ -f "/Applications/Orbis.app/Contents/Resources/server/dist/bin.mjs" ]]; then
  SERVER_ENTRY="/Applications/Orbis.app/Contents/Resources/server/dist/bin.mjs"
  SERVER_SOURCE="app-bundle"
else
  echo "Error: server entrypoint not found (checked apps/server/dist/bin.mjs and /Applications/Orbis.app)" >&2
  exit 1
fi

NODE_VERSION="$("$NODE_BIN" -v)"
OS_ARCH="$(uname -m)"
UNAME_S="$(uname -s)"

if [[ "$UNAME_S" == "Darwin" ]]; then
  OS_NAME="$(sw_vers -productName 2>/dev/null || echo macOS)"
  OS_VER="$(sw_vers -productVersion 2>/dev/null || uname -r)"
  OS_BUILD="$(sw_vers -buildVersion 2>/dev/null || true)"
  OS_LABEL="${OS_NAME} ${OS_VER}${OS_BUILD:+ ($OS_BUILD)}"
  CPU_BRAND="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo unknown)"
  CPU_CORES="$(sysctl -n hw.ncpu 2>/dev/null || echo 0)"
  TOTAL_RAM_BYTES="$(sysctl -n hw.memsize 2>/dev/null || echo 0)"
else
  OS_LABEL="$(uname -sr)"
  CPU_BRAND="$(awk -F: '/model name/{gsub(/^[ \t]+/, "", $2); print $2; exit}' /proc/cpuinfo 2>/dev/null || echo unknown)"
  CPU_CORES="$(nproc 2>/dev/null || echo 0)"
  TOTAL_RAM_BYTES="$(awk '/MemTotal/{print $2 * 1024; exit}' /proc/meminfo 2>/dev/null || echo 0)"
fi

now_ms() {
  "$NODE_BIN" -e 'process.stdout.write(String(Date.now()))'
}

pick_free_port() {
  "$NODE_BIN" -e '
    const net = require("node:net");
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => process.stdout.write(String(addr.port)));
    });
  '
}

# Parse ps `time` column (e.g. "0:01.23", "1:02.34", "01:02:03") into milliseconds.
parse_ps_time_ms() {
  "$NODE_BIN" -e '
    const raw = (process.argv[1] || "").trim();
    const parts = raw.split(":");
    let secs = 0;
    if (parts.length === 2) {
      secs = Number(parts[0]) * 60 + Number(parts[1]);
    } else if (parts.length === 3) {
      secs = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
    }
    process.stdout.write(String(Math.round((Number.isFinite(secs) ? secs : 0) * 1000)));
  ' "$1"
}

poll_readiness_ms() {
  local port="$1"
  local pid="$2"
  local start_ms="$3"
  local timeout_ms="$4"
  "$NODE_BIN" -e '
    const http = require("node:http");
    const port = Number(process.argv[1]);
    const pid = Number(process.argv[2]);
    const startMs = Number(process.argv[3]);
    const timeoutMs = Number(process.argv[4]);

    function isAlive(p) {
      try { process.kill(p, 0); return true; } catch { return false; }
    }

    function poll() {
      if (!isAlive(pid)) {
        process.stderr.write("SERVER_EXITED\n");
        process.exit(2);
      }
      if (Date.now() - startMs >= timeoutMs) {
        process.stderr.write("TIMEOUT\n");
        process.exit(3);
      }
      const req = http.get(
        { host: "127.0.0.1", port, path: "/.well-known/t3/environment", timeout: 1000 },
        (res) => {
          res.resume();
          if (res.statusCode === 200) {
            process.stdout.write(String(Date.now() - startMs));
            process.exit(0);
          }
          setTimeout(poll, 25);
        }
      );
      req.on("error", () => setTimeout(poll, 25));
      req.on("timeout", () => { req.destroy(); setTimeout(poll, 25); });
    }
    poll();
  ' "$port" "$pid" "$start_ms" "$timeout_ms"
}

RUNS_JSON_LINES=""

for run_idx in $(seq 1 "$RUNS"); do
  ACTIVE_TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orbis-bench-XXXXXX")"
  PORT="$(pick_free_port)"
  LOG_FILE="$ACTIVE_TMP_DIR/server.log"

  START_MS="$(now_ms)"
  UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-4}" \
  T3CODE_HOME="$ACTIVE_TMP_DIR" \
  T3CODE_LOG_LEVEL="Error" \
  "$NODE_BIN" --max-old-space-size=768 "$SERVER_ENTRY" \
    serve \
    --mode desktop \
    --port "$PORT" \
    --host 127.0.0.1 \
    --base-dir "$ACTIVE_TMP_DIR" \
    --no-browser \
    >"$LOG_FILE" 2>&1 &
  SERVER_PID=$!

  if ! COLD_START_MS="$(poll_readiness_ms "$PORT" "$SERVER_PID" "$START_MS" "$READINESS_TIMEOUT_MS")"; then
    echo "Error: run $run_idx failed readiness check; log tail:" >&2
    tail -n 30 "$LOG_FILE" >&2 || true
    exit 1
  fi

  PS_BEFORE="$(ps -o time= -p "$SERVER_PID" | tr -d '\n' || true)"
  WALL_BEFORE_MS="$(now_ms)"
  sleep "$SETTLE_SECONDS"
  WALL_AFTER_MS="$(now_ms)"
  PS_AFTER="$(ps -o rss=,time=,%cpu= -p "$SERVER_PID" | tr -d '\n' || true)"

  if [[ -z "$PS_AFTER" ]] || ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "Error: run $run_idx exited during settle window" >&2
    tail -n 30 "$LOG_FILE" >&2 || true
    exit 1
  fi

  read -r IDLE_RSS_KIB TIME_AFTER _PS_PCT <<<"$PS_AFTER"
  CPU_BEFORE_MS="$(parse_ps_time_ms "$PS_BEFORE")"
  CPU_AFTER_MS="$(parse_ps_time_ms "$TIME_AFTER")"
  CPU_DELTA_MS=$((CPU_AFTER_MS - CPU_BEFORE_MS))
  if [[ "$CPU_DELTA_MS" -lt 0 ]]; then
    CPU_DELTA_MS=0
  fi
  WALL_SETTLE_MS=$((WALL_AFTER_MS - WALL_BEFORE_MS))

  RUN_JSON="$("$NODE_BIN" -e '
    const run = Number(process.argv[1]);
    const port = Number(process.argv[2]);
    const coldStartMs = Number(process.argv[3]);
    const idleRssKiB = Number(process.argv[4]);
    const cpuDeltaMs = Number(process.argv[5]);
    const wallSettleMs = Number(process.argv[6]);
    const idleRssMiB = Number((idleRssKiB / 1024).toFixed(2));
    const idleCpuPct = wallSettleMs > 0 ? Number(((cpuDeltaMs / wallSettleMs) * 100).toFixed(2)) : 0;
    process.stdout.write(JSON.stringify({
      run,
      port,
      coldStartMs,
      idleRssKiB,
      idleRssMiB,
      idleCpuPct,
      cpuDeltaMs,
      wallSettleMs,
    }));
  ' "$run_idx" "$PORT" "$COLD_START_MS" "$IDLE_RSS_KIB" "$CPU_DELTA_MS" "$WALL_SETTLE_MS")"

  RUNS_JSON_LINES="${RUNS_JSON_LINES}${RUN_JSON}"$'\n'

  # Stop only our own spawned PID and remove its temp dir before next run.
  cleanup
done

# Read-only snapshot of live running /Applications/Orbis.app processes & disk size.
APP_PATH="/Applications/Orbis.app"
if [[ -d "$APP_PATH" ]]; then
  APP_DISK_KIB="$(du -sk "$APP_PATH" 2>/dev/null | awk '{print $1}')"
else
  APP_DISK_KIB=""
fi

PS_SNAPSHOT="$(ps -Ao pid=,ppid=,rss=,%cpu=,args= 2>/dev/null || true)"

DMG_LIST=""
shopt -s nullglob
for dmg in "$REPO_ROOT"/release/Orbis-Rust-*.dmg; do
  if [[ -f "$dmg" ]]; then
    if [[ "$UNAME_S" == "Darwin" ]]; then
      dmg_bytes="$(stat -f%z "$dmg")"
    else
      dmg_bytes="$(stat -c%s "$dmg")"
    fi
    DMG_LIST="${DMG_LIST}$(basename "$dmg")|${dmg_bytes}"$'\n'
  fi
done
shopt -u nullglob

FINAL_JSON="$("$NODE_BIN" -e '
  const runsRaw = process.argv[1].trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const envMeta = {
    os: process.argv[2],
    arch: process.argv[3],
    cpuBrand: process.argv[4],
    cpuCores: Number(process.argv[5]),
    totalRamBytes: Number(process.argv[6]),
    totalRamGiB: Number((Number(process.argv[6]) / (1024 ** 3)).toFixed(2)),
    nodeBinary: process.argv[7],
    nodeVersion: process.argv[8],
    serverEntry: process.argv[9],
    serverSource: process.argv[10],
    nodeFlags: ["--max-old-space-size=768"],
    uvThreadpoolSize: process.argv[11],
  };
  const runsRequested = Number(process.argv[12]);
  const settleSeconds = Number(process.argv[13]);
  const appDiskKiB = process.argv[14] ? Number(process.argv[14]) : null;
  const psLines = process.argv[15].split(/\r?\n/).filter(Boolean);
  const dmgLines = process.argv[16].split(/\r?\n/).filter(Boolean);

  function quantile(sorted, q) {
    if (sorted.length === 0) return 0;
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) {
      return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
    }
    return sorted[base];
  }

  function summarize(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const p25 = quantile(sorted, 0.25);
    const p75 = quantile(sorted, 0.75);
    return {
      min: Number(sorted[0].toFixed(2)),
      p25: Number(p25.toFixed(2)),
      median: Number(quantile(sorted, 0.5).toFixed(2)),
      p75: Number(p75.toFixed(2)),
      max: Number(sorted[sorted.length - 1].toFixed(2)),
      iqr: Number((p75 - p25).toFixed(2)),
      mean: Number((sum / sorted.length).toFixed(2)),
    };
  }

  let shell = null;
  let backendNode = null;
  let acpCount = 0;
  let acpTotalRssKiB = 0;

  for (const line of psLines) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([0-9.]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const rssKiB = Number(m[3]);
    const cpuPct = Number(m[4]);
    const args = m[5];
    if (args.includes("/Applications/Orbis.app/Contents/MacOS/t3-code-tauri")) {
      shell = { pid, rssKiB, rssMiB: Number((rssKiB / 1024).toFixed(2)), cpuPct };
    } else if (
      args.includes("/Applications/Orbis.app/Contents/Resources/server/dist/bin.mjs") &&
      args.includes("--bootstrap-fd")
    ) {
      backendNode = { pid, ppid, rssKiB, rssMiB: Number((rssKiB / 1024).toFixed(2)), cpuPct };
    } else if (
      args.includes("/Applications/Orbis.app/Contents/Resources/server/dist/bin.mjs") &&
      args.includes("acp-mcp-bridge")
    ) {
      acpCount += 1;
      acpTotalRssKiB += rssKiB;
    }
  }

  const dmgs = dmgLines.map((entry) => {
    const [file, bytesStr] = entry.split("|");
    const bytes = Number(bytesStr);
    return {
      file,
      bytes,
      mib: Number((bytes / (1024 * 1024)).toFixed(2)),
    };
  });

  const payload = {
    timestamp: new Date().toISOString(),
    environment: envMeta,
    benchmark: {
      runsRequested,
      runsCompleted: runsRaw.length,
      settleSeconds,
      readinessEndpoint: "/.well-known/t3/environment",
      runs: runsRaw,
      summary: {
        coldStartMs: summarize(runsRaw.map((r) => r.coldStartMs)),
        idleRssMiB: summarize(runsRaw.map((r) => r.idleRssMiB)),
        idleCpuPct: summarize(runsRaw.map((r) => r.idleCpuPct)),
      },
    },
    liveApp: {
      running: Boolean(shell || backendNode),
      appPath: appDiskKiB !== null ? "/Applications/Orbis.app" : null,
      appDiskKiB,
      appDiskMiB: appDiskKiB !== null ? Number((appDiskKiB / 1024).toFixed(2)) : null,
      shell,
      backendNode,
      acpBridges: {
        count: acpCount,
        totalRssMiB: Number((acpTotalRssKiB / 1024).toFixed(2)),
      },
    },
    artifacts: {
      dmgs,
    },
  };

  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
' \
  "$RUNS_JSON_LINES" \
  "$OS_LABEL" \
  "$OS_ARCH" \
  "$CPU_BRAND" \
  "$CPU_CORES" \
  "$TOTAL_RAM_BYTES" \
  "$NODE_BIN" \
  "$NODE_VERSION" \
  "$SERVER_ENTRY" \
  "$SERVER_SOURCE" \
  "${UV_THREADPOOL_SIZE:-4}" \
  "$RUNS" \
  "$SETTLE_SECONDS" \
  "$APP_DISK_KIB" \
  "$PS_SNAPSHOT" \
  "$DMG_LIST")"

if [[ "$OUTPUT_JSON" == true ]]; then
  printf '%s\n' "$FINAL_JSON"
else
  "$NODE_BIN" -e '
    const d = JSON.parse(process.argv[1]);
    const e = d.environment;
    const s = d.benchmark.summary;
    console.log("# Orbis Benchmark Report");
    console.log("");
    console.log(`- Timestamp: ${d.timestamp}`);
    console.log(`- OS: ${e.os} (${e.arch})`);
    console.log(`- CPU: ${e.cpuBrand} (${e.cpuCores} cores)`);
    console.log(`- RAM: ${e.totalRamGiB} GiB`);
    console.log(`- Node: ${e.nodeVersion} (${e.nodeBinary})`);
    console.log(`- Server: ${e.serverEntry} [${e.serverSource}]`);
    console.log(`- Flags/Env: ${e.nodeFlags.join(" ")} UV_THREADPOOL_SIZE=${e.uvThreadpoolSize}`);
    console.log("");
    console.log(`## Cold Start & Idle Footprint (${d.benchmark.runsCompleted} isolated runs, ${d.benchmark.settleSeconds}s settle)`);
    console.log("");
    console.log("| Metric | Min | Median | Max | IQR | Mean |");
    console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
    console.log(`| Cold Start (ms) | ${s.coldStartMs.min} | ${s.coldStartMs.median} | ${s.coldStartMs.max} | ${s.coldStartMs.iqr} | ${s.coldStartMs.mean} |`);
    console.log(`| Idle RSS (MiB) | ${s.idleRssMiB.min} | ${s.idleRssMiB.median} | ${s.idleRssMiB.max} | ${s.idleRssMiB.iqr} | ${s.idleRssMiB.mean} |`);
    console.log(`| Idle CPU (%) | ${s.idleCpuPct.min} | ${s.idleCpuPct.median} | ${s.idleCpuPct.max} | ${s.idleCpuPct.iqr} | ${s.idleCpuPct.mean} |`);
    console.log("");
    console.log("## Live Orbis.app Snapshot (read-only)");
    console.log("");
    console.log(`- Running: ${d.liveApp.running}`);
    if (d.liveApp.appDiskMiB !== null) {
      console.log(`- App Bundle Disk Size: ${d.liveApp.appDiskMiB} MiB (${d.liveApp.appDiskKiB} KiB)`);
    }
    if (d.liveApp.shell) {
      console.log(`- Tauri Shell (PID ${d.liveApp.shell.pid}): ${d.liveApp.shell.rssMiB} MiB RSS, ${d.liveApp.shell.cpuPct}% CPU`);
    }
    if (d.liveApp.backendNode) {
      console.log(`- Backend Node (PID ${d.liveApp.backendNode.pid}): ${d.liveApp.backendNode.rssMiB} MiB RSS, ${d.liveApp.backendNode.cpuPct}% CPU`);
    }
    if (d.liveApp.acpBridges.count > 0) {
      console.log(`- ACP MCP Bridges (${d.liveApp.acpBridges.count}): ${d.liveApp.acpBridges.totalRssMiB} MiB total RSS`);
    }
    if (d.artifacts.dmgs.length > 0) {
      console.log("");
      console.log("## Release DMG Artifacts");
      console.log("");
      for (const dmg of d.artifacts.dmgs) {
        console.log(`- ${dmg.file}: ${dmg.mib} MiB (${dmg.bytes} bytes)`);
      }
    }
  ' "$FINAL_JSON"
fi
