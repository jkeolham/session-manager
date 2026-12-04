import json
import pathlib
import sys
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "bridge"))

import bridge  # noqa: E402


SAMPLE_COMMANDS = [
    {
        "info": {
            "name": "compact",
            "type": "SLASH_COMMAND_TYPE_SYSTEM",
            "icon": "collapse_all",
        },
        "title": "compact",
        "description": "Compact the conversation now.",
    },
    {
        "info": {
            "name": "plan",
            "type": "SLASH_COMMAND_TYPE_SYSTEM",
            "icon": "ballot",
            "modelFacingText": "<PLAN>...</PLAN>",
        },
        "title": "plan",
        "description": "Plan carefully before executing a task.",
    },
    {
        "info": {
            "name": "humanize-korean",
            "type": "SLASH_COMMAND_TYPE_SKILL",
            "icon": "auto_awesome",
            "modelFacingText": "<SKILL>...</SKILL>",
        },
        "title": "humanize-korean",
        "description": "Humanize Korean text.",
    },
]


class TestBridgeSlashCommands(unittest.TestCase):
    def setUp(self):
        bridge._SLASH_COMMANDS_CACHE["ts"] = 0.0
        bridge._SLASH_COMMANDS_CACHE["commands"] = []

    def test_compact_only_converts_to_slash_command_item(self):
        with patch.object(bridge, "get_slash_commands", return_value=SAMPLE_COMMANDS):
            items = bridge.build_message_items("/compact", cid="11111111-1111-1111-1111-111111111111")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["item"]["slashCommand"]["info"]["name"], "compact")
        self.assertEqual(items[0]["item"]["slashCommand"]["info"]["type"], "SLASH_COMMAND_TYPE_SYSTEM")

    def test_slash_with_trailing_message_preserves_rest_text(self):
        with patch.object(bridge, "get_slash_commands", return_value=SAMPLE_COMMANDS):
            items = bridge.build_message_items("/plan   새 기능 설계해줘", cid="11111111-1111-1111-1111-111111111111")
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["item"]["slashCommand"]["info"]["name"], "plan")
        self.assertEqual(items[1]["text"], "   새 기능 설계해줘")

    def test_skill_slash_command_converts(self):
        with patch.object(bridge, "get_slash_commands", return_value=SAMPLE_COMMANDS):
            items = bridge.build_message_items("/humanize-korean 이 문장 다듬어줘")
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["item"]["slashCommand"]["info"]["name"], "humanize-korean")
        self.assertEqual(items[1]["text"], " 이 문장 다듬어줘")

    def test_unknown_slash_path_stays_plain_text(self):
        with patch.object(bridge, "get_slash_commands", return_value=SAMPLE_COMMANDS):
            items = bridge.build_message_items("/usr/local/bin/python3 --version")
        self.assertEqual(items, [{"text": "/usr/local/bin/python3 --version"}])

    def test_plain_text_stays_plain_text(self):
        with patch.object(bridge, "get_slash_commands", return_value=SAMPLE_COMMANDS):
            items = bridge.build_message_items("안녕하세요 /compact 테스트")
        self.assertEqual(items, [{"text": "안녕하세요 /compact 테스트"}])

    def test_send_user_passes_slash_command_items_to_ls_rpc(self):
        captured = {}

        def fake_ls_rpc(method, body):
            captured["method"] = method
            captured["body"] = body
            return {"ok": True}

        with patch.object(bridge, "get_slash_commands", return_value=SAMPLE_COMMANDS), \
             patch.object(bridge, "last_model", return_value="MODEL_PLACEHOLDER_M526"), \
             patch.object(bridge, "ls_rpc", side_effect=fake_ls_rpc):
            res = bridge.send_user("11111111-1111-1111-1111-111111111111", "/compact")

        self.assertEqual(res, {"ok": True})
        self.assertEqual(captured["method"], "SendUserCascadeMessage")
        self.assertEqual(
            captured["body"]["items"],
            [{"item": {"slashCommand": {"info": SAMPLE_COMMANDS[0]["info"]}}}]
        )

    def test_get_live_default_model_unwraps_response_envelope(self):
        bridge._DEFAULT_MODEL_CACHE["ts"] = 0.0
        bridge._DEFAULT_MODEL_CACHE["model"] = None
        fake_avail = {
            "response": {
                "agentModelSorts": [{"groups": [{"modelIds": ["gemini-4-neon"]}]}],
                "models": {
                    "gemini-4-neon": {
                        "modelOrAlias": {"model": "MODEL_PLACEHOLDER_M526"}
                    }
                },
            }
        }
        with patch.object(bridge, "ls_rpc", return_value=fake_avail):
            m = bridge.get_live_default_model()
        self.assertEqual(m, "MODEL_PLACEHOLDER_M526")


if __name__ == "__main__":
    unittest.main()
