import json
import random
import subprocess
import shlex
import time

class PlayerError(Exception):
    pass

class TimeoutError(PlayerError):
    pass

class CrashError(PlayerError):
    pass

class InvalidOutputError(PlayerError):
    pass

class InvalidActionError(PlayerError):
    pass

def get_available_actions(request_data):
    if isinstance(request_data, dict):
        for key in ("actions", "available_actions", "legal_actions", "moves"):
            if key in request_data and isinstance(request_data[key], list):
                return request_data[key]
    if isinstance(request_data, list):
        return request_data
    return []

class BasePlayer:
    def __init__(self, name, spec):
        self.name = name
        self.spec = spec

    def get_move(self, request_data, timeout):
        raise NotImplementedError

class RandomPlayer(BasePlayer):
    def get_move(self, request_data, timeout):
        actions = get_available_actions(request_data)
        if not actions:
            raise InvalidActionError("No available actions")
        action = random.choice(actions)
        if isinstance(action, dict) and "action_id" in action:
            return {"action_id": action["action_id"]}
        elif isinstance(action, str):
            return {"action_id": action}
        elif isinstance(action, dict):
            return action
        return {"action_id": str(action)}

class HeuristicPlayer(BasePlayer):
    def get_move(self, request_data, timeout):
        actions = get_available_actions(request_data)
        if not actions:
            raise InvalidActionError("No available actions")
        # Heuristic: sort actions by action_id if available, or take first
        def sort_key(a):
            if isinstance(a, dict):
                return str(a.get("action_id", a))
            return str(a)
        sorted_actions = sorted(actions, key=sort_key)
        action = sorted_actions[0]
        if isinstance(action, dict) and "action_id" in action:
            return {"action_id": action["action_id"]}
        elif isinstance(action, str):
            return {"action_id": action}
        elif isinstance(action, dict):
            return action
        return {"action_id": str(action)}

class CmdPlayer(BasePlayer):
    def __init__(self, name, cmd_str):
        super().__init__(name, cmd_str)
        self.cmd_str = cmd_str

    def get_move(self, request_data, timeout):
        input_bytes = json.dumps(request_data).encode("utf-8")
        args = shlex.split(self.cmd_str)
        try:
            start_time = time.time()
            proc = subprocess.Popen(
                args,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
        except Exception as e:
            raise CrashError(f"Failed to start process: {e}")

        try:
            stdout, stderr = proc.communicate(input=input_bytes, timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            raise TimeoutError(f"Move timeout exceeded ({timeout}s)")
        except Exception as e:
            proc.kill()
            raise CrashError(f"Process communication error: {e}")

        if proc.returncode != 0:
            raise CrashError(f"Process exited with code {proc.returncode}")

        try:
            output_str = stdout.decode("utf-8").strip()
            # Find last line or parse JSON
            data = None
            for line in output_str.splitlines():
                line = line.strip()
                if line.startswith("{") and line.endswith("}"):
                    try:
                        data = json.loads(line)
                        break
                    except json.JSONDecodeError:
                        pass
            if data is None:
                data = json.loads(output_str)
        except Exception as e:
            raise InvalidOutputError(f"Invalid JSON output: {e}")

        if not isinstance(data, dict) or "action_id" not in data:
            raise InvalidOutputError("Output JSON must contain 'action_id'")

        # Validate action is in available actions
        actions = get_available_actions(request_data)
        if actions:
            valid_ids = []
            for a in actions:
                if isinstance(a, dict) and "action_id" in a:
                    valid_ids.append(str(a["action_id"]))
                elif isinstance(a, str):
                    valid_ids.append(a)
            if valid_ids and str(data["action_id"]) not in valid_ids:
                raise InvalidActionError(f"Action ID {data['action_id']!r} not in available actions {valid_ids}")

        return data

def create_player(name, spec):
    if spec == "random" or spec == "r":
        return RandomPlayer(name, spec)
    elif spec == "heuristic" or spec == "h":
        return HeuristicPlayer(name, spec)
    elif spec.startswith("cmd:"):
        return CmdPlayer(name, spec[4:])
    else:
        # Check if spec starts with cmd: or is direct
        raise ValueError(f"Unknown player type/spec: {spec!r}")
