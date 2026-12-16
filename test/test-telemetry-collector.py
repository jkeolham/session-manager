import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import telemetry_collector as tc


class TestTelemetryCollector(unittest.TestCase):
    def test_incremental_agy_transcript_and_truncation_reset(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "transcript.jsonl"
            lines = [
                json.dumps({"type": "USER_INPUT", "content": "hi"}),
                json.dumps({
                    "type": "PLANNER_RESPONSE",
                    "input_tokens": 100,
                    "cache_read_tokens": 400,
                    "output_tokens": 50,
                }),
            ]
            p.write_text("\n".join(lines) + "\n", encoding="utf-8")

            entry, m1 = tc.parse_agy_transcript_incremental(str(p), {})
            self.assertEqual(m1["input_tokens"], 100)
            self.assertEqual(m1["cache_read_tokens"], 400)
            self.assertEqual(m1["output_tokens"], 50)
            self.assertEqual(m1["context_tokens"], 500)

            with p.open("a", encoding="utf-8") as f:
                f.write(json.dumps({
                    "type": "PLANNER_RESPONSE",
                    "input_tokens": 200,
                    "cache_read_tokens": 800,
                    "output_tokens": 80,
                }) + "\n")
                f.write('{"type": "PLANNER_RESPONSE", "broken": ')

            entry2, m2 = tc.parse_agy_transcript_incremental(str(p), entry)
            self.assertEqual(m2["input_tokens"], 300)
            self.assertEqual(m2["cache_read_tokens"], 1200)
            self.assertEqual(m2["output_tokens"], 130)
            self.assertEqual(m2["context_tokens"], 1000)

            p.write_text(
                json.dumps({
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-12-13T05:00:00Z",
                    "input_tokens": 10,
                    "cache_read_tokens": 20,
                    "output_tokens": 5,
                }) + "\n",
                encoding="utf-8",
            )
            entry3, m3 = tc.parse_agy_transcript_incremental(str(p), entry2)
            self.assertEqual(m3["input_tokens"], 10)
            self.assertEqual(m3["context_tokens"], 30)
            self.assertTrue(isinstance(m3.get("hourly_buckets"), dict) and len(m3["hourly_buckets"]) == 1)

    def test_claude_and_codex_parsers(self):
        with tempfile.TemporaryDirectory() as tmp:
            cl = Path(tmp) / "claude.jsonl"
            cl.write_text(
                "\n".join([
                    json.dumps({
                        "message": {
                            "id": "msg_1",
                            "model": "claude-sonnet-4-6",
                            "usage": {
                                "input_tokens": 50,
                                "cache_read_input_tokens": 150,
                                "output_tokens": 25,
                            },
                        }
                    }),
                    # Same message.id emitted again for tool_use block -> must NOT double-count
                    json.dumps({
                        "message": {
                            "id": "msg_1",
                            "model": "claude-sonnet-4-6",
                            "usage": {
                                "input_tokens": 50,
                                "cache_read_input_tokens": 150,
                                "cache_creation_input_tokens": 20,
                                "output_tokens": 35,
                            },
                        }
                    }),
                ]) + "\n",
                encoding="utf-8",
            )
            _, cm = tc.parse_claude_jsonl_incremental(str(cl), {})
            self.assertEqual(cm["input_tokens"], 70)
            self.assertEqual(cm["cache_read_tokens"], 150)
            self.assertEqual(cm["output_tokens"], 35)
            self.assertEqual(cm["context_tokens"], 220)
            self.assertEqual(cm["model"], "claude-sonnet-4-6")

            cx = Path(tmp) / "codex.jsonl"
            cx.write_text(
                json.dumps({
                    "type": "event_msg",
                    "payload": {
                        "type": "token_count",
                        "info": {
                            "total_token_usage": {
                                "input_tokens": 1000,
                                "cached_input_tokens": 800,
                                "output_tokens": 120,
                            },
                            "last_token_usage": {
                                "input_tokens": 300,
                                "cached_input_tokens": 200,
                            },
                            "model_context_window": 200000,
                        },
                    },
                }) + "\n",
                encoding="utf-8",
            )
            _, xm = tc.parse_codex_jsonl_incremental(str(cx), {})
            self.assertEqual(xm["input_tokens"], 1000)
            self.assertEqual(xm["cache_read_tokens"], 800)
            self.assertEqual(xm["output_tokens"], 120)
            self.assertEqual(xm["context_tokens"], 500)
            self.assertEqual(xm["context_limit"], 200000)

    def test_corrupted_field_types_and_model_aliases_and_utc_sort(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "bad_types.jsonl"
            p.write_text(
                "\n".join([
                    json.dumps({"type": "PLANNER_RESPONSE", "input_tokens": "N/A", "cache_read_tokens": {}, "output_tokens": None}),
                    json.dumps({"type": "PLANNER_RESPONSE", "input_tokens": 15, "cache_read_tokens": 25, "output_tokens": 5}),
                ]) + "\n",
                encoding="utf-8",
            )
            _, m = tc.parse_agy_transcript_incremental(str(p), {})
            self.assertEqual(m["input_tokens"], 15)
            self.assertEqual(m["output_tokens"], 5)

            # Usage log with invalid field types must not crash collect_free_llm_status
            tmp_path = Path(tmp)
            env_path = tmp_path / "free_keys.env"
            env_path.write_text("USE_FREE_LLM=true\n", encoding="utf-8")
            usage_path = tmp_path / "usage.jsonl"
            usage_path.write_text(
                json.dumps({"ts": "bad_ts", "provider": "gemini", "totalTokens": "bad_tok", "httpStatus": "oops"}) + "\n",
                encoding="utf-8",
            )
            res = tc.collect_free_llm_status(
                env_path=env_path,
                usage_log_path=usage_path,
                probe_cache_path=tmp_path / "probe.json",
                casual_quota_path=tmp_path / "casual.json",
                http_get_fn=lambda u, h, t: (200, {}),
                now_ts=1700000000,
            )
            self.assertIn("providers", res)

            # Modern model aliases & 1M context limit for Gemini 4
            self.assertIn("Gemini 4", tc._friendly_model_name("MODEL_PLACEHOLDER_M525"))
            self.assertEqual(tc._context_limit_for_model("MODEL_PLACEHOLDER_M525"), 1000000)
            self.assertIn("Claude Opus 5.5", tc._friendly_model_name("MODEL_PLACEHOLDER_M402"))

            # UTC vs KST timestamp normalization: 01:00 UTC == 10:00 KST, so 10:05 KST > 01:00 UTC
            t_utc = tc._parse_to_epoch("2026-12-13 01:00:00+00:00")
            t_kst = tc._parse_to_epoch("2026-12-13T10:05:00+09:00")
            self.assertGreater(t_kst, t_utc)

    def test_parallel_probe_isolation_and_timeout_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            env_path = tmp_path / "free_keys.env"
            env_path.write_text("USE_FREE_LLM=true\nGEMINI_API_KEY=k1\nGROQ_API_KEY=k2\n", encoding="utf-8")
            import time as _time

            def slow_or_failing_get(url, headers, timeout):
                if "groq" in url:
                    raise RuntimeError("boom")
                _time.sleep(0.05)
                return 200, {}

            res = tc.collect_free_llm_status(
                env_path=env_path,
                usage_log_path=tmp_path / "u.jsonl",
                probe_cache_path=tmp_path / "p.json",
                casual_quota_path=tmp_path / "c.json",
                http_get_fn=slow_or_failing_get,
                now_ts=1700000000,
            )
            by_id = {p["id"]: p for p in res["providers"]}
            self.assertEqual(by_id["gemini"]["status"], "ready")
            self.assertEqual(by_id["groq"]["status"], "error")

    def test_gemini_cli_and_opencode_parsers(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            g_file = tmp_path / "session-1.json"
            g_file.write_text(
                json.dumps({
                    "sessionId": "g-sess-123",
                    "lastUpdated": "2026-12-13T10:00:00Z",
                    "messages": [
                        {"type": "user", "content": "hello"},
                        {
                            "type": "gemini",
                            "model": "gemini-2.5-pro",
                            "tokens": {"input": 120, "cached": 300, "output": 45, "thoughts": 15},
                        },
                    ],
                }),
                encoding="utf-8",
            )
            gm = tc.parse_gemini_cli_session(str(g_file), project_name="secondbrain")
            self.assertEqual(gm["source"], "gemini_cli")
            self.assertEqual(gm["id"], "g-sess-123")
            self.assertEqual(gm["inputTokens"], 120)
            self.assertEqual(gm["cacheReadTokens"], 300)
            self.assertEqual(gm["outputTokens"], 60)
            self.assertEqual(gm["contextTokens"], 420)
            self.assertEqual(gm["model"], "gemini-2.5-pro")

            # Also verify Gemini CLI .jsonl (NDJSON) parsing with $set and duplicate message id deduplication
            g_jsonl = tmp_path / "session-2026-12-13T10-07-jsonl1.jsonl"
            g_jsonl.write_text(
                "\n".join([
                    json.dumps({"sessionId": "g-jsonl-456", "lastUpdated": "2026-12-13T10:07:00Z"}),
                    json.dumps({"id": "u1", "type": "user", "content": "hi"}),
                    json.dumps({"id": "a1", "type": "gemini", "model": "gemini-3.5-flash-lite", "tokens": {"input": 100, "cached": 20, "output": 10, "thoughts": 5}}),
                    json.dumps({"id": "a1", "type": "gemini", "model": "gemini-3.5-flash-lite", "tokens": {"input": 100, "cached": 20, "output": 10, "thoughts": 5}, "toolCalls": []}),
                    json.dumps({"$set": {"lastUpdated": "2026-12-13T10:08:00Z"}}),
                ]),
                encoding="utf-8",
            )
            gm_jsonl = tc.parse_gemini_cli_session(str(g_jsonl), project_name="imc-agent")
            self.assertEqual(gm_jsonl["source"], "gemini_cli")
            self.assertEqual(gm_jsonl["id"], "g-jsonl-456")
            self.assertEqual(gm_jsonl["steps"], 2)
            self.assertEqual(gm_jsonl["inputTokens"], 100)
            self.assertEqual(gm_jsonl["cacheReadTokens"], 20)
            self.assertEqual(gm_jsonl["outputTokens"], 15)
            self.assertEqual(gm_jsonl["updatedAt"], "2026-12-13T10:08:00Z")

            oc_root = tmp_path / "opencode"
            oc_sess_dir = oc_root / "storage" / "session" / "proj1"
            oc_sess_dir.mkdir(parents=True)
            (oc_sess_dir / "ses_abc.json").write_text(
                json.dumps({
                    "id": "ses_abc",
                    "title": "OpenCode Test",
                    "model": "gpt-5",
                    "time": {"updated": 1700000000000},
                }),
                encoding="utf-8",
            )
            oc_msg_dir = oc_root / "storage" / "message" / "ses_abc"
            oc_msg_dir.mkdir(parents=True)
            (oc_msg_dir / "msg_1.json").write_text(
                json.dumps({
                    "role": "assistant",
                    "modelID": "claude-sonnet-4-5",
                    "tokens": {"input": 200, "output": 50, "reasoning": 10, "cache": {"read": 800, "write": 25}},
                }),
                encoding="utf-8",
            )
            oc_list = tc.collect_opencode_sessions(oc_root)
            self.assertEqual(len(oc_list), 1)
            self.assertEqual(oc_list[0]["source"], "opencode")
            self.assertEqual(oc_list[0]["title"], "OpenCode Test")
            self.assertEqual(oc_list[0]["inputTokens"], 225)
            self.assertEqual(oc_list[0]["cacheReadTokens"], 800)
            self.assertEqual(oc_list[0]["outputTokens"], 60)
            self.assertEqual(oc_list[0]["contextTokens"], 1025)
            self.assertEqual(oc_list[0]["model"], "claude-sonnet-4-5")

            # Also verify SQLite opencode.db message token aggregation
            oc_db_root = tmp_path / "opencode_db"
            oc_db_root.mkdir(parents=True)
            import sqlite3
            con = sqlite3.connect(str(oc_db_root / "opencode.db"))
            con.execute("CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, time_updated INTEGER, parent_id TEXT)")
            con.execute("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)")
            con.execute("INSERT INTO session VALUES ('ses_db1', 'DB Session', 1700000005000, NULL)")
            con.execute(
                "INSERT INTO message VALUES ('m1', 'ses_db1', 1700000004000, ?)",
                (json.dumps({
                    "role": "assistant",
                    "modelID": "qwen3-coder",
                    "tokens": {"input": 300, "output": 70, "reasoning": 0, "cache": {"read": 100, "write": 0}},
                }),),
            )
            con.commit()
            con.close()
            oc_db_list = tc.collect_opencode_sessions(oc_db_root)
            self.assertEqual(len(oc_db_list), 1)
            self.assertEqual(oc_db_list[0]["inputTokens"], 300)
            self.assertEqual(oc_db_list[0]["cacheReadTokens"], 100)
            self.assertEqual(oc_db_list[0]["outputTokens"], 70)
            self.assertEqual(oc_db_list[0]["model"], "qwen3-coder")

    def test_free_llm_status_aggregation_and_secret_redaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            env_path = tmp_path / "free_keys.env"
            env_path.write_text(
                "\n".join([
                    "USE_FREE_LLM=true",
                    "GEMINI_API_KEY=AIzaSECRET_KEY_VALUE_DO_NOT_LEAK",
                    "GROQ_API_KEY=gsk_SECRET_GROQ_DO_NOT_LEAK",
                    "OPENROUTER_API_KEY=sk-or-SECRET_OR_DO_NOT_LEAK",
                    "NVIDIA_NIM_API_KEY=nvapi-SECRET_NIM_DO_NOT_LEAK",
                    "GROQ_MODEL=qwen/qwen3.8-27b",
                ]),
                encoding="utf-8",
            )

            now = 1700000000
            usage_path = tmp_path / "usage.jsonl"
            usage_path.write_text(
                "\n".join([
                    json.dumps({
                        "ts": now - 60,
                        "provider": "gemini",
                        "model": "gemini-3.5-flash-lite",
                        "ok": False,
                        "httpStatus": 429,
                        "inputTokens": 0,
                        "outputTokens": 0,
                        "totalTokens": 0,
                        "rateLimit": {},
                    }),
                    json.dumps({
                        "ts": now - 30,
                        "provider": "groq",
                        "model": "qwen/qwen3.8-27b",
                        "ok": True,
                        "httpStatus": 200,
                        "inputTokens": 120,
                        "outputTokens": 80,
                        "totalTokens": 200,
                        "rateLimit": {
                            "limitRequests": 1000,
                            "remainingRequests": 995,
                            "resetRequests": "12s",
                            "limitTokens": 6000,
                            "remainingTokens": 5800,
                            "resetTokens": "2s",
                        },
                    }),
                    '{"broken_line": ',
                ]) + "\n",
                encoding="utf-8",
            )

            casual_path = tmp_path / "casual_quota.json"
            casual_path.write_text(json.dumps({"date": "2023-11-15", "used": 3}), encoding="utf-8")
            probe_cache_path = tmp_path / "free_llm_probe_cache.json"

            calls = []

            def fake_http_get(url, headers, timeout):
                calls.append(url)
                if "openrouter.ai/api/v1/key" in url:
                    return 200, {
                        "data": {
                            "usage": 0.0,
                            "usage_daily": 0.0,
                            "usage_monthly": 0.0,
                            "limit": 10.0,
                            "limit_remaining": 10.0,
                            "is_free_tier": True,
                            "rate_limit": {"requests": 20, "interval": "10s"},
                        }
                    }
                return 200, {"data": []}

            res1 = tc.collect_free_llm_status(
                env_path=env_path,
                usage_log_path=usage_path,
                probe_cache_path=probe_cache_path,
                casual_quota_path=casual_path,
                refresh_probes=False,
                http_get_fn=fake_http_get,
                now_ts=now,
            )
            self.assertTrue(res1["enabled"])
            self.assertEqual(len(calls), 4)
            by_id = {p["id"]: p for p in res1["providers"]}
            self.assertEqual(by_id["openrouter"]["sourceType"], "measured")
            self.assertEqual(by_id["openrouter"]["remainingLimit"], 10.0)
            self.assertEqual(by_id["groq"]["sourceType"], "header_cached")
            self.assertEqual(by_id["groq"]["rateLimit"]["remainingRequests"], 995)
            self.assertEqual(by_id["gemini"]["callsToday"], 1)
            self.assertEqual(by_id["gemini"]["status"], "rate_limited")

            # Verify no secret leakage
            serialized = json.dumps(res1, ensure_ascii=False)
            for secret in ("DO_NOT_LEAK", "AIza", "gsk_", "sk-or-", "nvapi-"):
                self.assertNotIn(secret, serialized)

            # Second call within 60s without refresh_probes must use probe cache
            res2 = tc.collect_free_llm_status(
                env_path=env_path,
                usage_log_path=usage_path,
                probe_cache_path=probe_cache_path,
                casual_quota_path=casual_path,
                refresh_probes=False,
                http_get_fn=fake_http_get,
                now_ts=now + 10,
            )
            self.assertEqual(len(calls), 4)
            self.assertEqual(res2["casualQuota"]["limit"], 10)

            # Force probe refresh must re-query all 4 providers
            tc.collect_free_llm_status(
                env_path=env_path,
                usage_log_path=usage_path,
                probe_cache_path=probe_cache_path,
                casual_quota_path=casual_path,
                refresh_probes=True,
                http_get_fn=fake_http_get,
                now_ts=now + 15,
            )
            self.assertEqual(len(calls), 8)

    def test_snapshot_retention_24h(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = os.path.join(tmp, "telemetry.db")
            now = 1700000000
            tc.record_snapshot(
                db_path,
                now - 90000,
                {"cpu_pct": 10, "mem_used_mb": 1000, "mem_total_mb": 16000, "temp_c": 50, "load_1m": 0.5},
                {"total_input": 100, "total_cache_read": 200, "total_output": 30, "active_sessions": 1},
                {"total_calls_today": 2, "total_tokens_today": 100, "ok_providers": 4, "limited_providers": 0},
            )
            tc.record_snapshot(
                db_path,
                now - 100,
                {"cpu_pct": 25, "mem_used_mb": 2000, "mem_total_mb": 16000, "temp_c": 55, "load_1m": 1.0},
                {"total_input": 500, "total_cache_read": 900, "total_output": 80, "active_sessions": 2},
                {"total_calls_today": 5, "total_tokens_today": 450, "ok_providers": 3, "limited_providers": 1},
            )

            hist = tc.query_history(db_path, "24h", now_ts=now)
            self.assertEqual(len(hist["system"]), 1)
            self.assertEqual(hist["system"][0]["cpu_pct"], 25)
            self.assertEqual(len(hist["tokens"]), 1)
            self.assertEqual(hist["tokens"][0]["total_output"], 80)
            self.assertEqual(len(hist["freeLlm"]), 1)
            self.assertEqual(hist["freeLlm"][0]["total_calls_today"], 5)



    def test_free_llm_routing_aggregation(self):
        now = 1700000000.0
        with tempfile.TemporaryDirectory() as tmp:
            hist = Path(tmp) / "free_llm_history.jsonl"
            # Missing file and empty file both yield zeroed structure.
            missing = tc.collect_free_llm_routing("24h", history_path=hist, now_ts=now)
            self.assertEqual(missing["total"], 0)
            self.assertEqual(missing["recent"], [])
            hist.write_text("", encoding="utf-8")
            self.assertEqual(tc.collect_free_llm_routing("1h", history_path=hist, now_ts=now)["total"], 0)

            rows = [
                {"timestamp": int((now - 600) * 1000), "session": "rc_a", "classification": "simple",
                 "status": "success", "engine": "llm_fallback.py", "model": "m1", "provider": "gemini",
                 "approvalMode": None, "fallback": False, "fallbackReason": None, "durationMs": 2000,
                 "requestText": "SECRET_REQUEST", "responseText": "SECRET_RESPONSE",
                 "attempts": [{"engine": "llm_fallback.py", "model": "m1", "ok": True, "reason": None,
                               "durationMs": 2000, "approvalMode": None, "toolCallCount": None}],
                 "changedFiles": {"created": [], "modified": [], "deleted": []}},
                {"timestamp": int((now - 300) * 1000), "session": "rc_b", "classification": "write",
                 "status": "fallback", "engine": None, "model": None, "provider": None,
                 "approvalMode": "auto", "fallback": True, "fallbackReason": "empty_response",
                 "durationMs": 100000, "requestText": "SECRET_REQUEST2", "responseText": "",
                 "attempts": [
                     {"engine": "gemini-cli", "model": "g1", "ok": False, "reason": "empty_response",
                      "durationMs": 40000, "approvalMode": "yolo", "toolCallCount": None},
                     {"engine": "opencode-ai", "model": "o1", "ok": False, "reason": "empty_response",
                      "durationMs": 60000, "approvalMode": "auto", "toolCallCount": 0}],
                 "changedFiles": {"created": ["a.txt"], "modified": ["b.py", "c.py"], "deleted": []}},
                # Outside 1h but inside 24h.
                {"timestamp": int((now - 7200) * 1000), "session": "rc_c", "classification": "write",
                 "status": "success", "engine": "gemini-cli", "model": "g1", "provider": "gemini-cli",
                 "approvalMode": "yolo", "fallback": False, "fallbackReason": None, "durationMs": 5000,
                 "attempts": [{"engine": "gemini-cli", "model": "g1", "ok": True, "reason": None,
                               "durationMs": 5000, "approvalMode": "yolo", "toolCallCount": 2}],
                 "changedFiles": {"created": [], "modified": ["d.py"], "deleted": ["e.py"]}},
            ]
            hist.write_text(
                "\n".join([json.dumps(rows[0]), "{broken json", json.dumps(rows[1]), "42", json.dumps(rows[2]), ""]),
                encoding="utf-8",
            )

            r24 = tc.collect_free_llm_routing("24h", history_path=hist, now_ts=now)
            self.assertEqual(r24["total"], 3)
            self.assertEqual(r24["success"], 2)
            self.assertEqual(r24["fallback"], 1)
            self.assertEqual(r24["fallbackRatePct"], 33.3)
            self.assertEqual(r24["byClassification"]["write"]["total"], 2)
            self.assertEqual(r24["byClassification"]["write"]["fallbackRatePct"], 50.0)
            self.assertEqual(r24["byEngine"]["gemini-cli"]["attempts"], 2)
            self.assertEqual(r24["byEngine"]["gemini-cli"]["byReason"]["empty_response"], 1)
            self.assertEqual(r24["byEngine"]["opencode-ai"]["failure"], 1)
            self.assertEqual(r24["byApprovalMode"]["yolo"]["attempts"], 2)
            self.assertEqual(r24["byApprovalMode"]["auto"]["failure"], 1)
            self.assertEqual(r24["byFallbackReason"], {"empty_response": 1})
            self.assertEqual(r24["changedFiles"], {"created": 1, "modified": 3, "deleted": 1})
            self.assertEqual(len(r24["recent"]), 3)
            self.assertEqual(r24["recent"][0]["session"], "rc_b")  # newest first
            self.assertEqual(r24["recent"][0]["changedFiles"]["modifiedCount"], 2)

            # Raw prompt/response text must never leak into the payload.
            blob = json.dumps(r24, ensure_ascii=False)
            self.assertNotIn("SECRET_REQUEST", blob)
            self.assertNotIn("SECRET_RESPONSE", blob)
            self.assertNotIn("requestText", blob)
            self.assertNotIn("responseText", blob)

            # Range filter: 1h excludes the 2h-old entry.
            r1 = tc.collect_free_llm_routing("1h", history_path=hist, now_ts=now)
            self.assertEqual(r1["total"], 2)
            self.assertEqual(r1["fallbackRatePct"], 50.0)
            r6 = tc.collect_free_llm_routing("6h", history_path=hist, now_ts=now)
            self.assertEqual(r6["total"], 3)


if __name__ == "__main__":
    unittest.main()
