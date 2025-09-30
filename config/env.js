// config/env.js
import dotenv from 'dotenv';
dotenv.config();

export const env = {
  port: process.env.PORT || 3000,
  jwtSecrete: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN,
  // PostgreSQL config
  dbHost: process.env.DB_HOST || 'db',
  dbPort: process.env.DB_PORT || 5432,
  dbUser: process.env.DB_USER || 'postgres',
  dbPassword: process.env.DB_PASSWORD || 'postgres',
  dbName: process.env.DB_NAME || 'postgres',
  dbSsl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
};
