"""Verify real model transfer trials. Run: python scripts/verify-learning-pairs.py path/to/paired-results.json"""
from collections import Counter
import json
from pathlib import Path
import sys


def require(value, message):
    if not value:
        raise ValueError(message)


def summarize(rows):
    calls = [call for row in rows for call in row["tools"]]
    return {
        "runs": len(rows),
        "passed": sum(row["passed"] for row in rows),
        "first_tool": dict(Counter(row["tools"][0][0] for row in rows)),
        "automatic": sum(row["tools"][0][2].startswith("learned-locate-") for row in rows),
        "tool_calls": len(calls),
        "failures": sum(status == "error" for _, status, _ in calls),
        "writes": sum(name == "write_file" and status == "success" for name, status, _ in calls),
    }


def verify(rows):
    training, trials = rows[:2], rows[2:]
    require(len(training) == 2 and len(trials) >= 4 and len(trials) % 2 == 0, "Incomplete experiment")
    for row in training:
        require(row["arm"] == "train" and row["passed"], "Missing accepted training delivery")
        require([call[:2] for call in row["tools"][:2]] == [["read_file", "error"], ["glob", "success"]],
                "Training did not exercise a missing file recovery")
    for i in range(0, len(trials), 2):
        one, two = trials[i:i+2]
        require({one["arm"], two["arm"]} == {"A", "B"}, f"Pair {i//2+1}: invalid arms")
        for key in ("case", "request", "inputs", "model"):
            require(one[key] == two[key], f"Pair {i//2+1}: different {key}")
        for row in (one, two):
            require(row["tools"], "No observed tool activity")
            auto = row["tools"][0][2].startswith("learned-locate-")
            require(auto == (row["arm"] == "B"), "Unexpected source of initial action")
    groups = {}
    for case in ["transfer_code", "transfer_sheet", "all"]:
        for arm in ["A", "B"]:
            selected = [r for r in trials if r["arm"] == arm and (case == "all" or r["case"] == case)]
            require(selected, "Missing task type")
            groups[f"{case}-{arm}"] = summarize(selected)
    return groups


if __name__ == "__main__":
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    print(json.dumps(verify(data), ensure_ascii=False, indent=2))
