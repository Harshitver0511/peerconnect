"""Small SQLite bridge for the desktop main process, using stdlib sqlite3."""
import json
import sqlite3
import sys


def main():
    if len(sys.argv) != 3:
        raise ValueError('Expected database path and operation')
    path, operation = sys.argv[1:]
    db = sqlite3.connect(path, timeout=5)
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA synchronous=FULL')
    db.execute('CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.execute('CREATE TABLE IF NOT EXISTS lease (singleton INTEGER PRIMARY KEY CHECK(singleton=1), session_id TEXT NOT NULL, host_key TEXT NOT NULL, epoch INTEGER NOT NULL, caps TEXT NOT NULL)')
    data = json.load(sys.stdin)
    with db:
        if operation == 'get':
            row = db.execute('SELECT value FROM records WHERE key=?', (data['key'],)).fetchone()
            result = json.loads(row[0]) if row else None
        elif operation == 'put':
            db.execute('INSERT INTO records(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', (data['key'], json.dumps(data['value'])))
            result = True
        elif operation == 'grant':
            cursor = db.execute('INSERT OR IGNORE INTO lease VALUES(1,?,?,?,?)', (data['sessionId'], data['hostKey'], data['epoch'], json.dumps(data['caps'])))
            result = cursor.rowcount == 1
        elif operation == 'release':
            db.execute('DELETE FROM lease WHERE session_id=?', (data['sessionId'],))
            result = True
        elif operation == 'reset-lease':
            db.execute('DELETE FROM lease')
            result = True
        else:
            raise ValueError('Unknown store operation')
    print(json.dumps(result))
    db.close()


if __name__ == '__main__':
    main()
