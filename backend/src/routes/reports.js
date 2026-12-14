import { Router } from 'express';
import { z } from 'zod';
import { bus } from '../bus.js';
import { validate } from '../middleware.js';
import { AdminReport, PRIORITIES, REPORT_CATEGORIES, nextId } from '../models.js';

const r = Router();

const reportSchema = z.object({
  category: z.enum(REPORT_CATEGORIES).default('office_problem'),
  priority: z.enum(PRIORITIES).default('medium'),
  title: z.string().trim().min(3, 'Title must be at least 3 characters').max(160),
  description: z.string().trim().min(5, 'Describe the problem or request').max(3000),
  anonymous: z.boolean().optional().default(false),
});

/** Developers / members submit an office problem or important issue directly to admins (submit-only; only admins can view reports). */
r.post('/', validate(reportSchema), async (req, res) => {
  const { category, priority, title, description, anonymous } = req.valid.body;
  const now = new Date();
  const doc = await AdminReport.create({
    _id: await nextId('reports'),
    reporterId: req.user.id,
    anonymous,
    category,
    priority,
    title,
    description,
    status: 'open',
    adminNote: '',
    createdAt: now,
    updatedAt: now,
  });
  bus.emit('change', { action: 'report.created', reportId: doc._id });
  res.status(201).json({ id: doc._id, ok: true });
});

export default r;
