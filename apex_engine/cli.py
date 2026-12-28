import sys
import os
import argparse
import json
from pathlib import Path

from apex_engine.players import create_player
from apex_engine.engine import load_scenario, run_match, verify_replay

def main():
    parser = argparse.ArgumentParser(prog="apex_engine")
    subparsers = parser.add_subparsers(dest="command", required=True)

    # league command
    league_parser = subparsers.add_parser("league")
    league_parser.add_argument("--player", action="append", required=True, help="Player spec: NAME=TYPE")
    league_parser.add_argument("--scenario", action="append", required=True, help="Scenario path")
    league_parser.add_argument("--games", type=int, required=True, help="Number of games per pair per scenario (even number)")
    league_parser.add_argument("--seed", type=int, required=True, help="Random seed")
    league_parser.add_argument("--move-timeout", type=float, required=True, help="Move timeout in seconds")
    league_parser.add_argument("--output", required=True, help="Output directory")

    # verify command
    verify_parser = subparsers.add_parser("verify")
    verify_parser.add_argument("replay", help="Replay file path")

    # request command
    request_parser = subparsers.add_parser("request")
    request_parser.add_argument("scenario", help="Scenario file path")

    try:
        args = parser.parse_args()
    except SystemExit:
        sys.exit(1)

    if args.command == "verify":
        try:
            with open(args.replay, "r", encoding="utf-8") as f:
                data = json.load(f)
            if verify_replay(data):
                print("OK")
                sys.exit(0)
            else:
                print("Invalid replay format", file=sys.stderr)
                sys.exit(1)
        except Exception as e:
            print(f"Error verifying replay: {e}", file=sys.stderr)
            sys.exit(1)

    elif args.command == "request":
        try:
            scenario = load_scenario(args.scenario)
            req = scenario.get("request", scenario.get("initial_state", scenario))
            print(json.dumps(req, indent=2))
            sys.exit(0)
        except Exception as e:
            print(f"Error generating request: {e}", file=sys.stderr)
            sys.exit(1)

    elif args.command == "league":
        # Validate parameters
        output_dir = Path(args.output)
        if output_dir.exists():
            print(f"Error: Output directory {output_dir} already exists.", file=sys.stderr)
            sys.exit(1)

        if args.games < 2 or args.games % 2 != 0:
            print("Error: --games must be an even integer >= 2.", file=sys.stderr)
            sys.exit(1)

        # Parse players
        players = []
        player_names = set()
        for p_spec in args.player:
            if "=" not in p_spec:
                print(f"Error: Invalid player format {p_spec!r}. Expected NAME=TYPE.", file=sys.stderr)
                sys.exit(1)
            name, p_type = p_spec.split("=", 1)
            name = name.strip()
            p_type = p_type.strip()
            if not name:
                print("Error: Player name cannot be empty.", file=sys.stderr)
                sys.exit(1)
            if name in player_names:
                print(f"Error: Duplicate player name {name!r}.", file=sys.stderr)
                sys.exit(1)
            player_names.add(name)
            try:
                player_obj = create_player(name, p_type)
                players.append(player_obj)
            except Exception as e:
                print(f"Error creating player {name}: {e}", file=sys.stderr)
                sys.exit(1)

        if len(players) < 2:
            print("Error: At least 2 players are required.", file=sys.stderr)
            sys.exit(1)

        # Validate scenarios
        scenarios = []
        for s_path in args.scenario:
            s_p = Path(s_path)
            if not s_p.exists():
                print(f"Error: Scenario file {s_path} not found.", file=sys.stderr)
                sys.exit(1)
            try:
                scenarios.append((s_path, load_scenario(s_path)))
            except Exception as e:
                print(f"Error loading scenario {s_path}: {e}", file=sys.stderr)
                sys.exit(1)

        # Now create output directory since validation passed
        try:
            output_dir.mkdir(parents=True, exist_ok=False)
        except Exception as e:
            print(f"Error creating output directory: {e}", file=sys.stderr)
            sys.exit(1)

        # Initialize standings data structure
        standings_map = {
            p.name: {"name": p.name, "games": 0, "wins": 0, "losses": 0, "draws": 0, "forfeits": 0, "points": 0.0}
            for p in players
        }

        matches_log = []
        match_counter = 0

        # Seed handling
        base_seed = args.seed

        # Run league games
        # For every scenario
        for s_path, s_data in scenarios:
            # For every pair of players (i, j) with i < j
            for i in range(len(players)):
                for j in range(i + 1, len(players)):
                    p_a = players[i]
                    p_b = players[j]

                    games_per_pair = args.games
                    half_games = games_per_pair // 2

                    # Play half games with p_a as side 0, p_b as side 1
                    for g in range(games_per_pair):
                        match_counter += 1
                        # Alternate sides: even index -> p_a side 0, odd index -> p_b side 0
                        if g < half_games:
                            side0, side1 = p_a, p_b
                        else:
                            side0, side1 = p_b, p_a

                        match_seed = base_seed + match_counter

                        replay = run_match(s_path, s_data, side0, side1, match_seed, args.move_timeout)

                        # Save replay file
                        replay_filename = f"match_{match_counter:03d}.json"
                        replay_path = output_dir / replay_filename
                        with open(replay_path, "w", encoding="utf-8") as f:
                            json.dump(replay, f, indent=2)

                        winner_name = replay.get("winner")
                        forfeit_name = replay.get("forfeit")
                        reason = replay.get("reason")

                        # Update stats
                        standings_map[side0.name]["games"] += 1
                        standings_map[side1.name]["games"] += 1

                        if forfeit_name:
                            standings_map[forfeit_name]["forfeits"] += 1
                            standings_map[forfeit_name]["losses"] += 1
                            winner_obj = side1 if forfeit_name == side0.name else side0
                            standings_map[winner_obj.name]["wins"] += 1
                            standings_map[winner_obj.name]["points"] += 1.0
                            match_winner = winner_obj.name
                        elif winner_name:
                            standings_map[winner_name]["wins"] += 1
                            standings_map[winner_name]["points"] += 1.0
                            loser_obj = side1 if winner_name == side0.name else side0
                            standings_map[loser_obj.name]["losses"] += 1
                            match_winner = winner_name
                        else:
                            # Draw
                            standings_map[side0.name]["draws"] += 1
                            standings_map[side1.name]["draws"] += 1
                            standings_map[side0.name]["points"] += 0.5
                            standings_map[side1.name]["points"] += 0.5
                            match_winner = None

                        matches_log.append({
                            "scenario": s_path,
                            "players": [side0.name, side1.name],
                            "winner": match_winner,
                            "forfeit": forfeit_name,
                            "reason": reason,
                            "replay": replay_filename
                        })

        # Sort standings: points desc, wins desc, name asc
        standings_list = sorted(
            standings_map.values(),
            key=lambda x: (-x["points"], -x["wins"], x["name"])
        )

        summary = {
            "standings": standings_list,
            "matches": matches_log
        }

        summary_path = output_dir / "summary.json"
        with open(summary_path, "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2)

        sys.exit(0)
