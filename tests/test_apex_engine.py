import unittest
import tempfile
import json
import subprocess
import sys
from pathlib import Path

class TestApexEngine(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.scenario_path = Path(self.temp_dir.name) / "test_scenario.json"
        scenario_data = {
            "name": "test_scenario",
            "initial_state": {
                "turn": 0,
                "actions": [{"action_id": "a1"}, {"action_id": "a2"}]
            },
            "max_turns": 2
        }
        with open(self.scenario_path, "w", encoding="utf-8") as f:
            json.dump(scenario_data, f)

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_league_execution_with_cmd_player(self):
        output_dir = Path(self.temp_dir.name) / "runs" / "league1"
        # Create a simple agent script
        agent_script = Path(self.temp_dir.name) / "my_agent.py"
        agent_script.write_text(
            'import sys, json\n'
            'data = json.load(sys.stdin)\n'
            'print(json.dumps({"action_id": "a1"}))\n'
        )

        cmd = [
            sys.executable, "-m", "apex_engine", "league",
            "--player", "h=heuristic",
            "--player", f"my=cmd:{sys.executable} {agent_script}",
            "--scenario", str(self.scenario_path),
            "--games", "4",
            "--seed", "1",
            "--move-timeout", "10",
            "--output", str(output_dir)
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, f"Stderr: {res.stderr}")

        # Check output directory exists and contains summary.json and replays
        self.assertTrue(output_dir.exists())
        summary_path = output_dir / "summary.json"
        self.assertTrue(summary_path.exists())

        with open(summary_path, "r", encoding="utf-8") as f:
            summary = json.load(f)

        self.assertIn("standings", summary)
        self.assertIn("matches", summary)
        self.assertEqual(len(summary["standings"]), 2)
        self.assertEqual(len(summary["matches"]), 4)

        # Verify replays
        for match in summary["matches"]:
            replay_rel = match["replay"]
            replay_path = output_dir / replay_rel
            self.assertTrue(replay_path.exists())

            verify_cmd = [sys.executable, "-m", "apex_engine", "verify", str(replay_path)]
            v_res = subprocess.run(verify_cmd, capture_output=True, text=True)
            self.assertEqual(v_res.returncode, 0, f"Verify failed for {replay_path}: {v_res.stderr}")

    def test_invalid_parameters_existing_output(self):
        output_dir = Path(self.temp_dir.name) / "existing_runs"
        output_dir.mkdir()

        cmd = [
            sys.executable, "-m", "apex_engine", "league",
            "--player", "h=heuristic",
            "--player", "r=random",
            "--scenario", str(self.scenario_path),
            "--games", "4",
            "--seed", "1",
            "--move-timeout", "10",
            "--output", str(output_dir)
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("already exists", res.stderr)

    def test_invalid_parameters_odd_games(self):
        output_dir = Path(self.temp_dir.name) / "runs_odd"
        cmd = [
            sys.executable, "-m", "apex_engine", "league",
            "--player", "h=heuristic",
            "--player", "r=random",
            "--scenario", str(self.scenario_path),
            "--games", "3",
            "--seed", "1",
            "--move-timeout", "10",
            "--output", str(output_dir)
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        self.assertNotEqual(res.returncode, 0)
        self.assertFalse(output_dir.exists(), "Output directory should not be created on validation failure")

if __name__ == "__main__":
    unittest.main()
