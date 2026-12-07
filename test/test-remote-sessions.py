import os
import pathlib
import sqlite3
import sys
import tempfile
import time
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import importlib.util
spec = importlib.util.spec_from_file_location("remote_sessions", str(ROOT / "remote-sessions.py"))
remote_sessions = importlib.util.module_from_spec(spec)
spec.loader.exec_module(remote_sessions)


class TestRemoteSessionsFiltering(unittest.TestCase):
    def test_excludes_subagents_and_deleted_orphan_dbs(self):
        with tempfile.TemporaryDirectory() as tmp:
            conv_dir = os.path.join(tmp, "conversations")
            os.makedirs(conv_dir, exist_ok=True)
            db_path = os.path.join(tmp, "conversation_summaries.db")
            custom_path = os.path.join(tmp, "custom_titles.json")

            conn = sqlite3.connect(db_path)
            conn.execute(
                """CREATE TABLE conversation_summaries (
                    conversation_id TEXT PRIMARY KEY,
                    title TEXT,
                    status TEXT,
                    step_count INTEGER,
                    not_fully_idle INTEGER,
                    last_modified_time TEXT,
                    parent_conversation_id TEXT,
                    nesting_depth INTEGER,
                    killed INTEGER
                )"""
            )
            conn.execute(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ("11111111-1111-1111-1111-111111111111", "정상 메인 세션", "CASCADE_RUN_STATUS_IDLE", 10, 0, None, "", 0, 0),
            )
            conn.execute(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ("22222222-2222-2222-2222-222222222222", "", "CASCADE_RUN_STATUS_IDLE", 14, 0, None, "11111111-1111-1111-1111-111111111111", 1, 1),
            )
            conn.commit()
            conn.close()

            old_mtime = time.time() - 3600
            for cid in [
                "11111111-1111-1111-1111-111111111111",
                "22222222-2222-2222-2222-222222222222",
                "33333333-3333-3333-3333-333333333333",  # deleted from summaries DB (orphan .db > 500KB)
            ]:
                p = os.path.join(conv_dir, f"{cid}.db")
                with open(p, "wb") as f:
                    f.write(b"0" * (600 * 1024))
                os.utime(p, (old_mtime, old_mtime))

            orig_conv, orig_db, orig_custom = remote_sessions.CONV_DIR, remote_sessions.DB_PATH, remote_sessions.CUSTOM_TITLES_PATH
            try:
                remote_sessions.CONV_DIR = conv_dir
                remote_sessions.DB_PATH = db_path
                remote_sessions.CUSTOM_TITLES_PATH = custom_path
                sessions = remote_sessions.get_sessions()
            finally:
                remote_sessions.CONV_DIR = orig_conv
                remote_sessions.DB_PATH = orig_db
                remote_sessions.CUSTOM_TITLES_PATH = orig_custom

            self.assertEqual(len(sessions), 1)
            self.assertEqual(sessions[0]["cid"], "11111111-1111-1111-1111-111111111111")
            self.assertEqual(sessions[0]["title"], "정상 메인 세션")


if __name__ == "__main__":
    unittest.main()
