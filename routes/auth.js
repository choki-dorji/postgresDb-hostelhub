// routes/auth.pg.js
import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { pool } from '../db/db.js';
import { validationResult } from 'express-validator';
import { loginValidator } from '../validators/auth-validators.js';
import { asyncHandler } from '../utils/async-handler.js';
import AppError from '../utils/app-error.js';
import { auth } from '../middleware/auth.js';
import dotenv from 'dotenv';

dotenv.config();
const router = express.Router();

/* -------------------------------- helpers ------------------------------- */
function shapeUser(u) {
  return {
    id: u.id,                     // UUID
    name: u.name,
    email: u.email,
    role: u.role,
  };
}

/* ------------------------------ seed admin ------------------------------ */
// POST /api/auth/seed-admin  (dev only; remove/disable in prod)
router.post(
  '/seed-admin',
  asyncHandler(async (_req, res) => {
    const exists = await pool.query(`SELECT 1 FROM users WHERE role='ADMIN' LIMIT 1`);
    if (exists.rowCount) return res.json({ message: 'Admin already exists' });

    const name = 'Super Admin';
    const email = 'admin@hostelhub.local';
    const rawPassword = 'Admin@12345';
    const hashed = await bcrypt.hash(rawPassword, 10);

    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password, role, gender)
       VALUES ($1, $2, $3, 'ADMIN', 'male')
       RETURNING id, name, email, role`,
      [name, email.toLowerCase(), hashed]
    );

    return res.json({ message: 'Admin created', id: rows[0].id });
  })
);

/* --------------------------------- login -------------------------------- */
// POST /api/auth/login
router.post(
  '/login',
  loginValidator,
  asyncHandler(async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) throw new AppError('Invalid credentials', 422);

    const { email, password } = req.body;

    const { rows } = await pool.query(
      `SELECT id, name, email, password, role
       FROM users
       WHERE email = $1`,
      [String(email).toLowerCase()]
    );
    const user = rows[0];
    if (!user) throw new AppError('Invalid email or password', 401);

    const ok = await bcrypt.compare(password, user.password);
    if (!ok) throw new AppError('Invalid email or password', 401);

    const token = jwt.sign({ id: user.id, role: user.role }, env.jwtSecrete, {
      expiresIn: env.jwtExpiresIn,
    });

    res.json({ token, user: shapeUser(user) });
  })
);

/* ------------------------------- register ------------------------------- */
// POST /api/auth/register
router.post(
  '/register',
  loginValidator, // if it validates email/password; add extra rules if needed
  asyncHandler(async (req, res) => {
    const { name, email, password, role, gender } = req.body;

    // Check duplicate email
    const existing = await pool.query(`SELECT 1 FROM users WHERE email=$1`, [
      String(email).toLowerCase(),
    ]);
    if (existing.rowCount) throw new AppError('Email already registered', 409);

    // Hash & insert
    const hashed = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password, role, gender)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, email, role`,
      [
        String(name).trim(),
        String(email).toLowerCase(),
        hashed,
        String(role).toUpperCase(),     // must be one of your enum values
        String(gender).toLowerCase(),   // 'male' | 'female'
      ]
    );

    const user = rows[0];
    const token = jwt.sign({ id: user.id, role: user.role }, env.jwtSecrete, {
      expiresIn: env.jwtExpiresIn,
    });

    res.status(201).json({
      message: 'User registered successfully',
      token,
      user: shapeUser(user),
    });
  })
);

/* ---------------------------------- me ---------------------------------- */
// GET /api/auth/me
router.get(
  '/me',
  auth,
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, name, email, role, gender, profile, phone
       FROM users
       WHERE id=$1`,
      [req.user.id]
    );
    if (!rows.length) {
      return res.status(401).json({ message: 'Not authenticated' });
    }
    const u = rows[0];
    res.json({
      user: {
        _id: u.id,                        // keep _id for frontend compatibility if needed
        name: u.name,
        email: u.email,
        role: u.role,
        gender: u.gender,
        profile: u.profile || {},
        phone: u.phone ?? '',
      },
    });
  })
);

/* -------------------------------- logout -------------------------------- */
// POST /api/auth/logout
router.post('/logout', (_req, res) => {
  // stateless JWT: nothing to revoke server-side unless you maintain a denylist
  res.json({ message: 'Logged out' });
});

export default router;
