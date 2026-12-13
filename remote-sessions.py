import os, glob, sqlite3, datetime, json, sys, time, re

MODEL_ENUM_RE = re.compile(rb"MODEL_PLACEHOLDER_M\d+|MODEL_OPENAI_[A-Z0-9_]+")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CUSTOM_TITLES_PATH = os.path.join(BASE_DIR, "data", "custom_titles.json")
GLOBAL_MODEL_OVERRIDE_PATH = os.path.join(BASE_DIR, "data", "global_model_override.json")
CONV_DIR = os.path.expanduser("~/.gemini/antigravity-cli/conversations")
DB_PATH = os.path.expanduser("~/.gemini/antigravity-cli/conversation_summaries.db")

def format_time_ago(ts):
    if not ts:
        return ""
    now = time.time()
    diff = int(now - ts)
    if diff < 0:
        return "방금"
    if diff < 60:
        return "방금"
    diff_min = diff // 60
    if diff_min < 60:
        return f"{diff_min}m"
    diff_hour = diff_min // 60
    if diff_hour < 24:
        return f"{diff_hour}h"
    diff_day = diff_hour // 24
    if diff_day < 30:
        return f"{diff_day}d"
    diff_month = diff_day // 30
    return f"{diff_month}mo"

def load_custom_titles():
    if not os.path.exists(CUSTOM_TITLES_PATH):
        return {}
    try:
        with open(CUSTOM_TITLES_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                result = {}
                for k, v in data.items():
                    if isinstance(v, dict) and v.get("title"):
                        result[k] = v["title"]
                    elif isinstance(v, str) and v.strip():
                        result[k] = v.strip()
                return result
    except Exception:
        pass
    return {}

def _load_global_model_override():
    if not os.path.exists(GLOBAL_MODEL_OVERRIDE_PATH):
        return None
    try:
        with open(GLOBAL_MODEL_OVERRIDE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict) and data.get("model"):
                return data
    except Exception:
        pass
    return None

def _extract_active_model(db_path, mtime=None, override=None):
    if override and override.get("model") and override.get("updatedAt") and mtime is not None:
        if (mtime * 1000.0) <= float(override["updatedAt"]):
            return override["model"]
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=0.5)
        for row in conn.execute("SELECT * FROM gen_metadata ORDER BY rowid DESC LIMIT 20"):
            for val in row:
                blob = val if isinstance(val, bytes) else str(val).encode("utf-8", errors="ignore")
                found = MODEL_ENUM_RE.findall(blob)
                if found:
                    conn.close()
                    return found[-1].decode("ascii", errors="ignore")
        conn.close()
    except Exception:
        pass
    return override.get("model") if (override and override.get("model")) else None

def get_all_titles():
    titles = {}
    db_loaded = False
    if os.path.exists(DB_PATH):
        try:
            conn = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
            c = conn.cursor()
            for cid, title, status, steps, not_idle, ltime, parent_cid, depth, killed in c.execute(
                "SELECT conversation_id, title, status, step_count, not_fully_idle, last_modified_time, "
                "COALESCE(parent_conversation_id, ''), COALESCE(nesting_depth, 0), COALESCE(killed, 0) "
                "FROM conversation_summaries"
            ):
                is_running = (status == "CASCADE_RUN_STATUS_RUNNING") or bool(not_idle)
                titles[cid] = {
                    "title": title or "",
                    "status": status,
                    "steps": steps,
                    "isRunning": is_running,
                    "lastModified": ltime,
                    "parentConversationId": parent_cid or "",
                    "nestingDepth": int(depth or 0),
                    "killed": bool(killed),
                    "inDb": True
                }
            conn.close()
            db_loaded = True
        except Exception:
            pass

    # Persistent custom title priority override
    custom_titles = load_custom_titles()
    for cid, ctitle in custom_titles.items():
        if cid in titles:
            titles[cid]["title"] = ctitle
            titles[cid]["hasCustomTitle"] = True
        else:
            titles[cid] = {
                "title": ctitle,
                "status": "CASCADE_RUN_STATUS_IDLE",
                "steps": 0,
                "isRunning": False,
                "lastModified": None,
                "parentConversationId": "",
                "nestingDepth": 0,
                "killed": False,
                "inDb": False,
                "hasCustomTitle": True
            }

    return titles, db_loaded

def get_sessions():
    if not os.path.exists(CONV_DIR):
        return []

    titles, db_loaded = get_all_titles()
    global_override = _load_global_model_override()
    sessions = []
    now = time.time()
    for fpath in glob.glob(f"{CONV_DIR}/*.db"):
        fname = os.path.basename(fpath)
        cid = fname[:-3]
        try:
            mtime = os.path.getmtime(fpath)
            size_kb = os.path.getsize(fpath) // 1024
        except OSError:
            continue

        t_info = titles.get(cid)
        if t_info:
            # 서브에이전트(자식 세션)는 최상위 세션 목록에서 제외
            if (t_info.get("parentConversationId") or (t_info.get("nestingDepth") or 0) > 0) and not t_info.get("hasCustomTitle"):
                continue
            title = (t_info.get("title") or "").strip()
            if not title and (now - mtime) > 60:
                continue
        else:
            # summary DB에서 삭제된 고아 .db 파일은 목록에 되살리지 않음 (방금 생성된 60초 이내 세션만 예외)
            if db_loaded or size_kb < 500:
                if (now - mtime) > 60:
                    continue
            title = ""

        if not title:
            title = "Unnamed Session"

        dt = datetime.datetime.fromtimestamp(mtime).strftime("%m-%d %H:%M")
        time_ago = format_time_ago(mtime)
        is_running = t_info.get("isRunning", False) if t_info else False
        status = t_info.get("status", "CASCADE_RUN_STATUS_IDLE") if t_info else "CASCADE_RUN_STATUS_IDLE"
        # If DB marks as running but trajectory file has not been modified for > 120s, it is no longer actively running
        if (now - mtime) > 120:
            is_running = False
            if status == "CASCADE_RUN_STATUS_RUNNING":
                status = "CASCADE_RUN_STATUS_IDLE"
        # Recent if modified within 12 hours or today
        is_recent = (now - mtime) < 43200

        sessions.append({
            "cid": cid,
            "title": title,
            "mtime": mtime,
            "time_str": dt,
            "timeAgo": time_ago,
            "isRunning": is_running,
            "isRecent": is_recent,
            "status": status,
            "size_kb": size_kb,
            "steps": t_info.get("steps", 0) if t_info else 0,
            "activeModel": _extract_active_model(fpath, mtime=mtime, override=global_override)
        })

    sessions.sort(key=lambda x: x["mtime"], reverse=True)
    return sessions[:30]

if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--titles":
        titles_map, _ = get_all_titles()
        clean_titles = {cid: info for cid, info in titles_map.items() if info.get("title")}
        print(json.dumps(clean_titles, ensure_ascii=False))
    else:
        print(json.dumps(get_sessions(), ensure_ascii=False))
