// routes/users.pg.js
import express from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'url';
import { pool } from '../db/db.js';
import { auth } from '../middleware/auth.js';
import { requireRole } from '../middleware/require-role.js';
import { asyncHandler } from '../utils/async-handler.js';

const router = express.Router();

// ---------- File upload config ----------
const AVATAR_DIR = 'uploads/avatars';
fs.mkdirSync(AVATAR_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, AVATAR_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const name = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, name);
  },
});

function fileFilter(_req, file, cb) {
  if (/^image\/(png|jpe?g|webp|gif)$/.test(file.mimetype)) cb(null, true);
  else cb(new Error('Only images (PNG/JPG/WebP/GIF) are allowed'));
}

const uploadAvatar = multer({
  storage,
  fileFilter,
  limits: { fileSize: 3 * 1024 * 1024 }, // 3MB
});

// Small helpers
const toUuid = (v) => (typeof v === 'string' ? v.trim() : v);

// ---------- POST /api/users/:id/avatar ----------
router.post(
  '/:id/avatar',
  auth,
  requireRole('ADMIN', 'WARDEN', 'MAINTENANCE', 'RESIDENT'),
  uploadAvatar.single('avatar'),
  asyncHandler(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const userId = toUuid(req.params.id);
    // make sure user exists
    const { rowCount } = await pool.query('SELECT 1 FROM users WHERE id = $1', [userId]);
    if (!rowCount) return res.status(404).json({ error: 'User not found' });

    const url = `/${AVATAR_DIR}/${req.file.filename}`;

    // jsonb_set(profile, '{avatarUrl}', '"...url..."', true)
    await pool.query(
      `UPDATE users 
       SET profile = jsonb_set(COALESCE(profile, '{}'::jsonb), '{avatarUrl}', to_jsonb($2::text), true),
           updated_at = now()
       WHERE id = $1`,
      [userId, url]
    );

    res.json({ url });
  })
);

/**
 * GET /api/users
 * Query:
 *  - role=RESIDENT|WARDEN|ADMIN|MAINTENANCE
 *  - unassigned=true (RESIDENTs not assigned to any room)
 *  - gender=male|female
 *  - q=search (name/email/studentId)
 *  - limit=50 (default 50, max 200)
 */
router.get(
  '/',
  auth,
  requireRole('ADMIN', 'WARDEN'),
  asyncHandler(async (req, res) => {
    const { role, unassigned, q, gender, limit } = req.query;
    const max = Math.min(parseInt(limit, 10) || 50, 200);

    const clauses = [];
    const params = [];
    let i = 1;

    if (role) {
      clauses.push(`role = $${i++}`);
      params.push(String(role).toUpperCase());
    }

    if (gender) {
      clauses.push(`gender = $${i++}`);
      params.push(String(gender).toLowerCase());
    }

    if (q) {
      // ILIKE on name/email/profile->>'studentId'
      clauses.push(`(
        name ILIKE $${i} OR
        email ILIKE $${i} OR
        COALESCE(profile->>'studentId','') ILIKE $${i}
      )`);
      params.push(`%${q}%`);
      i++;
    }

    if (unassigned === 'true') {
      // users not present in room_occupants
      clauses.push(`NOT EXISTS (SELECT 1 FROM room_occupants ro WHERE ro.user_id = users.id)`);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const sql = `
      SELECT id, name, email, role, gender, created_at,
             COALESCE(profile->>'studentId','') AS studentId
      FROM users
      ${where}
      ORDER BY name ASC
      LIMIT $${i}
    `;
    params.push(max);

    const { rows } = await pool.query(sql, params);
    res.json(
      rows.map((u) => ({
        _id: u.id,                     // keep same shape as your frontend expects
        name: u.name,
        email: u.email,
        role: u.role,
        gender: u.gender,
        createdAt: u.created_at,
        studentId: u.studentid,
      }))
    );
  })
);

// GET /api/users/maintenance  — list maintenance staff
router.get(
  '/maintenance',
  auth,
  requireRole('ADMIN', 'WARDEN', 'MAINTENANCE'),
  asyncHandler(async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT id, name, email, role
       FROM users
       WHERE role = 'MAINTENANCE'
       ORDER BY name ASC`
    );
    res.json(rows);
  })
);

// GET /api/users/total-user — counts by role
router.get(
  '/total-user',
  auth,
  requireRole('ADMIN', 'WARDEN'),
  asyncHandler(async (_req, res) => {
    const q = `SELECT role, COUNT(*)::int AS c FROM users WHERE role IN ('WARDEN','RESIDENT','MAINTENANCE') GROUP BY role`;
    const { rows } = await pool.query(q);
    const map = Object.fromEntries(rows.map((r) => [r.role, r.c]));
    res.json({
      warden: map.WARDEN || 0,
      resident: map.RESIDENT || 0,
      maintenence: map.MAINTENANCE || 0,
    });
  })
);

// GET /api/users/:id — safe view
router.get(
  '/:id',
  auth,
  requireRole('ADMIN', 'WARDEN'),
  asyncHandler(async (req, res) => {
    const userId = toUuid(req.params.id);
    const { rows } = await pool.query(
      `SELECT id, name, email, role, gender, created_at, profile
       FROM users WHERE id = $1`,
      [userId]
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    const u = rows[0];
    res.json({
      _id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      gender: u.gender,
      createdAt: u.created_at,
      profile: u.profile || {},
    });
  })
);

// POST /api/users — create user (ADMIN)
router.post(
  '/',
  auth,
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const { name, email, password, role, gender, profile } = req.body || {};

    if (!name || !email || !role || !gender) {
      return res.status(400).json({ error: 'name, email, role, and gender are required' });
    }

    const normalized = {
      name: String(name).trim(),
      email: String(email).trim().toLowerCase(),
      password: (password ? String(password) : String(name)).trim(), // default = name (same caveat)
      role: String(role).toUpperCase(),
      gender: String(gender).toLowerCase(),
      profile: profile || {},
    };

    // unique email check
    const { rowCount: exists } = await pool.query(
      'SELECT 1 FROM users WHERE email = $1',
      [normalized.email]
    );
    if (exists) return res.status(409).json({ error: 'Email already in use' });

    const hashed = await bcrypt.hash(normalized.password, 10);

    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password, role, gender, profile)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, name, email, role, gender, created_at, profile`,
      [normalized.name, normalized.email, hashed, normalized.role, normalized.gender, normalized.profile]
    );

    const u = rows[0];
    res.status(201).json({
      _id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      gender: u.gender,
      createdAt: u.created_at,
      profile: u.profile || {},
    });
  })
);

// PATCH /api/users/:id — update user (multiple roles allowed)
router.patch(
  '/:id',
  auth,
  requireRole('ADMIN', 'WARDEN', 'MAINTENANCE', 'RESIDENT'),
  asyncHandler(async (req, res) => {
    const userId = toUuid(req.params.id);
    const { name, email, role, gender, profile, password, phone } = req.body || {};

    // Load current
    const { rows: curRows } = await pool.query('SELECT * FROM users WHERE id=$1', [userId]);
    if (!curRows.length) return res.status(404).json({ error: 'User not found' });
    const current = curRows[0];

    // email uniqueness if changing
    let nextEmail = current.email;
    if (email && email.toLowerCase() !== current.email.toLowerCase()) {
      const normalized = String(email).toLowerCase();
      const { rowCount: taken } = await pool.query(
        'SELECT 1 FROM users WHERE email=$1 AND id<>$2',
        [normalized, userId]
      );
      if (taken) return res.status(409).json({ error: 'Email already in use' });
      nextEmail = normalized;
    }

    // build partial update
    const sets = [];
    const vals = [];
    let i = 1;

    if (name != null) { sets.push(`name=$${i++}`); vals.push(String(name).trim()); }
    if (email != null) { sets.push(`email=$${i++}`); vals.push(nextEmail); }
    if (role != null) { sets.push(`role=$${i++}`); vals.push(String(role).toUpperCase()); }
    if (gender != null) { sets.push(`gender=$${i++}`); vals.push(String(gender).toLowerCase()); }
    if (phone != null) { sets.push(`phone=$${i++}`); vals.push(String(phone)); }

    // profile merge: profile = COALESCE(profile,'{}') || $jsonb
    if (profile != null && typeof profile === 'object') {
      sets.push(`profile = COALESCE(profile, '{}'::jsonb) || $${i++}::jsonb`);
      vals.push(JSON.stringify(profile));
    }

    // password (hash if provided)
    if (password) {
      const hashed = await bcrypt.hash(String(password), 10);
      sets.push(`password=$${i++}`);
      vals.push(hashed);
    }

    if (!sets.length) {
      // nothing to update
      const { rows } = await pool.query(
        `SELECT id, name, email, role, gender, created_at, profile FROM users WHERE id=$1`,
        [userId]
      );
      const u = rows[0];
      return res.json({
        _id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        gender: u.gender,
        createdAt: u.created_at,
        profile: u.profile || {},
      });
    }

    sets.push(`updated_at = now()`);

    const { rows } = await pool.query(
      `UPDATE users SET ${sets.join(', ')} WHERE id=$${i} 
       RETURNING id, name, email, role, gender, created_at, profile`,
      [...vals, userId]
    );

    const u = rows[0];
    res.json({
      _id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      gender: u.gender,
      createdAt: u.created_at,
      profile: u.profile || {},
    });
  })
);

// DELETE /api/users/:id — remove user, unassign from rooms, fix statuses
router.delete(
  '/:id',
  auth,
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const userId = toUuid(req.params.id);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // ensure exists
      const { rows: uRows } = await client.query('SELECT id FROM users WHERE id=$1', [userId]);
      if (!uRows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'User not found' });
      }

      // Which rooms will be affected by unassignment?
      const { rows: occRooms } = await client.query(
        `SELECT room_id FROM room_occupants WHERE user_id=$1`,
        [userId]
      );

      // Unassign the user from all rooms
      await client.query(`DELETE FROM room_occupants WHERE user_id=$1`, [userId]);

      // For each affected room, if no occupants remain and status was OCCUPIED, set AVAILABLE
      for (const r of occRooms) {
        const roomId = r.room_id;
        const { rows: cntRows } = await client.query(
          `SELECT 
             (SELECT COUNT(*)::int FROM room_occupants WHERE room_id=$1) AS c,
             status
           FROM rooms
           WHERE id=$1`,
          [roomId]
        );
        const c = cntRows[0]?.c ?? 0;
        const status = cntRows[0]?.status;
        if (c === 0 && status === 'OCCUPIED') {
          await client.query(
            `UPDATE rooms SET status='AVAILABLE', updated_at=now() WHERE id=$1`,
            [roomId]
          );
        }
        // (If you use the occupancy trigger I shared earlier, current_occupancy will already be in sync.)
      }

      // Finally delete the user
      await client.query('DELETE FROM users WHERE id=$1', [userId]);

      await client.query('COMMIT');
      res.status(204).send();
    } catch (e) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: e.message || 'Failed to delete user' });
    } finally {
      client.release();
    }
  })
);

export default router;
