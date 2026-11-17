import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import db from './index.js';
import config from '../config.js';
import { log } from '../lib/logger.js';
import { BCRYPT_ROUNDS } from '../lib/accounts.js';
import { parseExamMarkdown, SAMPLE_EXAM_MARKDOWN } from '../../../shared/exam-format.js';
import { assignItemIds } from '../../../shared/template-schema.js';
import {
  SAMPLE_LAB_CONTENT,
  SAMPLE_LAB_DESCRIPTION,
  SAMPLE_LAB_TITLE,
  SAMPLE_LAB_VARIABLES,
} from '../../../shared/sample-lab.js';

/** True when no instructor exists yet, i.e. the seeder is about to create one. */
export function needsBootstrapInstructor() {
  return db.prepare('SELECT COUNT(*) AS n FROM instructors').get().n === 0;
}

/**
 * Usernames whose password is still the public development default. Checked
 * against the stored hash (not the env var), so the start-up warning stops the
 * moment the password is changed in the portal — the old env-based warning
 * kept printing after every restart and read as if the change had been lost.
 */
export function accountsOnDefaultPassword() {
  return db
    .prepare('SELECT username, password_hash FROM instructors WHERE password_changed_at IS NULL')
    .all()
    .filter((r) => bcrypt.compareSync(config.devSeedPassword, r.password_hash))
    .map((r) => r.username);
}

/**
 * Idempotently ensure a bootstrap instructor and a sample template exist.
 * Safe to call on every start-up.
 */
export function ensureSeed() {
  let instructorId;
  if (needsBootstrapInstructor()) {
    const hash = bcrypt.hashSync(config.seedInstructor.password, BCRYPT_ROUNDS);
    // The bootstrap account is the admin (routes/auth.js).
    const info = db
      .prepare('INSERT INTO instructors (username, password_hash, is_admin) VALUES (?, ?, 1)')
      .run(config.seedInstructor.username, hash);
    instructorId = info.lastInsertRowid;
    log.info('seed.instructor', { username: config.seedInstructor.username });
  } else {
    instructorId = db.prepare('SELECT id FROM instructors ORDER BY id LIMIT 1').get().id;
  }

  const templateCount = db.prepare('SELECT COUNT(*) AS n FROM templates').get().n;
  if (templateCount === 0) {
    const username = db
      .prepare('SELECT username FROM instructors WHERE id = ?')
      .get(instructorId).username;
    const exam = parseExamMarkdown(SAMPLE_EXAM_MARKDOWN);
    const samples = [
      {
        kind: 'lab',
        title: SAMPLE_LAB_TITLE,
        description: SAMPLE_LAB_DESCRIPTION,
        content: structuredClone(SAMPLE_LAB_CONTENT),
        variables: SAMPLE_LAB_VARIABLES,
      },
      {
        kind: 'exam',
        title: exam.title,
        description: exam.description,
        content: exam.content,
        variables: exam.variables,
      },
    ];
    const insert = db.prepare(
      `INSERT INTO templates (kind, title, description, content, variables, version, created_by)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    );
    const audit = db.prepare(
      `INSERT INTO template_audit (template_id, template_title, action, version, snapshot, instructor_id, instructor_username)
       VALUES (?, ?, 'created', 1, ?, ?, ?)`,
    );
    for (const t of samples) {
      // Stable ids, as a save would give them (lib/contentRemap.js).
      assignItemIds(t.content, (sec) => (t.kind === 'exam' ? sec.items : sec.steps) || []);
      const info = insert.run(
        t.kind,
        t.title,
        t.description,
        JSON.stringify(t.content),
        JSON.stringify(t.variables),
        instructorId,
      );
      audit.run(info.lastInsertRowid, t.title, JSON.stringify(t), instructorId, username);
      log.info('seed.template', { kind: t.kind, title: t.title });
    }
  }
}

// Allow `npm run seed` as a standalone command.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  ensureSeed();
  console.log('  Seeding complete.');
  process.exit(0);
}
