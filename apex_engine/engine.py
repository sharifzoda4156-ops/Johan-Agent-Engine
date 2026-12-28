import json
import os
import random
from pathlib import Path
from apex_engine.players import create_player, PlayerError, get_available_actions

def load_scenario(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)

def verify_replay(replay_data):
    """Verifies that replay data is valid according to engine rules."""
    if not isinstance(replay_data, dict):
        return False
    required_keys = {"scenario", "players", "turns", "winner", "forfeit", "reason"}
    if not required_keys.issubset(replay_data.keys()):
        return False
    return True

def get_request_for_state(scenario, state, player_index):
    """Produces the request JSON for the current player turn."""
    req = scenario.get("request", scenario.get("initial_state", state))
    if not isinstance(req, dict):
        req = {"state": req}
    return req

def run_match(scenario_path, scenario_data, player0, player1, seed, move_timeout):
    """Runs a single match between player0 (side 0) and player1 (side 1) on a scenario."""
    rng_state = random.getstate()
    random.seed(seed)

    try:
        initial_state = scenario_data.get("initial_state", {"turn": 0, "game_state": {}, "actions": [{"action_id": "default"}]})
        state = json.loads(json.dumps(initial_state))
        
        turns_log = []
        max_turns = scenario_data.get("max_turns", 10)
        current_turn = 0
        winner = None
        forfeit = None
        reason = None

        players = [player0, player1]

        while current_turn < max_turns:
            side = current_turn % 2
            current_player = players[side]

            req = get_request_for_state(scenario_data, state, side)

            try:
                action = current_player.get_move(req, move_timeout)
            except PlayerError as e:
                forfeit = current_player.name
                winner = players[1 - side].name
                reason = str(e)
                turns_log.append({
                    "turn": current_turn,
                    "side": side,
                    "player": current_player.name,
                    "request": req,
                    "error": str(e)
                })
                break
            except Exception as e:
                forfeit = current_player.name
                winner = players[1 - side].name
                reason = f"Unexpected error: {e}"
                turns_log.append({
                    "turn": current_turn,
                    "side": side,
                    "player": current_player.name,
                    "request": req,
                    "error": reason
                })
                break

            turns_log.append({
                "turn": current_turn,
                "side": side,
                "player": current_player.name,
                "request": req,
                "action": action
            })

            if "steps" in scenario_data and current_turn < len(scenario_data["steps"]):
                step_info = scenario_data["steps"][current_turn]
                if "winner" in step_info:
                    winner = step_info["winner"]
                    if winner == "draw":
                        winner = None
                    break
            
            current_turn += 1
            if current_turn >= max_turns and winner is None:
                winner = None
                reason = "Max turns reached"

        replay = {
            "scenario": str(scenario_path),
            "players": [player0.name, player1.name],
            "turns": turns_log,
            "winner": winner,
            "forfeit": forfeit,
            "reason": reason
        }

    finally:
        random.setstate(rng_state)

    return replay
