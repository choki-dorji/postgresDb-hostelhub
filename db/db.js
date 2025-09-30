// src/db.js
import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

// Prefer a single DATABASE_URL. Fallback to individual vars.
const {
  DATABASE_URL,
  PGHOST = 'localhost',
  PGPORT = '5432',
  PGDATABASE = 'hostelhub',
  PGUSER = 'postgres',
  PGPASSWORD = 'postgres',
  PGSSL = 'false', // set to 'true' in prod if needed
} = process.env;

const connectionConfig = DATABASE_URL
  ? { connectionString: DATABASE_URL, ssl: PGSSL === 'true' ? { rejectUnauthorized: false } : false }
  : {
      host: PGHOST,
      port: Number(PGPORT),
      database: PGDATABASE,
      user: PGUSER,
      password: PGPASSWORD,
      ssl: PGSSL === 'true' ? { rejectUnauthorized: false } : false,
    };

// Create a single shared pool
export const pool = new Pool(connectionConfig);

// Optional: quick self-test on first use
pool.on('connect', () => {
  // console.log('Postgres connected');
});

pool.on('error', (err) => {
  console.error('Unexpected Postgres error:', err);
});

// Graceful shutdown (nodemon, ctrl+c)
process.on('SIGINT', async () => {
  try {
    await pool.end();
    // console.log('Postgres pool closed');
    process.exit(0);
  } catch (e) {
    console.error('Error closing Postgres pool:', e);
    process.exit(1);
  }
});
