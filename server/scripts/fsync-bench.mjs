#!/usr/bin/env node
/**
 * How fast can this machine's storage commit an exam autosave?
 *
 * Every save is one small SQLite transaction (participants.answers, plus a
 * history row now and then). In WAL mode with synchronous=FULL each commit
 * waits for an fsync of the WAL; with NORMAL it does not (the WAL is synced
 * at checkpoints), which is far faster on SD cards but can lose the last
 * moments of commits on a power cut (never corrupts). This measures both on
 * the disk you point it at, so DB_SYNCHRONOUS can be chosen on numbers
 * (docs/PRODUCTION_READINESS.md, load/README.md).
 *
 *   node server/scripts/fsync-bench.mjs [--dir /var/lib/vlabs] [--n 2000]
 *        [--sync FULL|NORMAL|both] [--bytes 4000] [--seats 100]
 *
 * --dir must be on the storage the database lives on (the SD card on a Pi);
 * the default is the OS temp directory, which may be a RAM disk. A scratch
 * database is created there and removed afterwards; the real one is never
 * touched. On the Pi: sudo -u vlabs node /opt/vlabs/server/scripts/fsync-bench.mjs --dir /var/lib/vlabs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const dir = arg('dir', os.tmpdir());
const n = Math.max(50, Number(arg('n', 2000)) || 2000);
const bytes = Math.max(10, Number(arg('bytes', 4000)) || 4000);
const seats = Math.max(1, Number(arg('seats', 100)) || 100);
const modes =
  String(arg('sync', 'both')).toUpperCase() === 'BOTH'
    ? ['FULL', 'NORMAL']
    : [String(arg('sync', 'FULL')).toUpperCase()];

const pct = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const ms = (v) => `${v.toFixed(2)} ms`;

function bench(mode) {
  const file = path.join(dir, `vlabs-fsync-bench-${process.pid}-${mode}.sqlite`);
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma(`synchronous = ${mode}`);
    db.exec(`
      CREATE TABLE participants (id INTEGER PRIMARY KEY, answers TEXT NOT NULL DEFAULT '{}',
                                 last_seen_at TEXT);
      CREATE TABLE exam_answer_events (id INTEGER PRIMARY KEY, participant_id INTEGER,
                                       question_key TEXT, response TEXT, at TEXT);
    `);
    const insertSeat = db.prepare('INSERT INTO participants (id) VALUES (?)');
    for (let i = 1; i <= seats; i += 1) insertSeat.run(i);
    const save = db.prepare('UPDATE participants SET answers = ?, last_seen_at = ? WHERE id = ?');
    const event = db.prepare(
      'INSERT INTO exam_answer_events (participant_id, question_key, response, at) VALUES (?, ?, ?, ?)',
    );
    // One autosave: the answers JSON, and (one save in ten) a history row.
    const autosave = db.transaction((seat, i) => {
      const text = 'x'.repeat(bytes - 20) + String(i).padStart(20, '0');
      const now = new Date().toISOString();
      save.run(JSON.stringify({ '0.0': text }), now, seat);
      if (i % 10 === 0) event.run(seat, '0.0', text, now);
    });

    const times = [];
    const start = performance.now();
    for (let i = 0; i < n; i += 1) {
      const t = performance.now();
      autosave((i % seats) + 1, i);
      times.push(performance.now() - t);
    }
    const total = (performance.now() - start) / 1000;
    times.sort((a, b) => a - b);
    return {
      mode,
      commits: n,
      per_second: Math.round(n / total),
      p50: pct(times, 50),
      p95: pct(times, 95),
      p99: pct(times, 99),
      max: times[times.length - 1],
    };
  } finally {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  }
}

console.log(
  `fsync-bench: ${n} autosaves of ${bytes} B over ${seats} seats in ${dir} (${os.hostname()}, ${os.platform()} ${os.arch()})`,
);
for (const mode of modes) {
  const r = bench(mode);
  console.log(
    `  synchronous=${r.mode.padEnd(6)} ${String(r.per_second).padStart(6)} commits/s · ` +
      `p50 ${ms(r.p50)} · p95 ${ms(r.p95)} · p99 ${ms(r.p99)} · max ${ms(r.max)}`,
  );
}
console.log(
  '  (a commit is one save; the server also spends time on JSON, HTTP and TLS, which k6 measures)',
);
