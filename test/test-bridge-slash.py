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
                        "model": "MODEL_PLACEHOLDER_M526"
                    }
                },
            }
        }
        with patch.object(bridge, "ls_rpc", return_value=fake_avail):
            m = bridge.get_live_default_model()
        self.assertEqual(m, "MODEL_PLACEHOLDER_M526")

    def test_get_trajectory_errors_extracts_error_and_retry_prompt(self):
        cid = "5e80afa2-831d-42f8-acd9-a4162da89aa7"
        fake_trajs = {"trajectorySummaries": {cid: {"stepCount": 3}}}
        fake_steps = {
            "steps": [
                {
                    "type": "CORTEX_STEP_TYPE_USER_INPUT",
                    "userInput": {"userResponse": "아침 뉴스 요약해줘"},
                },
                {
                    "type": "CORTEX_STEP_TYPE_ERROR_MESSAGE",
                    "metadata": {
                        "createdAt": "2026-12-12T23:45:35Z",
                        "sourceTrajectoryStepInfo": {"stepIndex": 772},
                    },
                    "errorMessage": {
                        "error": {
                            "userErrorMessage": "Third-party quota reached.",
                            "shortError": "RESOURCE_EXHAUSTED (code 429)",
                            "errorCode": 429,
                            "errorId": "err-772",
                            "fullError": "HTTP 429 Too Many Requests",
                        }
                    },
                },
            ]
        }

        def fake_rpc(method, body):
            if method == "GetAllCascadeTrajectories":
                return fake_trajs
            if method == "GetCascadeTrajectorySteps":
                return fake_steps
            return {}

        with patch.object(bridge, "ls_rpc", side_effect=fake_rpc):
            errs = bridge.get_trajectory_errors(cid)

        self.assertEqual(len(errs), 1)
        self.assertEqual(errs[0]["index"], 772)
        self.assertTrue(errs[0]["isError"])
        self.assertEqual(errs[0]["errorCode"], 429)
        self.assertEqual(errs[0]["errorId"], "err-772")
        self.assertEqual(errs[0]["retryText"], "아침 뉴스 요약해줘")

    def test_get_live_default_model_prefers_gemini_4_hydrogen_medium(self):
        bridge._DEFAULT_MODEL_CACHE["ts"] = 0.0
        bridge._DEFAULT_MODEL_CACHE["model"] = None
        fake_avail = {
            "response": {
                "agentModelSorts": [{"groups": [{"modelIds": ["gemini-4-neon-high", "gemini-4-hydrogen-medium"]}]}],
                "models": {
                    "gemini-4-neon-high": {"model": "MODEL_PLACEHOLDER_M532"},
                    "gemini-4-hydrogen-medium": {"model": "MODEL_PLACEHOLDER_M526"},
                },
            }
        }
        with patch.object(bridge, "ls_rpc", return_value=fake_avail):
            m = bridge.get_live_default_model()
        self.assertEqual(m, "MODEL_PLACEHOLDER_M526")


if __name__ == "__main__":
    unittest.main()
