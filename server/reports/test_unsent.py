import json
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import patch

from unsent import process, title


def author(i):
    return [[f"@author{i}",f"https://www.instagram.com/author{i}/"],
            [f"@peer{i}" if i != 3 else "Ссылка-приглашение", f"https://t.me/peer{i}"],
            *([["—",None]] * 7), [str(i),None]]


class UnsentReports(TestCase):
    def test_refill_uses_only_processed_rows_after_last_segment(self):
        from unsent import read_queue
        with TemporaryDirectory() as temp:
            queue = Path(temp) / "live.sqlite"
            with closing(sqlite3.connect(queue)) as db:
                db.executescript("""CREATE TABLE campaigns(id,batch,created,delivery_round,state);
                    CREATE TABLE targets(campaign_id,delivery_round,peer,chat_id,state,profile,reason);
                    INSERT INTO campaigns VALUES(1,50,100,-1,'done'),(2,51,100,-1,'running');
                    INSERT INTO targets VALUES(1,-1,'peer1',NULL,'skipped','{"instagram":"@author1"}','Адресат недоступен'),
                        (2,-1,'peer2',22,'skipped','{"instagram":"@author2"}','Повтор контакта');""")
                self.assertEqual(read_queue(queue)[0], [])
                db.execute("UPDATE campaigns SET state='done'")
                db.commit()
            jobs, _ = read_queue(queue)
            self.assertEqual([job["members"] for job in jobs], [{"@author1"}, set()])

    def test_saved_batch_reports_only_its_members_under_the_source_number(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            queue, state, out = root/"live.sqlite", root/"state.sqlite", root/"pdf"
            with closing(sqlite3.connect(queue)) as db:
                db.executescript("""CREATE TABLE campaigns(id,batch,created,delivery_round,state);
                    CREATE TABLE targets(campaign_id,delivery_round,peer,chat_id,state);
                    CREATE TABLE saved_batches(number,source_batch,contacts);
                    INSERT INTO campaigns VALUES(1,-1,100,0,'stopped');
                    INSERT INTO targets VALUES(1,0,'peer2',NULL,'pending');""")
                db.execute("INSERT INTO saved_batches VALUES(-1,35,?)", (json.dumps([{"instagram":"@author2"}]),))
                db.commit()
            with patch("unsent.source_batches", return_value={35:[author(1),author(2)]}):
                process(queue, root/"unused.xlsx", out, state)
            with closing(sqlite3.connect(state)) as ledger:
                sections = json.loads(ledger.execute("SELECT sections FROM reports").fetchone()[0])
                self.assertEqual(sections, {"35":[author(2)]})

    def test_combined_initial_export_and_retries(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            queue, state, out = root/"live.sqlite", root/"state.sqlite", root/"pdf"
            db = sqlite3.connect(queue)
            db.executescript("""CREATE TABLE campaigns(id,batch,created,delivery_round,state);
                CREATE TABLE targets(campaign_id,delivery_round,peer,chat_id,state);
                INSERT INTO campaigns VALUES (1,35,100,0,'stopped'),(2,39,200,0,'done');
                INSERT INTO targets VALUES (1,0,'peer1',11,'sent'),(1,0,'peer2',NULL,'pending'),
                (2,0,'peer4',NULL,'skipped'),(2,0,'peer5',15,'uncertain');""")
            source = {35:[author(i) for i in [1,2,3]],39:[author(i) for i in [4,5]]}
            def scan(ids=()):
                with patch("unsent.source_batches", return_value=source):
                    process(queue, root/"unused.xlsx", out, state, ids)
            scan([1,2])
            scan()
            self.assertEqual([p.name for p in out.glob("*.pdf")], [title(1)+".pdf"])
            with closing(sqlite3.connect(state)) as ledger:
                sections = json.loads(ledger.execute("SELECT sections FROM reports").fetchone()[0])
            self.assertEqual({k:[r[-1][0] for r in v] for k,v in sections.items()}, {"35":["2","3"],"39":["4"]})
            db.executescript("""INSERT INTO campaigns VALUES (3,35,300,0,'paused');
                UPDATE targets SET campaign_id=3,state='pending' WHERE peer='peer2';""")
            scan()
            self.assertFalse((out/(title(2)+".pdf")).exists())
            db.executescript("""UPDATE targets SET state='sent',chat_id=12 WHERE peer='peer2';
                UPDATE campaigns SET state='stopped' WHERE id=3;""")
            scan()
            scan()
            with closing(sqlite3.connect(state)) as ledger:
                sections=json.loads(ledger.execute("SELECT sections FROM reports WHERE id=2").fetchone()[0])
                self.assertEqual([r[-1][0] for r in sections["35"]],["3"])
                self.assertEqual(ledger.execute("SELECT count(*) FROM reports").fetchone()[0],2)
            db.close()


if __name__ == "__main__":
    main()
