import argparse
import unittest
from unittest.mock import Mock, patch

from random_bot import (
    CHECK_SNAP,
    SNAPSHOT,
    enclosing_bounds,
    main,
    move_piece,
    positive_seconds,
)


class RandomBotTests(unittest.TestCase):
    def setUp(self):
        self.piece = {
            "id": "1",
            "bounds": {"left": 10, "top": 10, "right": 30, "bottom": 30},
            "points": [{"x": 20, "y": 20}],
        }
        self.bounds = {"left": 0, "top": 0, "right": 100, "bottom": 100}
        self.snapshot = {
            "pieces": [self.piece],
            "scale": 1,
            "screen": {"left": 0, "top": 0, "right": 100, "bottom": 100},
        }

    def test_enclosing_bounds_include_all_pieces(self):
        other = {"bounds": {"left": -5, "top": 20, "right": 80, "bottom": 90}}
        self.assertEqual(
            enclosing_bounds([self.piece, other]),
            {"left": -5, "top": 10, "right": 80, "bottom": 90},
        )

    @patch("random_bot.random.uniform", side_effect=[20, 20, 30, 30])
    def test_retries_a_snapping_drop_before_releasing(self, _random):
        page = Mock()
        page.evaluate.side_effect = [self.snapshot, None, True, False]

        self.assertTrue(move_piece(page, self.bounds))

        self.assertEqual(page.evaluate.call_args_list[0].args, (SNAPSHOT,))
        self.assertEqual(page.evaluate.call_args_list[2].args, (CHECK_SNAP, "1"))
        self.assertEqual(page.evaluate.call_args_list[3].args, (CHECK_SNAP, "1"))
        page.mouse.move.assert_any_call(40, 40, steps=3)
        page.mouse.move.assert_any_call(50, 50, steps=3)
        page.mouse.up.assert_called_once()

    @patch("random_bot.random.uniform", side_effect=[20, 20])
    def test_expands_used_area_and_continues_if_piece_moves_outside(self, _random):
        page = Mock()
        self.piece["bounds"]["left"] = -5
        page.evaluate.side_effect = [self.snapshot, None, False]

        self.assertTrue(move_piece(page, self.bounds))
        self.assertEqual(self.bounds["left"], -5)
        page.mouse.up.assert_called_once()

    def test_move_interval_defaults_to_three_and_accepts_a_second_argument(self):
        cases = [
            (["random_bot.py"], 3.0),
            (["random_bot.py", "url", "0.5"], 0.5),
        ]
        for arguments, interval in cases:
            with self.subTest(interval=interval):
                page = Mock()
                page.evaluate.return_value = self.snapshot
                page.is_closed.return_value = False
                context = Mock()
                context.pages = [page]
                playwright = Mock()
                playwright.chromium.launch_persistent_context.return_value = context
                with (
                    patch("random_bot.sys.argv", arguments + ["--auto-start"]),
                    patch("random_bot.sync_playwright") as sync_playwright,
                    patch("random_bot.move_piece", return_value=True),
                    patch("random_bot.time.sleep", side_effect=KeyboardInterrupt) as sleep,
                ):
                    sync_playwright.return_value.__enter__.return_value = playwright
                    main()
                sleep.assert_called_once_with(interval)

    def test_interval_must_be_positive_and_finite(self):
        for value in ["0", "-1", "nan", "inf", "invalid"]:
            with self.subTest(value=value), self.assertRaises(argparse.ArgumentTypeError):
                positive_seconds(value)

    def test_retries_when_no_piece_can_move(self):
        page = Mock()
        page.evaluate.return_value = self.snapshot
        page.is_closed.return_value = False
        context = Mock()
        context.pages = [page]
        playwright = Mock()
        playwright.chromium.launch_persistent_context.return_value = context
        with (
            patch("random_bot.sys.argv", ["random_bot.py", "--auto-start"]),
            patch("random_bot.sync_playwright") as sync_playwright,
            patch("random_bot.move_piece", side_effect=[False, True]) as move,
            patch("random_bot.time.sleep", side_effect=[None, KeyboardInterrupt]) as sleep,
        ):
            sync_playwright.return_value.__enter__.return_value = playwright
            main()
        self.assertEqual(move.call_count, 2)
        self.assertEqual(sleep.call_count, 2)

    def test_profile_option_selects_a_separate_browser_profile(self):
        page = Mock()
        page.evaluate.return_value = self.snapshot
        context = Mock()
        context.pages = [page]
        playwright = Mock()
        playwright.chromium.launch_persistent_context.return_value = context
        with (
            patch("random_bot.sys.argv", ["random_bot.py", "--auto-start", "--profile", "/tmp/bot-profile"]),
            patch("random_bot.sync_playwright") as sync_playwright,
            patch("random_bot.move_piece", return_value=True),
            patch("random_bot.time.sleep", side_effect=KeyboardInterrupt),
        ):
            sync_playwright.return_value.__enter__.return_value = playwright
            main()
        playwright.chromium.launch_persistent_context.assert_called_once_with(
            user_data_dir="/tmp/bot-profile", headless=False
        )


if __name__ == "__main__":
    unittest.main()
