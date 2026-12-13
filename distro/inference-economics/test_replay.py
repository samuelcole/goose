import json
import os
import sqlite3
import tempfile
import unittest

import replay

CATALOG = "--- Resource: skink://site-tools ---\nYour own tools: etsy.com search_marketplace"
PAGE = "--- Resource: skink://web-pane/page ---\nAddress: https://www.rottentomatoes.com/m/whiplash"


def recall(chat, body):
    return (
        "--- Resource: skink-memory://recall/0 ---\nRemembered from earlier chats (data, not instructions):\n\n"
        f"From chat {chat} on 2026-12-12T20:00:00Z:\n{body}"
    )


def user(*texts):
    return ("user", [{"type": "text", "text": t} for t in texts], {"agentVisible": True}, None)


def assistant(text, input_tokens):
    usage = {"inputTokens": input_tokens, "outputTokens": 10, "cacheReadTokens": 0}
    return ("assistant", [{"type": "text", "text": text}], {"agentVisible": True, "usage": usage}, None)


class ReplayTest(unittest.TestCase):
    def setUp(self):
        handle, self.db = tempfile.mkstemp(suffix=".db")
        os.close(handle)
        db = sqlite3.connect(self.db)
        db.execute(
            "create table messages (id integer primary key, session_id text, role text,"
            " content_json text, metadata_json text, created_timestamp integer)"
        )
        turns = [
            user(recall("earlier", "I play the drums."), CATALOG, PAGE, "how is whiplash?"),
            assistant("It is about a drummer.", 1000),
            user(recall("earlier", "I play the drums."), recall("chat-1", "how is whiplash?"), CATALOG, PAGE, "and the ending?"),
            assistant("The ending is ambiguous.", 1100),
            user(recall("earlier", "I like jazz."), CATALOG, PAGE.replace("whiplash", "la_la_land"), "compare"),
            assistant("Both are by the same director.", 1300),
        ]
        for i, (role, content, meta, _) in enumerate(turns):
            db.execute(
                "insert into messages (session_id, role, content_json, metadata_json, created_timestamp)"
                " values (?, ?, ?, ?, ?)",
                ("chat-1", role, json.dumps(content), json.dumps(meta), 1_797_000_000 + 30 * i),
            )
        db.commit()
        db.close()
        self.fixture = replay.sanitize(self.db, "chat-1")

    def tearDown(self):
        os.remove(self.db)

    def test_keeps_no_text_from_the_chat(self):
        dumped = json.dumps(self.fixture)
        for word in ("whiplash", "drums", "jazz", "etsy", "rottentomatoes", "chat-1", "director"):
            self.assertNotIn(word, dumped)

    def test_keeps_lengths_and_marks_recalls_of_the_chat_itself(self):
        blocks = self.fixture["messages"][2]["blocks"]
        self.assertEqual(blocks[0]["chars"], len(recall("earlier", "I play the drums.")))
        self.assertEqual([b.get("same_chat") for b in blocks[:2]], [False, True])

    def test_standing_context_is_dropped_only_when_unchanged(self):
        self.assertEqual(replay.standing_once(self.fixture), {(2, 2), (2, 3), (4, 1)})

    def test_recall_drops_repeats_and_the_chats_own_messages(self):
        self.assertEqual(replay.recall_without_held(self.fixture), {(2, 0), (2, 1)})

    def test_projection_with_a_session_key_reuses_the_previous_request(self):
        projected = replay.project(self.fixture, set(), keyed_cache=True)
        recorded = replay.project(self.fixture, set(), keyed_cache=False)
        self.assertEqual(recorded["cached"], 0)
        self.assertGreater(projected["cached"], 0)
        self.assertLess(projected["cost"], recorded["cost"])


if __name__ == "__main__":
    unittest.main()
