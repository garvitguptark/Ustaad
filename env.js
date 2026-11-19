// Imported first so .env is loaded before any other module reads process.env.
import path from 'node:path';
try { process.loadEnvFile(path.join(import.meta.dirname, '.env')); } catch { /* no .env file: use the real environment */ }
