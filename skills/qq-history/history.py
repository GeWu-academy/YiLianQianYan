"""Read a single QQ conversation from TXT or retained Windows toast previews."""
import argparse
from collections import deque
from contextlib import closing
from datetime import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
import xml.etree.ElementTree as ET


HEADER = re.compile(r"(\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d\d:\d\d)\s+(.+)")


def exported(lines, chat):
    active = False
    message = None
    for line in lines:
        line = line.rstrip("\r\n")
        target = re.fullmatch(r"消息对象\s*[:：]\s*(.+)", line)
        header = HEADER.fullmatch(line)
        if target or header or line.startswith("消息分组"):
            if message:
                message["text"] = "\n".join(body).strip()
                yield message
                message = None
            if target:
                active = target[1].strip() == chat
            elif header and active:
                message = dict(time=header[1], sender=header[2])
                body = []
            elif not header:
                active = False
        elif message and not re.fullmatch(r"[-=]{5,}", line):
            body.append(line)
    if message:
        message["text"] = "\n".join(body).strip()
        yield message


def previews(chat):
    path = Path(os.environ["LOCALAPPDATA"]) / "Microsoft/Windows/Notifications/wpndatabase.db"
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        for ticks, payload in db.execute("""
            SELECT n.ArrivalTime, n.Payload FROM Notification n
            JOIN NotificationHandler h ON h.RecordId = n.HandlerId
            WHERE h.PrimaryId = 'QQ' AND n.Type = 'toast'
            ORDER BY n.ArrivalTime, n.Id
        """):
            fields = ["".join(node.itertext()) for node in ET.fromstring(payload).iter("text")]
            if len(fields) >= 2 and fields[0] == chat and not chat.startswith("新邮件来自"):
                arrival = datetime.fromtimestamp(ticks / 10_000_000 - 11644473600)
                yield dict(arrived=arrival.astimezone().isoformat(timespec="seconds"),
                           text="\n".join(fields[1:]))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("chat")
    parser.add_argument("--file", type=Path)
    parser.add_argument("--encoding", default="utf-8-sig")
    parser.add_argument("--keyword", default="")
    parser.add_argument("--limit", type=int, default=10)
    args = parser.parse_args()
    if args.limit < 1:
        parser.error("--limit must be positive")
    recent = deque(maxlen=args.limit)
    if args.file:
        with args.file.open(encoding=args.encoding) as lines:
            recent.extend(m for m in exported(lines, args.chat) if args.keyword in m["text"])
    else:
        recent.extend(m for m in previews(args.chat) if args.keyword in m["text"])
    print(json.dumps(dict(source="qq_txt" if args.file else "windows_preview",
                          chat=args.chat, messages=list(recent)), ensure_ascii=False))


if __name__ == "__main__":
    main()
