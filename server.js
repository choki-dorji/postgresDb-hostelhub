import express from 'express';
import pkg from 'pg';
import { env } from './config/env.js';
import app from './app.js';

const { Pool } = pkg;

// PostgreSQL connection
const pool = new Pool({
  host: env.dbHost || 'db',
  port: env.dbPort || 5432,
  user: env.dbUser || 'postgres',
  password: env.dbPassword || 'postgres',
  database: env.dbName || 'postgres',
  ssl: env.dbSsl || false,
});

// Test DB connection
pool.connect()
  .then(client => {
    console.log('PostgreSQL connected');
    client.release();

    // Start server after DB connection
    app.listen(env.port, () => {
      console.log(`Server running on http://localhost:${env.port}`);
    });
  })
  .catch(err => {
    console.error('PostgreSQL connection error:', err.message);
    process.exit(1);
  });

export default pool;
