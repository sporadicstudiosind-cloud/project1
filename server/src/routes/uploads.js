import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireAuth, HttpError } from '../middleware.js';
import { uploadMaxFor } from '../custom-roles.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Same resolution as app.js (which cannot be imported here without a cycle).
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(here, '..', '..', 'data', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Extensions the browser would render as active content when served from this origin.
// Such files are stored without an extension so they are served as application/octet-stream.
const ACTIVE_EXTENSIONS = new Set(['html', 'htm', 'xhtml', 'xht', 'mht', 'mhtml', 'shtml', 'svg', 'svgz', 'xml', 'js', 'mjs', 'php']);

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (_req, file, cb) => {
    let ext = path.extname(file.originalname || '').slice(1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    if (ACTIVE_EXTENSIONS.has(ext)) ext = '';
    cb(null, crypto.randomBytes(16).toString('hex') + (ext ? `.${ext}` : ''));
  },
});

// One parser per cap: holders of the bigger_uploads perk get the larger one (see custom-roles.js).
const uploaders = new Map();
const uploaderFor = (max) => {
  if (!uploaders.has(max)) uploaders.set(max, multer({ storage, limits: { fileSize: max, files: 1 } }).single('file'));
  return uploaders.get(max);
};
const mb = (n) => `${Math.round(n / (1024 * 1024))}MB`;

const router = Router();

router.post('/', requireAuth, (req, res, next) => {
  const max = uploadMaxFor(req.user);
  uploaderFor(max)(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, `File too large (max ${mb(max)})`));
      if (err.name === 'MulterError') return next(new HttpError(400, err.message));
      return next(err);
    }
    if (!req.file) return next(new HttpError(400, 'No file uploaded'));
    res.status(201).json({
      url: `/uploads/${req.file.filename}`,
      name: req.file.originalname,
      type: req.file.mimetype,
    });
  });
});

export default router;
