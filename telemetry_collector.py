#!/usr/bin/env python3
"""Incremental telemetry collector & 24h SQLite store for N100 Session Manager."""

import argparse
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
import datetime
import glob
import hashlib
import json
import os
import re
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DEFAULT_DB_PATH = DATA_DIR / "telemetry.db"
DEFAULT_TRANSCRIPT_CACHE_PATH = DATA_DIR / "transcript_cache.json"
DEFAULT_PROC_STAT_LIVE_CACHE_PATH = DATA_DIR / "proc_stat_live.json"
DEFAULT_PROC_STAT_SNAP_CACHE_PATH = DATA_DIR / "proc_stat_snapshot.json"
DEFAULT_PROBE_CACHE_PATH = DATA_DIR / "free_llm_probe_cache.json"
DEFAULT_FREE_LLM_HISTORY_PATH = DATA_DIR / "free_llm_history.jsonl"

DEFAULT_ENV_PATH = Path.home() / ".config" / "jarvis-llm" / "free_keys.env"
DEFAULT_USAGE_LOG_PATH = Path.home() / ".config" / "jarvis-llm" / "usage.jsonl"
DEFAULT_CASUAL_QUOTA_PATH = Path("/home/ttolmany/scripts/kakao-jarvis-watcher/casual_quota.json")
DEFAULT_IMC_OUTBOX_DIR = Path("/home/ttolmany/gdrive/IMCv2/outbox")

KST = datetime.timezone(datetime.timedelta(hours=9))
UTC = datetime.timezone.utc
PROBE_CACHE_TTL_SEC = 60
RETENTION_SEC = 86400
STALE_RUNNING_SEC = 120
MODEL_ENUM_RE = re.compile(rb"MODEL_PLACEHOLDER_M\d+|MODEL_OPENAI_[A-Z0-9_]+")

DEFAULT_FREE_MODELS = {
    "gemini": "gemini-3.5-flash-lite",
    "groq": "qwen/qwen3.8-27b",
    "openrouter": "nvidia/nemotron-3.5-lightning:free",
    "nvidia_nim": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
}

ESTIMATED_DAILY_LIMITS = {
    "gemini": 1500,
    "groq": 1000,
    "openrouter": 50,
    "nvidia_nim": 1000,
}

MODEL_ALIASES = {
    "MODEL_PLACEHOLDER_M532": "Gemini 4 Neon",
    "MODEL_PLACEHOLDER_M531": "Gemini 4 Neon",
    "MODEL_PLACEHOLDER_M427": "Gemini 4 Carbon",
    "MODEL_PLACEHOLDER_M525": "Gemini 4 Hydrogen",
    "MODEL_PLACEHOLDER_M526": "Gemini 4 Hydrogen",
    "MODEL_PLACEHOLDER_M402": "Claude Opus 5.5",
    "MODEL_PLACEHOLDER_M403": "Claude Opus 5.5",
    "MODEL_PLACEHOLDER_M405": "Claude Sonnet 5.5",
    "MODEL_PLACEHOLDER_M318": "Gemini 3.8 Flash",
    "MODEL_PLACEHOLDER_M35": "Claude Sonnet 4.6",
    "MODEL_PLACEHOLDER_M26": "Claude Opus 4.6",
    "MODEL_OPENAI_GPT_OSS_120B_MEDIUM": "GPT-OSS 120B",
}

MODEL_CONTEXT_LIMITS = {
    "MODEL_PLACEHOLDER_M532": 1000000,
    "MODEL_PLACEHOLDER_M531": 1000000,
    "MODEL_PLACEHOLDER_M427": 1000000,
    "MODEL_PLACEHOLDER_M525": 1000000,
    "MODEL_PLACEHOLDER_M526": 1000000,
    "MODEL_PLACEHOLDER_M318": 1000000,
    "MODEL_PLACEHOLDER_M402": 200000,
    "MODEL_PLACEHOLDER_M403": 200000,
    "MODEL_PLACEHOLDER_M405": 200000,
    "MODEL_PLACEHOLDER_M35": 200000,
    "MODEL_PLACEHOLDER_M26": 200000,
}

MONITORED_SERVICES = [
    "session-manager-web.service",
    "antigravity-cli-daemon.service",
    "antigravity-cli-family-daemon.service",
    "rag-mcp.service",
    "imc-notify.service",
    "voice-server-agy.service",
    "jukgap-log.service",
    "jukgap-log-watch.service",
    "rdp-bridge.service",
    "rclone-gdrive.service",
    "nohmi-wiki-mount.service",
]


def _safe_int(val: Any, default: int = 0) -> int:
    if val is None or isinstance(val, bool):
        return default
    try:
        return int(val)
    except (ValueError, TypeError):
        return default


def _parse_to_epoch(ts_val: Any) -> float:
    if not ts_val:
        return 0.0
    if isinstance(ts_val, (int, float)) and not isinstance(ts_val, bool):
        return float(ts_val)
    s = str(ts_val).strip()
    if not s:
        return 0.0
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return dt.timestamp()
    except ValueError:
        return 0.0


def _read_json_safe(path: Path, default: Any) -> Any:
    try:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return default


def _write_json_atomic(path: Path, payload: Any) -> None:
    tmp_path: Optional[str] = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(path.parent),
            prefix=path.name + ".",
            suffix=".tmp",
            delete=False,
        ) as tf:
            tmp_path = tf.name
            json.dump(payload, tf, ensure_ascii=False)
        os.replace(tmp_path, path)
    except Exception:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _read_incremental_lines(
    path: str,
    cache_entry: Optional[Dict[str, Any]],
    initial_metrics: Dict[str, Any],
) -> Tuple[Dict[str, Any], List[str], bool]:
    """Read complete newline-terminated lines from last byte offset."""
    entry = dict(cache_entry or {})
    try:
        st = os.stat(path)
    except OSError:
        return entry, [], False

    inode = int(st.st_ino)
    size = int(st.st_size)
    offset = _safe_int(entry.get("offset"), 0)
    prev_inode = entry.get("inode")

    reset = False
    if prev_inode != inode or size < offset or "metrics" not in entry or not isinstance(entry.get("metrics"), dict):
        offset = 0
        reset = True
        metrics = json.loads(json.dumps(initial_metrics))
    else:
        metrics = json.loads(json.dumps(entry.get("metrics") or initial_metrics))

    if size == offset:
        entry.update({"inode": inode, "size": size, "offset": offset, "metrics": metrics})
        return entry, [], reset

    lines: List[str] = []
    new_offset = offset
    try:
        with open(path, "rb") as f:
            f.seek(offset)
            chunk = f.read()
        last_nl = chunk.rfind(b"\n")
        if last_nl >= 0:
            complete = chunk[: last_nl + 1]
            new_offset = offset + last_nl + 1
            for raw in complete.decode("utf-8", errors="replace").splitlines():
                s = raw.strip()
                if s:
                    lines.append(s)
    except OSError:
        pass

    entry.update({"inode": inode, "size": size, "offset": new_offset, "metrics": metrics})
    return entry, lines, reset


def parse_agy_transcript_incremental(
    path: str,
    cache_entry: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    initial = {
        "input_tokens": 0,
        "cache_read_tokens": 0,
        "output_tokens": 0,
        "context_tokens": 0,
        "turns": 0,
        "hourly_buckets": {},
    }
    if isinstance(cache_entry, dict) and isinstance(cache_entry.get("metrics"), dict) and "hourly_buckets" not in cache_entry["metrics"]:
        cache_entry = None
    entry, lines, _ = _read_incremental_lines(path, cache_entry, initial)
    m = dict(entry["metrics"])
    buckets = m.get("hourly_buckets")
    if not isinstance(buckets, dict):
        buckets = {}
    for raw in lines:
        try:
            obj = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        if obj.get("type") == "PLANNER_RESPONSE" or any(
            k in obj for k in ("input_tokens", "cache_read_tokens", "output_tokens")
        ):
            inp = _safe_int(obj.get("input_tokens"), 0)
            cache = _safe_int(obj.get("cache_read_tokens"), 0)
            out = _safe_int(obj.get("output_tokens"), 0)
            m["input_tokens"] = _safe_int(m.get("input_tokens"), 0) + inp
            m["cache_read_tokens"] = _safe_int(m.get("cache_read_tokens"), 0) + cache
            m["output_tokens"] = _safe_int(m.get("output_tokens"), 0) + out
            m["turns"] = _safe_int(m.get("turns"), 0) + 1
            if inp + cache > 0:
                m["context_tokens"] = inp + cache
            ts_ep = _parse_to_epoch(obj.get("created_at"))
            if ts_ep > 0 and (inp + cache + out) > 0:
                h_key = str(int(ts_ep // 3600))
                b = buckets.get(h_key) if isinstance(buckets.get(h_key), dict) else {"i": 0, "c": 0, "o": 0}
                b["i"] = _safe_int(b.get("i"), 0) + inp
                b["c"] = _safe_int(b.get("c"), 0) + cache
                b["o"] = _safe_int(b.get("o"), 0) + out
                buckets[h_key] = b
    if len(buckets) > 200:
        min_h = int(time.time() // 3600) - 192
        buckets = {k: v for k, v in buckets.items() if _safe_int(k, 0) >= min_h}
    m["hourly_buckets"] = buckets
    entry["metrics"] = m
    return entry, m


def parse_claude_jsonl_incremental(
    path: str,
    cache_entry: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    initial = {
        "input_tokens": 0,
        "cache_read_tokens": 0,
        "output_tokens": 0,
        "context_tokens": 0,
        "model": "",
        "turns": 0,
        "seen_msgs": {},
    }
    entry, lines, _ = _read_incremental_lines(path, cache_entry, initial)
    m = dict(entry["metrics"])
    seen = m.get("seen_msgs")
    if not isinstance(seen, dict):
        seen = {}
    for raw in lines:
        try:
            obj = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        msg = obj.get("message") if isinstance(obj.get("message"), dict) else {}
        model = msg.get("model") or obj.get("model")
        if model:
            m["model"] = str(model)
        usage = msg.get("usage") if isinstance(msg.get("usage"), dict) else obj.get("usage")
        if isinstance(usage, dict):
            inp_raw = _safe_int(usage.get("input_tokens"), 0)
            cache_create = _safe_int(usage.get("cache_creation_input_tokens"), 0)
            inp = inp_raw + cache_create
            cache = _safe_int(usage.get("cache_read_input_tokens") or usage.get("cache_read_tokens"), 0)
            out = _safe_int(usage.get("output_tokens"), 0)
            msg_id = msg.get("id") or obj.get("id")
            if isinstance(msg_id, str) and msg_id:
                prev = seen.get(msg_id)
                if isinstance(prev, list) and len(prev) == 3:
                    m["input_tokens"] = max(0, _safe_int(m.get("input_tokens"), 0) - _safe_int(prev[0], 0))
                    m["cache_read_tokens"] = max(0, _safe_int(m.get("cache_read_tokens"), 0) - _safe_int(prev[1], 0))
                    m["output_tokens"] = max(0, _safe_int(m.get("output_tokens"), 0) - _safe_int(prev[2], 0))
                else:
                    m["turns"] = _safe_int(m.get("turns"), 0) + 1
                seen[msg_id] = [inp, cache, out]
                if len(seen) > 300:
                    oldest_key = next(iter(seen))
                    seen.pop(oldest_key, None)
            else:
                m["turns"] = _safe_int(m.get("turns"), 0) + 1

            m["input_tokens"] = _safe_int(m.get("input_tokens"), 0) + inp
            m["cache_read_tokens"] = _safe_int(m.get("cache_read_tokens"), 0) + cache
            m["output_tokens"] = _safe_int(m.get("output_tokens"), 0) + out
            ctx = inp + cache
            if ctx > 0:
                m["context_tokens"] = ctx
    m["seen_msgs"] = seen
    entry["metrics"] = m
    return entry, m


def parse_codex_jsonl_incremental(
    path: str,
    cache_entry: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    initial = {
        "input_tokens": 0,
        "cache_read_tokens": 0,
        "output_tokens": 0,
        "context_tokens": 0,
        "context_limit": 200000,
        "model": "",
    }
    entry, lines, _ = _read_incremental_lines(path, cache_entry, initial)
    m = dict(entry["metrics"])
    for raw in lines:
        try:
            obj = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        payload = obj.get("payload") if isinstance(obj.get("payload"), dict) else {}
        if payload.get("model"):
            m["model"] = str(payload["model"])
        if obj.get("type") == "event_msg" and payload.get("type") == "token_count":
            info = payload.get("info") if isinstance(payload.get("info"), dict) else {}
            tot = info.get("total_token_usage") if isinstance(info.get("total_token_usage"), dict) else {}
            if tot:
                m["input_tokens"] = _safe_int(tot.get("input_tokens"), _safe_int(m.get("input_tokens"), 0))
                m["cache_read_tokens"] = _safe_int(tot.get("cached_input_tokens"), _safe_int(m.get("cache_read_tokens"), 0))
                m["output_tokens"] = _safe_int(tot.get("output_tokens"), _safe_int(m.get("output_tokens"), 0))
            last = info.get("last_token_usage") if isinstance(info.get("last_token_usage"), dict) else {}
            if last:
                ctx = _safe_int(last.get("input_tokens"), 0) + _safe_int(last.get("cached_input_tokens"), 0)
                if ctx > 0:
                    m["context_tokens"] = ctx
            win = _safe_int(info.get("model_context_window"), 0)
            if win > 0:
                m["context_limit"] = win
    entry["metrics"] = m
    return entry, m


def parse_gemini_cli_session(path: str, project_name: str = "") -> Dict[str, Any]:
    p = Path(path)
    data: Dict[str, Any] = {}
    msgs: List[Dict[str, Any]] = []
    if p.suffix.lower() == ".jsonl":
        msg_by_id: Dict[str, int] = {}
        try:
            with p.open("r", encoding="utf-8", errors="replace") as f:
                for raw in f:
                    raw = raw.strip()
                    if not raw:
                        continue
                    try:
                        obj = json.loads(raw)
                    except (ValueError, TypeError):
                        continue
                    if not isinstance(obj, dict):
                        continue
                    if obj.get("sessionId") and not data.get("sessionId"):
                        data["sessionId"] = obj["sessionId"]
                    if obj.get("lastUpdated"):
                        data["lastUpdated"] = obj["lastUpdated"]
                    if isinstance(obj.get("$set"), dict):
                        for k, v in obj["$set"].items():
                            data[k] = v
                        continue
                    if obj.get("type") or obj.get("tokens") or obj.get("content") is not None:
                        mid = obj.get("id")
                        if mid:
                            mid_str = str(mid)
                            if mid_str in msg_by_id:
                                msgs[msg_by_id[mid_str]] = obj
                            else:
                                msg_by_id[mid_str] = len(msgs)
                                msgs.append(obj)
                        else:
                            msgs.append(obj)
        except OSError:
            pass
    else:
        loaded = _read_json_safe(p, {})
        if isinstance(loaded, dict):
            data = loaded
        msgs = data.get("messages") if isinstance(data.get("messages"), list) else []
    inp = cache = out = ctx = 0
    model = ""
    for m in msgs:
        if not isinstance(m, dict):
            continue
        if m.get("model"):
            model = str(m["model"])
        tok = m.get("tokens") if isinstance(m.get("tokens"), dict) else {}
        if tok:
            ti = _safe_int(tok.get("input"), 0)
            tc_val = _safe_int(tok.get("cached"), 0)
            to = _safe_int(tok.get("output"), 0) + _safe_int(tok.get("thoughts"), 0)
            inp += ti
            cache += tc_val
            out += to
            if ti + tc_val > 0:
                ctx = ti + tc_val
    st_size = 0
    st_mtime = 0.0
    try:
        st = p.stat()
        st_size = st.st_size
        st_mtime = st.st_mtime
    except OSError:
        pass
    sid = str(data.get("sessionId") or p.stem)
    updated_at = str(data.get("lastUpdated") or (datetime.datetime.fromtimestamp(st_mtime, KST).isoformat() if st_mtime else ""))
    updated_ep = _parse_to_epoch(updated_at) or st_mtime
    label_proj = f"[{project_name}] " if project_name else ""
    return {
        "id": sid,
        "source": "gemini_cli",
        "title": f"{label_proj}{sid[:12]}",
        "status": "idle",
        "steps": len(msgs),
        "model": model or "Gemini CLI",
        "inputTokens": inp,
        "cacheReadTokens": cache,
        "outputTokens": out,
        "contextTokens": ctx,
        "contextLimit": 1000000,
        "diskMb": round(st_size / (1024 * 1024), 2),
        "rssMb": 0.0,
        "updatedAt": updated_at,
        "updatedAtEpoch": updated_ep,
        "clickable": False,
    }


def _accumulate_opencode_msg(msg_data: Any, acc: Dict[str, Any]) -> None:
    if not isinstance(msg_data, dict):
        return
    acc["steps"] += 1
    model = msg_data.get("modelID") or msg_data.get("model")
    if model:
        acc["model"] = str(model)
    tok = msg_data.get("tokens")
    if not isinstance(tok, dict):
        return
    cache = tok.get("cache") if isinstance(tok.get("cache"), dict) else {}
    ti = _safe_int(tok.get("input"), 0) + _safe_int(cache.get("write"), 0)
    tc_val = _safe_int(cache.get("read"), 0)
    to = _safe_int(tok.get("output"), 0) + _safe_int(tok.get("reasoning"), 0)
    acc["input"] += ti
    acc["cache"] += tc_val
    acc["output"] += to
    if ti + tc_val > 0:
        acc["context"] = ti + tc_val


def collect_opencode_sessions(root: Path) -> List[Dict[str, Any]]:
    sessions: List[Dict[str, Any]] = []
    # 1) SQLite store (opencode.db) if present — read-only, session & message tables only
    db_path = root / "opencode.db"
    if db_path.exists():
        try:
            con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
            cols = [r[1] for r in con.execute("PRAGMA table_info(session)").fetchall()]
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            has_msg = "message" in tables
            if "id" in cols:
                title_col = "title" if "title" in cols else "id"
                upd_col = "time_updated" if "time_updated" in cols else ("updated_at" if "updated_at" in cols else "0")
                parent_filter = "WHERE parent_id IS NULL OR parent_id = ''" if "parent_id" in cols else ""
                sess_rows = con.execute(
                    f"SELECT id, {title_col}, {upd_col} FROM session {parent_filter} ORDER BY {upd_col} DESC LIMIT 20"
                ).fetchall()
                db_mb = round(db_path.stat().st_size / (1024 * 1024), 2)
                for sid, title, upd in sess_rows:
                    acc = {"input": 0, "cache": 0, "output": 0, "context": 0, "steps": 0, "model": "OpenCode"}
                    if has_msg:
                        for (raw_data,) in con.execute(
                            "SELECT data FROM message WHERE session_id = ? ORDER BY time_created ASC", (sid,)
                        ):
                            try:
                                _accumulate_opencode_msg(json.loads(raw_data), acc)
                            except (ValueError, TypeError):
                                continue
                    ep = float(upd or 0) / 1000.0 if float(upd or 0) > 1e12 else float(upd or 0)
                    sessions.append({
                        "id": str(sid),
                        "source": "opencode",
                        "title": str(title or sid),
                        "status": "idle",
                        "steps": acc["steps"],
                        "model": acc["model"],
                        "inputTokens": acc["input"],
                        "cacheReadTokens": acc["cache"],
                        "outputTokens": acc["output"],
                        "contextTokens": acc["context"],
                        "contextLimit": 200000,
                        "diskMb": db_mb,
                        "rssMb": 0.0,
                        "updatedAt": datetime.datetime.fromtimestamp(ep, KST).isoformat() if ep > 0 else "",
                        "updatedAtEpoch": ep,
                        "clickable": False,
                    })
            con.close()
            if sessions:
                return sessions
        except Exception:
            pass

    # 2) JSON storage fallback (storage/session/*/*.json + storage/message/<sid>/*.json)
    for fp in sorted(glob.glob(str(root / "storage/session/*/*.json")), key=os.path.getmtime, reverse=True)[:20]:
        p = Path(fp)
        data = _read_json_safe(p, {})
        if not isinstance(data, dict):
            continue
        sid = str(data.get("id") or p.stem)
        acc = {"input": 0, "cache": 0, "output": 0, "context": 0, "steps": 0, "model": str(data.get("model") or "OpenCode")}
        msg_dir = root / "storage" / "message" / sid
        if msg_dir.is_dir():
            for mf in sorted(msg_dir.glob("*.json"), key=os.path.getmtime):
                _accumulate_opencode_msg(_read_json_safe(mf, {}), acc)
        t_obj = data.get("time") if isinstance(data.get("time"), dict) else {}
        raw_upd = t_obj.get("updated") or p.stat().st_mtime
        ep = float(raw_upd) / 1000.0 if float(raw_upd) > 1e12 else float(raw_upd)
        sessions.append({
            "id": sid,
            "source": "opencode",
            "title": str(data.get("title") or p.stem),
            "status": "idle",
            "steps": acc["steps"],
            "model": acc["model"],
            "inputTokens": acc["input"],
            "cacheReadTokens": acc["cache"],
            "outputTokens": acc["output"],
            "contextTokens": acc["context"],
            "contextLimit": 200000,
            "diskMb": round(p.stat().st_size / (1024 * 1024), 2),
            "rssMb": 0.0,
            "updatedAt": datetime.datetime.fromtimestamp(ep, KST).isoformat() if ep > 0 else "",
            "updatedAtEpoch": ep,
            "clickable": False,
        })
    return sessions


def _extract_agy_model(conv_db_path: Path) -> str:
    if not conv_db_path.exists():
        return "MODEL_PLACEHOLDER_M526"
    try:
        con = sqlite3.connect(f"file:{conv_db_path}?mode=ro", uri=True, timeout=1)
        for row in con.execute("SELECT * FROM gen_metadata ORDER BY rowid DESC LIMIT 10"):
            for val in row:
                blob = val if isinstance(val, bytes) else str(val).encode("utf-8", errors="ignore")
                found = MODEL_ENUM_RE.findall(blob)
                if found:
                    con.close()
                    return found[-1].decode("ascii", errors="ignore")
        con.close()
    except Exception:
        pass
    return "MODEL_PLACEHOLDER_M526"


def _friendly_model_name(model_id: str) -> str:
    return MODEL_ALIASES.get(model_id, model_id or "Unknown")


def _model_group(model_id: str) -> str:
    mid = (model_id or "").upper()
    if any(k in mid for k in ("M402", "M403", "M405", "M35", "M26", "OPENAI", "CLAUDE", "GPT")):
        return "claude_gpt"
    return "gemini"


def _context_limit_for_model(model_id: str) -> int:
    if model_id in MODEL_CONTEXT_LIMITS:
        return MODEL_CONTEXT_LIMITS[model_id]
    low = (model_id or "").lower()
    if "gemini" in low or "m318" in low or "m53" in low or "m52" in low or "m427" in low:
        return 1000000
    return 200000


def _read_process_list() -> List[Dict[str, Any]]:
    procs: List[Dict[str, Any]] = []
    try:
        out = subprocess.check_output(
            ["ps", "-eo", "pid,comm,rss,%cpu,args", "--sort=-rss"],
            text=True,
            timeout=2,
            stderr=subprocess.DEVNULL,
        )
        for line in out.splitlines()[1:]:
            parts = line.strip().split(None, 4)
            if len(parts) < 5:
                continue
            try:
                procs.append({
                    "pid": int(parts[0]),
                    "comm": parts[1],
                    "rssMb": round(int(parts[2]) / 1024.0, 1),
                    "cpuPct": float(parts[3]),
                    "args": parts[4],
                })
            except ValueError:
                continue
    except Exception:
        pass
    return procs


def _map_process_rss(procs: List[Dict[str, Any]]) -> Tuple[Dict[str, float], Dict[str, float]]:
    by_cid: Dict[str, float] = {}
    by_kind: Dict[str, float] = {"agy": 0.0, "claude": 0.0, "codex": 0.0}
    cid_re = re.compile(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")
    for p in procs:
        args = p["args"]
        comm = p["comm"].lower()
        rss = p["rssMb"]
        matched = cid_re.search(args)
        if matched and ("agy" in args or "antigravity" in args):
            cid = matched.group(1)
            by_cid[cid] = round(by_cid.get(cid, 0.0) + rss, 1)
        if "agy" in comm or "antigravity" in args:
            by_kind["agy"] = round(by_kind["agy"] + rss, 1)
        elif comm == "claude" or "/claude" in args:
            by_kind["claude"] = round(by_kind["claude"] + rss, 1)
        elif "codex" in comm or "codex" in args:
            by_kind["codex"] = round(by_kind["codex"] + rss, 1)
    return by_cid, by_kind


def _collect_agy_root_sessions(
    cli_root: Path,
    source_label: str,
    cache: Dict[str, Any],
    rss_by_cid: Dict[str, float],
    now_ts: float,
) -> List[Dict[str, Any]]:
    sessions: List[Dict[str, Any]] = []
    db_path = cli_root / "conversation_summaries.db"
    if not db_path.exists():
        return sessions
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
        rows = con.execute(
            "SELECT conversation_id, title, status, step_count, not_fully_idle, last_modified_time, "
            "COALESCE(parent_conversation_id, ''), COALESCE(nesting_depth, 0), COALESCE(killed, 0) "
            "FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 80"
        ).fetchall()
        con.close()
    except Exception:
        return sessions

    for cid, title, status, steps, not_idle, ltime, parent_cid, depth, killed in rows:
        if killed or parent_cid or _safe_int(depth, 0) > 0:
            continue
        t_path = cli_root / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl"
        conv_db = cli_root / "conversations" / f"{cid}.db"

        t_metrics = {"input_tokens": 0, "cache_read_tokens": 0, "output_tokens": 0, "context_tokens": 0}
        disk_bytes = 0
        latest_mtime = 0.0
        if t_path.exists():
            try:
                st = t_path.stat()
                disk_bytes += st.st_size
                latest_mtime = max(latest_mtime, st.st_mtime)
            except OSError:
                pass
            cache_key = f"agy:{t_path}"
            new_entry, t_metrics = parse_agy_transcript_incremental(str(t_path), cache.get(cache_key))
            cache[cache_key] = new_entry
        if conv_db.exists():
            try:
                st = conv_db.stat()
                disk_bytes += st.st_size
                latest_mtime = max(latest_mtime, st.st_mtime)
            except OSError:
                pass

        model_enum = _extract_agy_model(conv_db)
        is_running = (status == "CASCADE_RUN_STATUS_RUNNING") or (
            bool(not_idle) and latest_mtime > 0 and (now_ts - latest_mtime) <= STALE_RUNNING_SEC
        )
        updated_epoch = _parse_to_epoch(ltime) or latest_mtime
        sessions.append({
            "id": cid,
            "source": source_label,
            "title": (title or "").strip() or f"세션 {cid[:8]}",
            "status": "running" if is_running else "idle",
            "steps": _safe_int(steps, 0),
            "model": _friendly_model_name(model_enum),
            "modelGroup": _model_group(model_enum),
            "hourlyBuckets": t_metrics.get("hourly_buckets") if isinstance(t_metrics.get("hourly_buckets"), dict) else {},
            "inputTokens": _safe_int(t_metrics.get("input_tokens"), 0),
            "cacheReadTokens": _safe_int(t_metrics.get("cache_read_tokens"), 0),
            "outputTokens": _safe_int(t_metrics.get("output_tokens"), 0),
            "contextTokens": _safe_int(t_metrics.get("context_tokens"), 0),
            "contextLimit": _context_limit_for_model(model_enum),
            "diskMb": round(disk_bytes / (1024 * 1024), 2),
            "rssMb": rss_by_cid.get(cid, 0.0),
            "updatedAt": str(ltime or ""),
            "updatedAtEpoch": updated_epoch,
            "clickable": source_label == "agy",
        })
    return sessions


def collect_sessions(
    cache_path: Path = DEFAULT_TRANSCRIPT_CACHE_PATH,
    procs: Optional[List[Dict[str, Any]]] = None,
    errors: Optional[List[Dict[str, str]]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, float]]:
    cache = _read_json_safe(cache_path, {})
    if not isinstance(cache, dict):
        cache = {}

    if procs is None:
        procs = _read_process_list()
    rss_by_cid, rss_by_kind = _map_process_rss(procs)
    now_ts = time.time()

    sessions: List[Dict[str, Any]] = []
    try:
        sessions.extend(_collect_agy_root_sessions(Path.home() / ".gemini/antigravity-cli", "agy", cache, rss_by_cid, now_ts))
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "sessions.agy", "message": str(exc)})

    try:
        fam_root = Path.home() / "family-env/.gemini/antigravity-cli"
        if fam_root.exists():
            sessions.extend(_collect_agy_root_sessions(fam_root, "family", cache, rss_by_cid, now_ts))
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "sessions.family", "message": str(exc)})

    # Claude Code sessions
    try:
        cl_files = sorted(
            glob.glob(str(Path.home() / ".claude/projects/*/*.jsonl")),
            key=os.path.getmtime,
            reverse=True,
        )[:25]
        for fp in cl_files:
            p = Path(fp)
            cache_key = f"claude:{fp}"
            new_entry, cm = parse_claude_jsonl_incremental(fp, cache.get(cache_key))
            cache[cache_key] = new_entry
            st = p.stat()
            proj_name = p.parent.name.replace("-home-ttolmany-", "").replace("-home-ttolmany", "~") or "claude"
            sessions.append({
                "id": p.stem,
                "source": "claude",
                "title": f"[{proj_name}] {p.stem[:8]}",
                "status": "idle",
                "steps": _safe_int(cm.get("turns"), 0),
                "model": cm.get("model") or "Claude Code",
                "inputTokens": _safe_int(cm.get("input_tokens"), 0),
                "cacheReadTokens": _safe_int(cm.get("cache_read_tokens"), 0),
                "outputTokens": _safe_int(cm.get("output_tokens"), 0),
                "contextTokens": _safe_int(cm.get("context_tokens"), 0),
                "contextLimit": 200000,
                "diskMb": round(st.st_size / (1024 * 1024), 2),
                "rssMb": 0.0,
                "updatedAt": datetime.datetime.fromtimestamp(st.st_mtime, KST).isoformat(),
                "updatedAtEpoch": float(st.st_mtime),
                "clickable": False,
            })
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "sessions.claude", "message": str(exc)})

    # Codex sessions
    try:
        cx_files = sorted(
            glob.glob(str(Path.home() / ".codex/sessions/**/*.jsonl"), recursive=True),
            key=os.path.getmtime,
            reverse=True,
        )[:15]
        for fp in cx_files:
            p = Path(fp)
            cache_key = f"codex:{fp}"
            new_entry, xm = parse_codex_jsonl_incremental(fp, cache.get(cache_key))
            cache[cache_key] = new_entry
            st = p.stat()
            sessions.append({
                "id": p.stem,
                "source": "codex",
                "title": p.stem,
                "status": "idle",
                "steps": 0,
                "model": xm.get("model") or "Codex",
                "inputTokens": _safe_int(xm.get("input_tokens"), 0),
                "cacheReadTokens": _safe_int(xm.get("cache_read_tokens"), 0),
                "outputTokens": _safe_int(xm.get("output_tokens"), 0),
                "contextTokens": _safe_int(xm.get("context_tokens"), 0),
                "contextLimit": _safe_int(xm.get("context_limit"), 200000),
                "diskMb": round(st.st_size / (1024 * 1024), 2),
                "rssMb": 0.0,
                "updatedAt": datetime.datetime.fromtimestamp(st.st_mtime, KST).isoformat(),
                "updatedAtEpoch": float(st.st_mtime),
                "clickable": False,
            })
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "sessions.codex", "message": str(exc)})

    # Gemini CLI sessions (~/.gemini and /tmp/gemini-cli-home/.gemini: *.json + session-*.jsonl)
    try:
        g_roots = [Path.home() / ".gemini", Path("/tmp/gemini-cli-home/.gemini")]
        g_candidates: List[str] = []
        for g_root in g_roots:
            g_candidates.extend(glob.glob(str(g_root / "tmp/*/chats/*.json")))
            g_candidates.extend(glob.glob(str(g_root / "tmp/*/chats/session-*.jsonl")))
        g_files = sorted(set(g_candidates), key=os.path.getmtime, reverse=True)[:20]
        seen_g_ids = set()
        for fp in g_files:
            proj = Path(fp).parent.parent.name
            gs = parse_gemini_cli_session(fp, project_name=proj)
            if gs["id"] not in seen_g_ids:
                seen_g_ids.add(gs["id"])
                sessions.append(gs)
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "sessions.gemini_cli", "message": str(exc)})

    # OpenCode sessions (~/.local/share/opencode and /tmp/opencode-cli-home/.local/share/opencode)
    try:
        oc_roots = [
            Path.home() / ".local/share/opencode",
            Path("/tmp/opencode-cli-home/.local/share/opencode"),
        ]
        seen_oc_ids = set()
        for oc_root in oc_roots:
            if oc_root.exists():
                for oc_sess in collect_opencode_sessions(oc_root):
                    if oc_sess["id"] not in seen_oc_ids:
                        seen_oc_ids.add(oc_sess["id"])
                        sessions.append(oc_sess)
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "sessions.opencode", "message": str(exc)})

    _write_json_atomic(cache_path, cache)
    sessions.sort(key=lambda s: (s.get("status") == "running", float(s.get("updatedAtEpoch") or 0.0)), reverse=True)
    return sessions, rss_by_kind


def _read_cpu_pct(proc_cache_path: Path = DEFAULT_PROC_STAT_LIVE_CACHE_PATH) -> float:
    def _sample() -> Tuple[int, int]:
        with open("/proc/stat", "r", encoding="utf-8") as f:
            parts = f.readline().split()[1:]
        nums = [int(x) for x in parts[:8]]
        idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
        total = sum(nums)
        return total, idle

    try:
        prev = _read_json_safe(proc_cache_path, None)
        total1, idle1 = _sample()
        now = time.time()
        if not prev or (now - float(prev.get("ts") or 0)) > 120:
            time.sleep(0.12)
            total2, idle2 = _sample()
            dt = total2 - total1
            di = idle2 - idle1
            pct = round(max(0.0, min(100.0, (1.0 - (di / dt)) * 100.0)), 1) if dt > 0 else 0.0
            _write_json_atomic(proc_cache_path, {"ts": time.time(), "total": total2, "idle": idle2, "lastPct": pct})
            return pct
        dt = total1 - _safe_int(prev.get("total"), 0)
        di = idle1 - _safe_int(prev.get("idle"), 0)
        if dt <= 0:
            return float(prev.get("lastPct") or 0.0)
        pct = round(max(0.0, min(100.0, (1.0 - (di / dt)) * 100.0)), 1)
        _write_json_atomic(proc_cache_path, {"ts": now, "total": total1, "idle": idle1, "lastPct": pct})
        return pct
    except Exception:
        return 0.0


def _df_single(target: str) -> Tuple[Dict[str, Any], Optional[Dict[str, str]]]:
    try:
        out = subprocess.check_output(["df", "-k", target], text=True, timeout=1.5, stderr=subprocess.DEVNULL)
        lines = out.strip().splitlines()
        if len(lines) >= 2:
            cols = lines[1].split()
            total_gb = round(int(cols[1]) / (1024 * 1024), 1)
            used_gb = round(int(cols[2]) / (1024 * 1024), 1)
            pct = float(cols[4].rstrip("%"))
            return {"mount": target, "totalGb": total_gb, "usedGb": used_gb, "usedPct": pct, "healthy": True}, None
    except Exception as exc:
        return {"mount": target, "totalGb": 0, "usedGb": 0, "usedPct": 0, "healthy": False}, {
            "section": f"system.disk:{target}",
            "message": str(exc),
        }
    return {"mount": target, "totalGb": 0, "usedGb": 0, "usedPct": 0, "healthy": False}, None


def collect_system_health(
    procs: Optional[List[Dict[str, Any]]] = None,
    errors: Optional[List[Dict[str, str]]] = None,
    proc_cache_path: Path = DEFAULT_PROC_STAT_LIVE_CACHE_PATH,
) -> Dict[str, Any]:
    cpu_pct = _read_cpu_pct(proc_cache_path)
    load_avg = [0.0, 0.0, 0.0]
    try:
        parts = Path("/proc/loadavg").read_text(encoding="utf-8").split()
        load_avg = [float(parts[0]), float(parts[1]), float(parts[2])]
    except Exception:
        pass

    temp_c = None
    try:
        fallback_temp = None
        for tpath in sorted(glob.glob("/sys/class/thermal/thermal_zone*/temp")):
            zdir = os.path.dirname(tpath)
            ztype = Path(zdir, "type").read_text(encoding="utf-8").strip()
            val = round(int(Path(tpath).read_text(encoding="utf-8").strip()) / 1000.0, 1)
            if ztype == "x86_pkg_temp":
                temp_c = val
                break
            if fallback_temp is None:
                fallback_temp = val
        if temp_c is None:
            temp_c = fallback_temp
    except Exception:
        pass

    mem = {"totalMb": 0.0, "usedMb": 0.0, "availableMb": 0.0, "usedPct": 0.0}
    swap = {"totalMb": 0.0, "usedMb": 0.0, "usedPct": 0.0}
    try:
        info = {}
        for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
            k, v = line.split(":", 1)
            info[k.strip()] = int(v.strip().split()[0])
        mt = info.get("MemTotal", 0) / 1024.0
        ma = info.get("MemAvailable", 0) / 1024.0
        mu = max(0.0, mt - ma)
        mem = {
            "totalMb": round(mt, 1),
            "usedMb": round(mu, 1),
            "availableMb": round(ma, 1),
            "usedPct": round((mu / mt) * 100.0, 1) if mt > 0 else 0.0,
        }
        st = info.get("SwapTotal", 0) / 1024.0
        sf = info.get("SwapFree", 0) / 1024.0
        su = max(0.0, st - sf)
        swap = {
            "totalMb": round(st, 1),
            "usedMb": round(su, 1),
            "usedPct": round((su / st) * 100.0, 1) if st > 0 else 0.0,
        }
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "system.mem", "message": str(exc)})

    disks: List[Dict[str, Any]] = []
    targets = ["/", "/home/ttolmany/gdrive", "/home/ttolmany/nohmi_llmwiki"]
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [pool.submit(_df_single, t) for t in targets]
        for t, fut in zip(targets, futures):
            try:
                d_row, err_row = fut.result(timeout=2.0)
                disks.append(d_row)
                if err_row and errors is not None:
                    errors.append(err_row)
            except Exception as exc:
                disks.append({"mount": t, "totalGb": 0, "usedGb": 0, "usedPct": 0, "healthy": False})
                if errors is not None:
                    errors.append({"section": f"system.disk:{t}", "message": str(exc)})

    services: List[Dict[str, Any]] = []
    try:
        out = subprocess.check_output(
            ["systemctl", "--user", "list-units", "--type=service", "--all", "--no-pager", "--plain", "--no-legend"],
            text=True,
            timeout=2,
            stderr=subprocess.DEVNULL,
        )
        unit_map = {}
        for line in out.splitlines():
            cols = line.split(None, 4)
            if len(cols) >= 4:
                unit_map[cols[0]] = {"load": cols[1], "active": cols[2], "sub": cols[3]}
        for svc in MONITORED_SERVICES:
            st_info = unit_map.get(svc, {"load": "not-found", "active": "unknown", "sub": "unknown"})
            services.append({
                "name": svc.replace(".service", ""),
                "active": st_info["active"],
                "sub": st_info["sub"],
                "healthy": st_info["active"] == "active" and st_info["sub"] == "running",
            })
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "system.systemd", "message": str(exc)})

    if procs is None:
        procs = _read_process_list()
    top_processes = [
        {"pid": p["pid"], "comm": p["comm"], "rssMb": p["rssMb"], "cpuPct": p["cpuPct"]}
        for p in procs[:10]
    ]

    return {
        "cpuPct": cpu_pct,
        "loadAvg": load_avg,
        "tempC": temp_c,
        "mem": mem,
        "swap": swap,
        "disks": disks,
        "services": services,
        "topProcesses": top_processes,
    }


def _load_env_metadata_only(env_path: Path) -> Tuple[bool, bool, Dict[str, str], Dict[str, str]]:
    """Read free_keys.env in memory + explicit os.environ overrides."""
    raw_vals: Dict[str, str] = {}
    env_exists = env_path.exists()
    if env_exists:
        try:
            for line in env_path.read_text(encoding="utf-8").splitlines():
                s = line.strip()
                if not s or s.startswith("#") or "=" not in s:
                    continue
                k, v = s.split("=", 1)
                raw_vals[k.strip()] = v.strip().strip('"').strip("'")
        except OSError:
            pass

    for key in (
        "USE_FREE_LLM",
        "GEMINI_API_KEY",
        "GEMINI_MODEL",
        "GROQ_API_KEY",
        "GROQ_MODEL",
        "OPENROUTER_API_KEY",
        "OPENROUTER_MODEL",
        "NVIDIA_NIM_API_KEY",
        "NVIDIA_NIM_MODEL",
    ):
        if os.environ.get(key):
            raw_vals[key] = os.environ[key]

    enabled = raw_vals.get("USE_FREE_LLM", "false").strip().lower() in ("1", "true", "yes", "on")
    keys = {
        "gemini": raw_vals.get("GEMINI_API_KEY", ""),
        "groq": raw_vals.get("GROQ_API_KEY", ""),
        "openrouter": raw_vals.get("OPENROUTER_API_KEY", ""),
        "nvidia_nim": raw_vals.get("NVIDIA_NIM_API_KEY", ""),
    }
    models = {
        "gemini": raw_vals.get("GEMINI_MODEL") or DEFAULT_FREE_MODELS["gemini"],
        "groq": raw_vals.get("GROQ_MODEL") or DEFAULT_FREE_MODELS["groq"],
        "openrouter": raw_vals.get("OPENROUTER_MODEL") or DEFAULT_FREE_MODELS["openrouter"],
        "nvidia_nim": raw_vals.get("NVIDIA_NIM_MODEL") or DEFAULT_FREE_MODELS["nvidia_nim"],
    }
    return env_exists, enabled, keys, models


def _default_http_get(url: str, headers: Dict[str, str], timeout: int = 3) -> Tuple[int, Dict[str, Any]]:
    req_headers = {"User-Agent": "N100-Session-Manager-Telemetry/1.0"}
    req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            return int(resp.status), json.loads(body) if body else {}
    except urllib.error.HTTPError as e:
        return int(e.code), {}
    except Exception:
        return 0, {}


def _keys_fingerprint(keys: Dict[str, str]) -> str:
    joined = "|".join(f"{k}:{hashlib.sha256((keys.get(k) or '').encode('utf-8')).hexdigest()[:8]}" for k in sorted(keys))
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()[:16]


def _probe_free_providers(
    keys: Dict[str, str],
    probe_cache_path: Path,
    refresh_probes: bool,
    http_get_fn: Callable[[str, Dict[str, str], int], Tuple[int, Dict[str, Any]]],
    now_ts: int,
) -> Dict[str, Dict[str, Any]]:
    fp = _keys_fingerprint(keys)
    cached = _read_json_safe(probe_cache_path, {})
    if (
        not refresh_probes
        and isinstance(cached, dict)
        and cached.get("fingerprint") == fp
        and (now_ts - _safe_int(cached.get("ts"), 0)) < PROBE_CACHE_TTL_SEC
        and isinstance(cached.get("probes"), dict)
    ):
        return cached["probes"]

    specs = {
        "gemini": ("https://generativelanguage.googleapis.com/v1beta/models", lambda k: {"x-goog-api-key": k}),
        "groq": ("https://api.groq.com/openai/v1/models", lambda k: {"Authorization": f"Bearer {k}"}),
        "openrouter": ("https://openrouter.ai/api/v1/key", lambda k: {"Authorization": f"Bearer {k}"}),
        "nvidia_nim": ("https://integrate.api.nvidia.com/v1/models", lambda k: {"Authorization": f"Bearer {k}"}),
    }

    def _run_one(pid: str, url: str, hdr_fn: Callable[[str], Dict[str, str]]) -> Tuple[str, Dict[str, Any]]:
        api_key = keys.get(pid, "")
        if not api_key:
            return pid, {"ok": False, "httpStatus": 0, "checkedAt": now_ts, "data": {}}
        try:
            code, body = http_get_fn(url, hdr_fn(api_key), 3)
        except Exception:
            return pid, {"ok": False, "httpStatus": 0, "checkedAt": now_ts, "data": {}}
        safe_data: Dict[str, Any] = {}
        if pid == "openrouter" and code == 200 and isinstance(body, dict) and isinstance(body.get("data"), dict):
            d = body["data"]
            safe_data = {
                "usage": d.get("usage"),
                "usageDaily": d.get("usage_daily"),
                "usageMonthly": d.get("usage_monthly"),
                "limit": d.get("limit"),
                "limitRemaining": d.get("limit_remaining"),
                "isFreeTier": bool(d.get("is_free_tier")),
                "rateLimit": d.get("rate_limit") if isinstance(d.get("rate_limit"), dict) else {},
            }
        return pid, {
            "ok": 200 <= _safe_int(code, 0) < 300,
            "httpStatus": _safe_int(code, 0),
            "checkedAt": now_ts,
            "data": safe_data,
        }

    probes: Dict[str, Dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pid: pool.submit(_run_one, pid, url, hdr_fn) for pid, (url, hdr_fn) in specs.items()}
        for pid, fut in futs.items():
            try:
                _, res_obj = fut.result(timeout=4.0)
                probes[pid] = res_obj
            except Exception:
                probes[pid] = {"ok": False, "httpStatus": 0, "checkedAt": now_ts, "data": {}}

    _write_json_atomic(probe_cache_path, {"ts": now_ts, "fingerprint": fp, "probes": probes})
    return probes


def collect_free_llm_status(
    env_path: Path = DEFAULT_ENV_PATH,
    usage_log_path: Path = DEFAULT_USAGE_LOG_PATH,
    probe_cache_path: Path = DEFAULT_PROBE_CACHE_PATH,
    casual_quota_path: Path = DEFAULT_CASUAL_QUOTA_PATH,
    refresh_probes: bool = False,
    http_get_fn: Optional[Callable[[str, Dict[str, str], int], Tuple[int, Dict[str, Any]]]] = None,
    now_ts: Optional[int] = None,
) -> Dict[str, Any]:
    ts = int(now_ts if now_ts is not None else time.time())
    today_kst = datetime.datetime.fromtimestamp(ts, KST).strftime("%Y-%m-%d")
    env_exists, enabled, keys, models = _load_env_metadata_only(Path(env_path))

    get_fn = http_get_fn or _default_http_get
    probes = _probe_free_providers(keys, Path(probe_cache_path), refresh_probes, get_fn, ts)

    stats: Dict[str, Dict[str, Any]] = {
        pid: {
            "callsToday": 0,
            "errorsToday": 0,
            "tokensToday": 0,
            "lastRateLimit": {},
            "last429At": None,
            "lastCallAt": None,
        }
        for pid in ("gemini", "groq", "openrouter", "nvidia_nim")
    }
    if Path(usage_log_path).exists():
        try:
            with open(usage_log_path, "r", encoding="utf-8", errors="replace") as f:
                for raw in f:
                    s = raw.strip()
                    if not s:
                        continue
                    try:
                        ev = json.loads(s)
                    except ValueError:
                        continue
                    if not isinstance(ev, dict):
                        continue
                    pid = ev.get("provider")
                    if pid not in stats:
                        continue
                    ev_ts = _safe_int(ev.get("ts"), 0)
                    ev_day = datetime.datetime.fromtimestamp(ev_ts, KST).strftime("%Y-%m-%d") if ev_ts > 0 else ""
                    if ev_day == today_kst:
                        stats[pid]["callsToday"] += 1
                        stats[pid]["tokensToday"] += _safe_int(ev.get("totalTokens"), 0)
                        if not ev.get("ok"):
                            stats[pid]["errorsToday"] += 1
                    if ev_ts > 0 and (stats[pid]["lastCallAt"] is None or ev_ts > stats[pid]["lastCallAt"]):
                        stats[pid]["lastCallAt"] = ev_ts
                        if isinstance(ev.get("rateLimit"), dict) and ev["rateLimit"]:
                            stats[pid]["lastRateLimit"] = ev["rateLimit"]
                    if _safe_int(ev.get("httpStatus"), 0) == 429 and ev_ts > 0:
                        if stats[pid]["last429At"] is None or ev_ts > stats[pid]["last429At"]:
                            stats[pid]["last429At"] = ev_ts
        except OSError:
            pass

    labels = {
        "gemini": "Google Gemini (Free)",
        "groq": "Groq",
        "openrouter": "OpenRouter (:free)",
        "nvidia_nim": "NVIDIA NIM",
    }
    providers_out: List[Dict[str, Any]] = []
    for pid in ("gemini", "groq", "openrouter", "nvidia_nim"):
        configured = bool(keys.get(pid))
        pr = probes.get(pid, {})
        st_row = stats[pid]
        rl = st_row["lastRateLimit"]
        recent_429 = st_row["last429At"] is not None and (ts - st_row["last429At"]) < 300

        if not configured:
            status = "unconfigured"
        elif pr.get("httpStatus") == 429 or recent_429:
            status = "rate_limited"
        elif pr.get("ok"):
            status = "ready"
        else:
            status = "error"

        est_limit = ESTIMATED_DAILY_LIMITS[pid]
        remaining_pct = round(max(0.0, (est_limit - st_row["callsToday"]) / est_limit * 100.0), 1)
        source_type = "local_estimated"
        remaining_limit = None
        limit_total = est_limit
        usage_daily = None

        if pid == "openrouter" and pr.get("ok") and pr.get("data"):
            d = pr["data"]
            source_type = "measured"
            limit_total = d.get("limit")
            remaining_limit = d.get("limitRemaining")
            usage_daily = d.get("usageDaily")
            if isinstance(limit_total, (int, float)) and limit_total > 0 and isinstance(remaining_limit, (int, float)):
                remaining_pct = round(max(0.0, min(100.0, (remaining_limit / limit_total) * 100.0)), 1)
            else:
                limit_total = est_limit
                source_type = "local_estimated"
        elif rl and ("remainingRequests" in rl or "remainingTokens" in rl):
            source_type = "header_cached"
            lim_req = _safe_int(rl.get("limitRequests"), 0)
            rem_req = _safe_int(rl.get("remainingRequests"), -1)
            if lim_req > 0 and rem_req >= 0:
                limit_total = lim_req
                remaining_limit = rem_req
                remaining_pct = round(max(0.0, min(100.0, (rem_req / lim_req) * 100.0)), 1)

        providers_out.append({
            "id": pid,
            "name": labels[pid],
            "configured": configured,
            "status": status,
            "httpStatus": _safe_int(pr.get("httpStatus"), 0),
            "model": models[pid],
            "sourceType": source_type,
            "callsToday": st_row["callsToday"],
            "errorsToday": st_row["errorsToday"],
            "tokensToday": st_row["tokensToday"],
            "estimatedDailyLimit": est_limit,
            "limitTotal": limit_total,
            "remainingLimit": remaining_limit,
            "remainingPct": remaining_pct,
            "usageDaily": usage_daily,
            "rateLimit": rl,
            "lastCallAt": st_row["lastCallAt"],
            "last429At": st_row["last429At"],
            "checkedAt": pr.get("checkedAt"),
        })

    casual = {"date": today_kst, "used": 0, "limit": 10, "remaining": 10}
    if Path(casual_quota_path).exists():
        cq = _read_json_safe(Path(casual_quota_path), {})
        if isinstance(cq, dict):
            used = _safe_int(cq.get("used"), 0) if cq.get("date") == today_kst else 0
            casual = {
                "date": today_kst,
                "used": max(0, used),
                "limit": 10,
                "remaining": max(0, 10 - max(0, used)),
            }

    return {
        "enabled": enabled,
        "envPathExists": env_exists,
        "fallbackOrder": ["gemini", "groq", "openrouter", "nvidia_nim"],
        "providers": providers_out,
        "casualQuota": casual,
    }


def _check_tcp(host: str, port: int, timeout: float = 0.8) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _run_with_timeout(fn: Callable[[], Any], timeout: float, default: Any) -> Any:
    with ThreadPoolExecutor(max_workers=1) as pool:
        fut = pool.submit(fn)
        try:
            return fut.result(timeout=timeout)
        except (FutureTimeout, Exception):
            return default


def _scan_imc_channels() -> List[Dict[str, Any]]:
    imc_channels: List[Dict[str, Any]] = []
    now_ts = time.time()
    if not DEFAULT_IMC_OUTBOX_DIR.is_dir():
        return imc_channels
    for d in sorted(DEFAULT_IMC_OUTBOX_DIR.iterdir()):
        if not d.is_dir():
            continue
        latest_mtime = 0.0
        count_24h = 0
        try:
            for f in d.iterdir():
                if not f.is_file():
                    continue
                mt = f.stat().st_mtime
                if mt > latest_mtime:
                    latest_mtime = mt
                if (now_ts - mt) <= 86400:
                    count_24h += 1
        except OSError:
            pass
        imc_channels.append({
            "sender": d.name,
            "count24h": count_24h,
            "lastActivityAt": datetime.datetime.fromtimestamp(latest_mtime, KST).isoformat() if latest_mtime else None,
        })
    return imc_channels


def collect_integrations(
    procs: Optional[List[Dict[str, Any]]] = None,
    errors: Optional[List[Dict[str, str]]] = None,
    refresh_probes: bool = False,
    services: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    if procs is None:
        procs = _read_process_list()
    all_args = "\n".join(p["args"] for p in procs)
    svc_healthy = {s.get("name"): bool(s.get("healthy")) for s in (services or [])}

    # MCP servers
    mcps: List[Dict[str, Any]] = []
    try:
        mcp_dir = Path.home() / ".gemini/antigravity-cli/mcp"
        if mcp_dir.is_dir():
            rag_up = svc_healthy.get("rag-mcp")
            for entry in sorted(mcp_dir.iterdir()):
                if not entry.is_dir():
                    continue
                name = entry.name
                healthy = True
                detail = "configured"
                if name == "rag":
                    healthy = rag_up if rag_up is not None else _check_tcp("127.0.0.1", 8791)
                    detail = "localhost:8791"
                elif name == "law-apt":
                    detail = "stdio/local"
                mcps.append({"name": name, "healthy": healthy, "detail": detail})
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "integrations.mcps", "message": str(exc)})

    # Parallel network/mount/IMC checks with timeout protection against FUSE hang
    with ThreadPoolExecutor(max_workers=6) as pool:
        f_v1 = pool.submit(_check_tcp, "100.88.152.120", 8787)
        f_v2 = pool.submit(_check_tcp, "100.88.152.120", 8788)
        f_ts = pool.submit(
            subprocess.check_output,
            ["ip", "-o", "-4", "addr", "show", "tailscale0"],
            text=True,
            timeout=1.5,
            stderr=subprocess.DEVNULL,
        )
        f_gd = pool.submit(os.path.ismount, "/home/ttolmany/gdrive")
        f_nw = pool.submit(os.path.ismount, "/home/ttolmany/nohmi_llmwiki")
        f_imc = pool.submit(_scan_imc_channels)

        def _safe_res(fut, timeout=1.5, default=False):
            try:
                return fut.result(timeout=timeout)
            except Exception:
                return default

        v1_up = ("voice-server/venv" in all_args) or bool(_safe_res(f_v1, 1.2, False))
        v2_up = bool(svc_healthy.get("voice-server-agy")) or ("voice-server-agy" in all_args) or bool(_safe_res(f_v2, 1.2, False))
        imc_up = bool(svc_healthy.get("imc-notify")) or ("imc-notify" in all_args) or ("imc_notify" in all_args)
        ts_out = _safe_res(f_ts, 1.5, "")
        ts_ok = isinstance(ts_out, str) and ("100." in ts_out)
        gd_ok = bool(_safe_res(f_gd, 1.5, False))
        nw_ok = bool(_safe_res(f_nw, 1.5, False))
        imc_channels = _safe_res(f_imc, 2.0, [])
        if not isinstance(imc_channels, list):
            imc_channels = []

    gemini_cli_bin = any((p / "gemini").exists() for p in (Path.home() / ".local/bin", Path.home() / ".npm-global/bin", Path("/usr/local/bin")))
    opencode_bin = any((p / "opencode").exists() for p in (Path.home() / ".local/bin", Path.home() / ".npm-global/bin", Path("/usr/local/bin")))
    gemini_cli_up = any(("@google/gemini-cli" in p["args"]) or ("bundle/gemini.js" in p["args"]) or p["comm"] == "gemini" for p in procs)
    opencode_up = any(("opencode-ai" in p["args"]) or ("bin/opencode" in p["args"]) or p["comm"] == "opencode" for p in procs)

    external_ai = [
        {"name": "voice-server (Claude)", "endpoint": "100.88.152.120:8787", "healthy": v1_up},
        {"name": "voice-server-agy (피클 아이유)", "endpoint": "100.88.152.120:8788", "healthy": v2_up},
        {"name": "codex-session-bridge", "endpoint": "/opt/codex-session-bridge", "healthy": "codex-session-bridge" in all_args},
        {"name": "imc-notify", "endpoint": "IMC Inbox Watcher", "healthy": imc_up},
        {"name": "gemini-cli", "endpoint": "설치됨 (대기)" if gemini_cli_bin and not gemini_cli_up else ("실행중" if gemini_cli_up else "미설치"), "healthy": gemini_cli_bin or gemini_cli_up},
        {"name": "opencode-ai", "endpoint": "설치됨 (대기)" if opencode_bin and not opencode_up else ("실행중" if opencode_up else "미설치"), "healthy": opencode_bin or opencode_up},
    ]

    infra = [
        {"name": "Tailscale", "healthy": ts_ok, "detail": "tailscale0" if ts_ok else "offline"},
        {"name": "rclone gdrive", "healthy": gd_ok, "detail": "~/gdrive"},
        {"name": "rclone nohmi_wiki", "healthy": nw_ok, "detail": "~/nohmi_llmwiki"},
    ]

    try:
        free_llm = collect_free_llm_status(refresh_probes=refresh_probes)
    except Exception as exc:
        if errors is not None:
            errors.append({"section": "integrations.freeLlm", "message": str(exc)})
        free_llm = {
            "enabled": False,
            "envPathExists": False,
            "fallbackOrder": ["gemini", "groq", "openrouter", "nvidia_nim"],
            "providers": [],
            "casualQuota": {"date": datetime.datetime.now(KST).strftime("%Y-%m-%d"), "used": 0, "limit": 10, "remaining": 10},
        }

    return {
        "quotas": [],
        "freeLlm": free_llm,
        "mcps": mcps,
        "externalAi": external_ai,
        "imcChannels": imc_channels,
        "infra": infra,
    }


def _ensure_db(conn: sqlite3.Connection) -> None:
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS system_metrics ("
        "ts INTEGER PRIMARY KEY, cpu_pct REAL, mem_used_mb REAL, mem_total_mb REAL, temp_c REAL, load_1m REAL)"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS token_metrics ("
        "ts INTEGER PRIMARY KEY, total_input INTEGER, total_cache_read INTEGER, total_output INTEGER, active_sessions INTEGER)"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS free_llm_metrics ("
        "ts INTEGER PRIMARY KEY, total_calls_today INTEGER, total_tokens_today INTEGER, ok_providers INTEGER, limited_providers INTEGER)"
    )


def record_snapshot(
    db_path: str,
    now_ts: int,
    system_row: Dict[str, Any],
    token_row: Dict[str, Any],
    free_llm_row: Optional[Dict[str, Any]] = None,
) -> None:
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=5)
    try:
        _ensure_db(conn)
        conn.execute(
            "INSERT OR REPLACE INTO system_metrics (ts, cpu_pct, mem_used_mb, mem_total_mb, temp_c, load_1m) VALUES (?, ?, ?, ?, ?, ?)",
            (
                int(now_ts),
                float(system_row.get("cpu_pct") or 0.0),
                float(system_row.get("mem_used_mb") or 0.0),
                float(system_row.get("mem_total_mb") or 0.0),
                system_row.get("temp_c"),
                float(system_row.get("load_1m") or 0.0),
            ),
        )
        conn.execute(
            "INSERT OR REPLACE INTO token_metrics (ts, total_input, total_cache_read, total_output, active_sessions) VALUES (?, ?, ?, ?, ?)",
            (
                int(now_ts),
                int(token_row.get("total_input") or 0),
                int(token_row.get("total_cache_read") or 0),
                int(token_row.get("total_output") or 0),
                int(token_row.get("active_sessions") or 0),
            ),
        )
        if free_llm_row is not None:
            conn.execute(
                "INSERT OR REPLACE INTO free_llm_metrics (ts, total_calls_today, total_tokens_today, ok_providers, limited_providers) VALUES (?, ?, ?, ?, ?)",
                (
                    int(now_ts),
                    int(free_llm_row.get("total_calls_today") or 0),
                    int(free_llm_row.get("total_tokens_today") or 0),
                    int(free_llm_row.get("ok_providers") or 0),
                    int(free_llm_row.get("limited_providers") or 0),
                ),
            )
        cutoff = int(now_ts) - RETENTION_SEC
        conn.execute("DELETE FROM system_metrics WHERE ts < ?", (cutoff,))
        conn.execute("DELETE FROM token_metrics WHERE ts < ?", (cutoff,))
        conn.execute("DELETE FROM free_llm_metrics WHERE ts < ?", (cutoff,))
        conn.commit()
    finally:
        conn.close()


def query_history(
    db_path: str,
    range_key: str = "24h",
    now_ts: Optional[int] = None,
) -> Dict[str, List[Dict[str, Any]]]:
    if not os.path.exists(db_path):
        return {"system": [], "tokens": [], "freeLlm": []}
    ts = int(now_ts if now_ts is not None else time.time())
    windows = {"1h": 3600, "6h": 21600, "24h": 86400}
    since = ts - windows.get(range_key, 86400)

    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
    conn.row_factory = sqlite3.Row
    try:
        sys_rows = [dict(r) for r in conn.execute("SELECT * FROM system_metrics WHERE ts >= ? ORDER BY ts ASC", (since,))]
        tok_rows = [dict(r) for r in conn.execute("SELECT * FROM token_metrics WHERE ts >= ? ORDER BY ts ASC", (since,))]
        free_rows: List[Dict[str, Any]] = []
        try:
            free_rows = [dict(r) for r in conn.execute("SELECT * FROM free_llm_metrics WHERE ts >= ? ORDER BY ts ASC", (since,))]
        except sqlite3.OperationalError:
            pass
        return {"system": sys_rows, "tokens": tok_rows, "freeLlm": free_rows}
    finally:
        conn.close()



FREE_LLM_ROUTING_WINDOWS = {"1h": 3600, "6h": 21600, "24h": 86400}


def _routing_empty(range_key: str) -> Dict[str, Any]:
    return {
        "range": range_key if range_key in FREE_LLM_ROUTING_WINDOWS else "24h",
        "total": 0,
        "success": 0,
        "fallback": 0,
        "fallbackRate": 0.0,
        "fallbackRatePct": 0.0,
        "avgDurationMs": 0,
        "totalDurationMs": 0,
        "maxDurationMs": 0,
        "byClassification": {},
        "byEngine": {},
        "byApprovalMode": {},
        "byFallbackReason": {},
        "changedFiles": {"created": 0, "modified": 0, "deleted": 0},
        "recent": [],
    }


def _routing_ts_sec(value: Any) -> float:
    """History timestamps are epoch ms; tolerate epoch s and ISO strings."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        v = float(value)
        return v / 1000.0 if v > 1e11 else v
    return _parse_to_epoch(value)


def _routing_str(value: Any, limit: int = 120) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text[:limit] if text else None


def _routing_changed_files(value: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    src = value if isinstance(value, dict) else {}
    for kind in ("created", "modified", "deleted"):
        names = src.get(kind) if isinstance(src.get(kind), list) else []
        clean = [str(n)[:200] for n in names if isinstance(n, (str, os.PathLike))][:20]
        out[kind] = clean
        out[kind + "Count"] = len(names)
    return out


def collect_free_llm_routing(
    range_key: str = "24h",
    history_path: Optional[Any] = None,
    now_ts: Optional[float] = None,
) -> Dict[str, Any]:
    """Aggregate data/free_llm_history.jsonl into dashboard metadata.

    Only routing metadata is returned: requestText/responseText/handoff and
    other raw prompt/response fields are never copied into the payload.
    Broken lines and entries without a usable timestamp are skipped; a
    missing/empty file yields a zeroed structure.
    """
    range_key = range_key if range_key in FREE_LLM_ROUTING_WINDOWS else "24h"
    result = _routing_empty(range_key)
    path = Path(history_path) if history_path is not None else DEFAULT_FREE_LLM_HISTORY_PATH
    if not path.exists():
        return result
    now = float(now_ts) if now_ts is not None else time.time()
    since = now - FREE_LLM_ROUTING_WINDOWS[range_key]
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return result

    entries: List[Dict[str, Any]] = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            entry = json.loads(line)
        except (ValueError, TypeError):
            continue
        if not isinstance(entry, dict):
            continue
        ts_sec = _routing_ts_sec(entry.get("timestamp"))
        if not ts_sec or ts_sec < since or ts_sec > now + 300:
            continue
        entries.append({**entry, "_ts_sec": ts_sec})
    entries.sort(key=lambda e: e["_ts_sec"])

    durations: List[int] = []
    for entry in entries:
        status = _routing_str(entry.get("status")) or "unknown"
        is_fallback = bool(entry.get("fallback")) or status == "fallback"
        is_success = status == "success" and not is_fallback
        duration = max(0, _safe_int(entry.get("durationMs"), 0))
        durations.append(duration)
        result["total"] += 1
        result["success"] += 1 if is_success else 0
        result["fallback"] += 1 if is_fallback else 0
        result["totalDurationMs"] += duration
        result["maxDurationMs"] = max(result["maxDurationMs"], duration)

        classification = _routing_str(entry.get("classification")) or "unknown"
        cls = result["byClassification"].setdefault(
            classification,
            {"total": 0, "success": 0, "fallback": 0, "fallbackRatePct": 0.0,
             "totalDurationMs": 0, "avgDurationMs": 0},
        )
        cls["total"] += 1
        cls["success"] += 1 if is_success else 0
        cls["fallback"] += 1 if is_fallback else 0
        cls["totalDurationMs"] += duration

        reason = _routing_str(entry.get("fallbackReason"))
        if is_fallback and reason:
            result["byFallbackReason"][reason] = result["byFallbackReason"].get(reason, 0) + 1

        changed = _routing_changed_files(entry.get("changedFiles"))
        for kind in ("created", "modified", "deleted"):
            result["changedFiles"][kind] += changed[kind + "Count"]

        attempts = entry.get("attempts") if isinstance(entry.get("attempts"), list) else []
        # Entries without attempts still count toward engine/approval buckets.
        attempt_rows = [a for a in attempts if isinstance(a, dict)] or [{
            "engine": entry.get("engine"), "model": entry.get("model"),
            "ok": is_success, "reason": reason, "durationMs": duration,
            "approvalMode": entry.get("approvalMode"),
            "toolCallCount": entry.get("toolCallCount"),
        }]
        clean_attempts = []
        for att in attempt_rows:
            engine = _routing_str(att.get("engine")) or "unknown"
            approval = _routing_str(att.get("approvalMode")) or "none"
            att_duration = max(0, _safe_int(att.get("durationMs"), 0))
            att_ok = bool(att.get("ok"))
            att_reason = _routing_str(att.get("reason"))
            eng = result["byEngine"].setdefault(
                engine,
                {"attempts": 0, "success": 0, "failure": 0, "totalDurationMs": 0,
                 "avgDurationMs": 0, "byReason": {}, "models": {}},
            )
            eng["attempts"] += 1
            eng["success"] += 1 if att_ok else 0
            eng["failure"] += 0 if att_ok else 1
            eng["totalDurationMs"] += att_duration
            if not att_ok and att_reason:
                eng["byReason"][att_reason] = eng["byReason"].get(att_reason, 0) + 1
            model = _routing_str(att.get("model"), 160)
            if model:
                eng["models"][model] = eng["models"].get(model, 0) + 1
            appr = result["byApprovalMode"].setdefault(
                approval, {"attempts": 0, "success": 0, "failure": 0, "totalDurationMs": 0, "avgDurationMs": 0}
            )
            appr["attempts"] += 1
            appr["success"] += 1 if att_ok else 0
            appr["failure"] += 0 if att_ok else 1
            appr["totalDurationMs"] += att_duration
            clean_attempts.append({
                "engine": engine if engine != "unknown" else None,
                "model": model,
                "ok": att_ok,
                "reason": att_reason,
                "durationMs": att_duration,
                "approvalMode": None if approval == "none" else approval,
                "toolCallCount": att.get("toolCallCount") if isinstance(att.get("toolCallCount"), int) else None,
            })

        ts_ms = int(entry["_ts_sec"] * 1000)
        result["recent"].append({
            "timestampMs": ts_ms,
            "timestamp": datetime.datetime.fromtimestamp(entry["_ts_sec"], KST).isoformat(),
            "session": _routing_str(entry.get("session"), 64),
            "classification": classification,
            "status": status,
            "engine": _routing_str(entry.get("engine")),
            "model": _routing_str(entry.get("model"), 160),
            "provider": _routing_str(entry.get("provider")),
            "approvalMode": _routing_str(entry.get("approvalMode")),
            "fallback": is_fallback,
            "fallbackReason": reason,
            "durationMs": duration,
            "toolCallCount": entry.get("toolCallCount") if isinstance(entry.get("toolCallCount"), int) else None,
            "attempts": clean_attempts,
            "changedFiles": changed,
        })

    total = result["total"]
    if total:
        result["fallbackRate"] = round(result["fallback"] / total, 4)
        result["fallbackRatePct"] = round(result["fallback"] / total * 100, 1)
        result["avgDurationMs"] = int(round(sum(durations) / total))
    for cls in result["byClassification"].values():
        if cls["total"]:
            cls["fallbackRatePct"] = round(cls["fallback"] / cls["total"] * 100, 1)
            cls["avgDurationMs"] = int(round(cls["totalDurationMs"] / cls["total"]))
    for bucket in list(result["byEngine"].values()) + list(result["byApprovalMode"].values()):
        if bucket["attempts"]:
            bucket["avgDurationMs"] = int(round(bucket["totalDurationMs"] / bucket["attempts"]))
    result["recent"] = result["recent"][-20:][::-1]
    return result


def collect_live_dashboard(
    range_key: str = "24h",
    refresh_probes: bool = False,
    is_snapshot: bool = False,
    free_llm_history_path: Optional[Any] = None,
) -> Dict[str, Any]:
    errors: List[Dict[str, str]] = []
    procs = _read_process_list()
    proc_cache = DEFAULT_PROC_STAT_SNAP_CACHE_PATH if is_snapshot else DEFAULT_PROC_STAT_LIVE_CACHE_PATH

    sessions: List[Dict[str, Any]] = []
    try:
        sessions, _ = collect_sessions(procs=procs, errors=errors)
    except Exception as exc:
        errors.append({"section": "sessions", "message": str(exc)})

    system: Dict[str, Any] = {
        "cpuPct": 0.0,
        "loadAvg": [0.0, 0.0, 0.0],
        "tempC": None,
        "mem": {"totalMb": 0.0, "usedMb": 0.0, "availableMb": 0.0, "usedPct": 0.0},
        "swap": {"totalMb": 0.0, "usedMb": 0.0, "usedPct": 0.0},
        "disks": [],
        "services": [],
        "topProcesses": [],
    }
    try:
        system = collect_system_health(procs=procs, errors=errors, proc_cache_path=proc_cache)
    except Exception as exc:
        errors.append({"section": "system", "message": str(exc)})

    integrations: Dict[str, Any] = {
        "quotas": [],
        "freeLlm": {"enabled": False, "envPathExists": False, "fallbackOrder": [], "providers": [], "casualQuota": {"used": 0, "limit": 10, "remaining": 10}},
        "mcps": [],
        "externalAi": [],
        "imcChannels": [],
        "infra": [],
    }
    try:
        integrations = collect_integrations(
            procs=procs,
            errors=errors,
            refresh_probes=refresh_probes,
            services=system.get("services"),
        )
    except Exception as exc:
        errors.append({"section": "integrations", "message": str(exc)})

    history: Dict[str, Any] = {"range": range_key, "system": [], "tokens": [], "freeLlm": []}
    try:
        history = {"range": range_key, **query_history(str(DEFAULT_DB_PATH), range_key)}
    except Exception as exc:
        errors.append({"section": "history", "message": str(exc)})

    try:
        free_llm_routing = collect_free_llm_routing(
            range_key=range_key, history_path=free_llm_history_path
        )
    except Exception as exc:
        errors.append({"section": "freeLlmRouting", "message": str(exc)})
        free_llm_routing = _routing_empty(range_key)

    total_inp = sum(s["inputTokens"] for s in sessions)
    total_cache = sum(s["cacheReadTokens"] for s in sessions)
    total_out = sum(s["outputTokens"] for s in sessions)
    active_sessions = sum(1 for s in sessions if s["status"] == "running")

    services = system.get("services") or []
    free_providers = integrations["freeLlm"]["providers"]
    free_ready = sum(1 for p in free_providers if p["status"] == "ready")
    free_calls = sum(p["callsToday"] for p in free_providers)
    free_tokens = sum(p["tokensToday"] for p in free_providers)

    kpis = {
        "totalSessions": len(sessions),
        "activeSessions": active_sessions,
        "totalInputTokens": total_inp,
        "totalCacheReadTokens": total_cache,
        "totalOutputTokens": total_out,
        "cpuPct": system["cpuPct"],
        "tempC": system["tempC"],
        "memUsedMb": system["mem"]["usedMb"],
        "memTotalMb": system["mem"]["totalMb"],
        "servicesHealthy": sum(1 for s in services if s["healthy"]),
        "servicesTotal": len(services),
        "freeLlmEnabled": integrations["freeLlm"]["enabled"],
        "freeLlmReadyCount": free_ready,
        "freeLlmTotalCount": len(free_providers),
        "freeLlmCallsToday": free_calls,
        "freeLlmTokensToday": free_tokens,
    }

    return {
        "generatedAt": datetime.datetime.now(KST).isoformat(),
        "kpis": kpis,
        "history": history,
        "sessions": sessions,
        "system": system,
        "integrations": integrations,
        "freeLlmRouting": free_llm_routing,
        "errors": errors,
    }


def run_snapshot() -> None:
    now_ts = int(time.time())
    data = collect_live_dashboard(range_key="1h", refresh_probes=False, is_snapshot=True)
    k = data["kpis"]
    sys_row = {
        "cpu_pct": k["cpuPct"],
        "mem_used_mb": k["memUsedMb"],
        "mem_total_mb": k["memTotalMb"],
        "temp_c": k["tempC"],
        "load_1m": data["system"]["loadAvg"][0] if data["system"]["loadAvg"] else 0.0,
    }
    tok_row = {
        "total_input": k["totalInputTokens"],
        "total_cache_read": k["totalCacheReadTokens"],
        "total_output": k["totalOutputTokens"],
        "active_sessions": k["activeSessions"],
    }
    limited = sum(1 for p in data["integrations"]["freeLlm"]["providers"] if p["status"] == "rate_limited")
    free_row = {
        "total_calls_today": k["freeLlmCallsToday"],
        "total_tokens_today": k["freeLlmTokensToday"],
        "ok_providers": k["freeLlmReadyCount"],
        "limited_providers": limited,
    }
    record_snapshot(str(DEFAULT_DB_PATH), now_ts, sys_row, tok_row, free_row)


def main() -> int:
    parser = argparse.ArgumentParser(description="N100 Telemetry Collector")
    parser.add_argument("--live", action="store_true", help="Output live dashboard JSON")
    parser.add_argument("--snapshot", action="store_true", help="Record 1 snapshot into telemetry.db")
    parser.add_argument("--range", default="24h", choices=["1h", "6h", "24h"])
    parser.add_argument("--refresh-probes", action="store_true", help="Bypass 60s probe cache")
    args = parser.parse_args()

    if args.snapshot:
        run_snapshot()
        return 0
    payload = collect_live_dashboard(range_key=args.range, refresh_probes=args.refresh_probes, is_snapshot=False)
    print(json.dumps(payload, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
