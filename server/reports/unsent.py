"""Numbered PDF reports from the working CRM. The delivery database and workbook are read-only."""
import argparse
from collections import defaultdict
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
import tempfile

LINK = re.compile(r'^=HYPERLINK\(\s*"((?:[^"]|"")*)"\s*[,;]\s*"((?:[^"]|"")*)"\s*\)$', re.I)
FILENAME = re.compile(r"Неотправленные №(\d+)\.pdf", re.I)


def cell_value(cell):
    text = str(cell.value) if cell.value is not None else ""
    match = LINK.fullmatch(text)
    if match:
        url, text = [s.replace('""', '"') for s in match.groups()]
    else:
        url = cell.hyperlink.target if cell.hyperlink else None
        if text.startswith("=HYPERLINK("):
            raise ValueError(f"Не удалось прочитать ссылку {cell.coordinate}")
    return [text, url if url and url.lower().startswith(("http://", "https://")) else None]


def source_batches(book_path, numbers):
    from openpyxl import load_workbook
    rows = defaultdict(list)
    book = load_workbook(book_path, data_only=False)
    try:
        sheet = book["Контакты"]
        if sheet["A5"].value != "Instagram" or sheet["J5"].value != "Пачка":
            raise ValueError("Неизвестная структура общей книги")
        for i, row in enumerate(sheet.iter_rows(min_row=6, max_col=11), 1):
            number = row[9].value
            if number not in numbers:
                continue
            cells = [cell_value(c) for c in row[:8]]
            channel = cell_value(row[10])
            cells.extend([["КАНАЛ", channel[1]] if channel[1] else [channel[0] or "—", None], [str(i), None]])
            rows[number].append(cells)
    finally:
        book.close()
    for number in numbers:
        if len(rows[number]) != 40:
            raise ValueError(f"Источник пачки №{number} содержит {len(rows[number])} строк вместо 40")
    return rows


def peer_name(value):
    value = value.strip().removeprefix("@").lower()
    return value if re.fullmatch(r"[a-z0-9_]{1,32}", value, re.ASCII) else ""


def read_queue(path):
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=3) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        jobs = [dict(row) for row in db.execute("SELECT id,batch,created,delivery_round,state FROM campaigns ORDER BY id")]
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='saved_batches'").fetchone():
            saved = {row["number"]: row for row in db.execute("SELECT number,source_batch,contacts FROM saved_batches")}
            for job in jobs:
                entry = saved.get(job["batch"])
                if entry:
                    job["batch"] = entry["source_batch"]
                    job["members"] = {p["instagram"].strip().casefold() for p in json.loads(entry["contacts"])}
        targets = [dict(row) for row in db.execute("""SELECT campaign_id,delivery_round,peer,chat_id,state
            FROM targets ORDER BY campaign_id,rowid""")]
        # A refill campaign grows one contact at a time and may cover only a slice of a batch.
        if any(j["delivery_round"] < 0 for j in jobs):
            active = {j["delivery_round"] for j in jobs if j["delivery_round"] < 0 and j["state"] in ("running", "paused")}
            jobs = [j for j in jobs if j["delivery_round"] not in active]
            members = defaultdict(set)
            for row in db.execute("""SELECT campaign_id,profile FROM targets WHERE delivery_round<0
                    AND state='skipped' AND reason<>'Повтор контакта'"""):
                members[row["campaign_id"]].add(json.loads(row["profile"])["instagram"].strip().casefold())
            for job in jobs:
                if job["delivery_round"] < 0:
                    job["members"] = members[job["id"]]
    db.close()
    return jobs, targets


def unsent_sections(jobs, targets, sources):
    # A partial retry can move a skipped target to a newer campaign. A confirmed
    # delivery stays with its original campaign, so bound the lookup to this run.
    limit = max(job["id"] for job in jobs)
    selected_ids = {j["id"] for j in jobs}
    relevant = [t for t in targets if t["campaign_id"] <= limit]
    protected = { (t["delivery_round"], t["chat_id"]) for t in relevant
                 if t["chat_id"] is not None and t["state"] in ("sent", "uncertain", "sending") }
    exclude = {(t["delivery_round"], t["peer"].lower()) for t in relevant if
               t["state"] in ("sent", "uncertain", "sending") or (t["delivery_round"], t["chat_id"]) in protected}
    # Historical reports spanning several launches also exclude a recipient
    # successfully reached in another included launch.
    covered = {t["peer"].lower() for t in relevant if t["campaign_id"] in selected_ids
               and (t["delivery_round"], t["peer"].lower()) in exclude}
    seen = set()
    sections = defaultdict(list)
    for job in sorted(jobs, key=lambda j: (j["batch"], j["id"])):
        for cells in sources[job["id"]]:
            handle = peer_name(cells[1][0])
            author = cells[0][0].strip().casefold()
            if author in seen or handle in covered or (job["delivery_round"], handle) in exclude:
                continue
            seen.add(author)
            sections[job["batch"]].append(cells)
    return dict(sections)


def title(number):
    return f"Неотправленные №{number}"


def publish(db, output):
    from unsent_pdf import render
    from pypdf import PdfReader
    for number, data, ids in db.execute("SELECT id,sections,campaigns FROM reports WHERE published=0 ORDER BY id").fetchall():
        subject = "CRM unsent " + hashlib.sha256((ids + data).encode()).hexdigest()
        dest = output / (title(number) + ".pdf")
        if not dest.exists():
            with tempfile.NamedTemporaryFile(dir=output, prefix=".unsent-", suffix=".tmp", delete=False) as stream:
                temporary = Path(stream.name)
            try:
                render(temporary, title(number), json.loads(data), subject)
                # Same-volume, atomic creation. Never overwrite an existing numbered PDF.
                try:
                    if os.name == 'nt':
                        os.rename(temporary, dest)  # Windows rename fails if the name exists.
                    else:
                        os.link(temporary, dest)
                except FileExistsError:
                    pass
            finally:
                temporary.unlink(missing_ok=True)
        if PdfReader(dest).metadata.subject != subject:
            raise FileExistsError(f"Номер PDF уже занят другим отчётом: {dest}")
        db.execute("UPDATE reports SET published=1 WHERE id=?", (number,))
        db.commit()
        print(dest, flush=True)


def process(db_path, workbook, output, state, backfill_ids=()):
    output.mkdir(parents=True, exist_ok=True)
    state.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(state, timeout=15) as db:
        db.executescript("""CREATE TABLE IF NOT EXISTS snapshots(id INTEGER PRIMARY KEY, rows_json TEXT NOT NULL, report INTEGER);
            CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY, campaigns TEXT NOT NULL UNIQUE, sections TEXT NOT NULL,
            published INTEGER NOT NULL DEFAULT 0);""")
        db.execute("BEGIN IMMEDIATE")
        jobs, targets = read_queue(db_path)
        tracked = dict(db.execute("SELECT id,report FROM snapshots"))
        new = [j for j in jobs if j["id"] not in tracked]
        if new:
            rows = source_batches(workbook, {j["batch"] for j in new})
            for j in new:
                entries = rows[j["batch"]]
                if "members" in j:
                    entries = [r for r in entries if r[0][0].strip().casefold() in j["members"]]
                    if len(entries) != len(j["members"]):
                        raise ValueError("Состав сохранённой пачки отличается от исходной таблицы")
                db.execute("INSERT INTO snapshots(id,rows_json) VALUES (?,?)",
                           (j["id"],json.dumps(entries,ensure_ascii=False)))
        groups = defaultdict(list)
        initial_ids = set(backfill_ids)
        if not initial_ids.issubset({j["id"] for j in jobs}):
            raise ValueError("Не найдены все указанные запуски")
        for j in jobs:
            if tracked.get(j["id"]) is None:
                groups["initial" if j["id"] in initial_ids else j["created"]].append(j)
        for group in groups.values():
            if any(j["state"] not in ("done", "stopped") for j in group):
                continue
            ids = [j["id"] for j in group]
            if any(t["campaign_id"] in ids and t["state"] == "sending" for t in targets):
                continue
            sources = {i:json.loads(db.execute("SELECT rows_json FROM snapshots WHERE id=?", (i,)).fetchone()[0]) for i in ids}
            sections = unsent_sections(group, targets, sources)
            number = 0
            if sections:
                reserved = db.execute("SELECT coalesce(max(id),0) FROM reports").fetchone()[0]
                files = [int(m[1]) for p in output.iterdir() if (m:=FILENAME.fullmatch(p.name))]
                number = max([reserved, *files]) + 1
                db.execute("INSERT INTO reports(id,campaigns,sections) VALUES (?,?,?)",
                           (number,json.dumps(ids),json.dumps(sections,ensure_ascii=False)))
            db.executemany("UPDATE snapshots SET report=? WHERE id=?", [(number,i) for i in ids])
        db.commit()
        if db.execute("SELECT 1 FROM reports WHERE published=0 LIMIT 1").fetchone():
            publish(db,output)
    db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("db","workbook","output","state"):
        parser.add_argument("--"+name, type=Path, required=True)
    parser.add_argument("--backfill-ids", type=int, nargs="+", default=[])
    args = parser.parse_args()
    try:
        process(args.db, args.workbook, args.output, args.state, args.backfill_ids)
    except Exception:
        args.state.parent.mkdir(parents=True,exist_ok=True)
        logging.basicConfig(filename=args.state.with_suffix(".log"), encoding="utf-8", level=logging.ERROR)
        logging.exception("Не удалось сформировать PDF")
        raise
