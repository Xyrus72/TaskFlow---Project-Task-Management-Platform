import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { containsRx } from '../db.js';
import {
  AdminReport, HIRE_STATUSES, NewHire, PRIORITIES, Project,
  REPORT_CATEGORIES, REPORT_STATUSES, Task, Team, User, nextId,
} from '../models.js';
import { validate, idParam, HttpError } from '../middleware.js';
import { iso, usersById } from '../serialize.js';

const r = Router();

r.use((req, _res, next) => next(req.user.role === 'admin' ? undefined : new HttpError(403, 'Admins only')));

const listQuery = z.object({
  search: z.string().trim().max(100).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const roleSchema = z.object({ role: z.enum(['admin', 'member']) });

/** Users with how many teams, projects and open tasks they have. */
async function withCounts(users) {
  const ids = users.map((u) => u._id);
  const countBy = async (Model, match, field) => new Map((await Model.aggregate([
    { $match: match }, ...(field.startsWith('members.') ? [{ $unwind: '$members' }, { $match: { 'members.userId': { $in: ids } } }] : []),
    { $group: { _id: `$${field}`, n: { $sum: 1 } } },
  ])).map((x) => [x._id, x.n]));
  const [teams, projects, open] = await Promise.all([
    countBy(Team, { 'members.userId': { $in: ids } }, 'members.userId'),
    countBy(Project, { 'members.userId': { $in: ids } }, 'members.userId'),
    countBy(Task, { assigneeId: { $in: ids }, status: { $ne: 'done' } }, 'assigneeId'),
  ]);
  return users.map((u) => ({
    id: u._id, name: u.name, email: u.email, role: u.role, created_at: iso(u.createdAt),
    team_count: teams.get(u._id) || 0, project_count: projects.get(u._id) || 0, open_tasks: open.get(u._id) || 0,
  }));
}

r.get('/users', validate(listQuery, 'query'), async (req, res) => {
  const { search, page, limit } = req.valid.query;
  const rx = containsRx(search);
  const filter = { $or: [{ name: rx }, { email: rx }] };
  const [total, users] = await Promise.all([
    User.countDocuments(filter),
    // Admins first, then by name (case-insensitive).
    User.aggregate([
      { $match: filter },
      { $addFields: { _admin: { $cond: [{ $eq: ['$role', 'admin'] }, 0, 1] }, _name: { $toLower: '$name' } } },
      { $sort: { _admin: 1, _name: 1, _id: 1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
    ]),
  ]);
  res.json({ data: await withCounts(users), pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } });
});

r.patch('/users/:id', validate(roleSchema), async (req, res) => {
  const id = idParam(req.params.id, 'User');
  const user = await User.findById(id, { role: 1 }).lean();
  if (!user) throw new HttpError(404, 'User not found');
  const { role } = req.valid.body;
  if (user.role === 'admin' && role !== 'admin' && (await User.countDocuments({ role: 'admin' })) <= 1)
    throw new HttpError(400, 'The workspace needs at least one admin');
  await User.updateOne({ _id: id }, { $set: { role } });
  if (role !== 'admin' && (await User.countDocuments({ role: 'admin' })) === 0) {
    await User.updateOne({ _id: id }, { $set: { role: 'admin' } }); // a concurrent demotion got there first
    throw new HttpError(400, 'The workspace needs at least one admin');
  }
  res.json((await withCounts([await User.findById(id).lean()]))[0]);
});

/* ---------------- Admin Summary ---------------- */
r.get('/summary', async (_req, res) => {
  const [openReports, urgentReports, activeHires, totalUsers] = await Promise.all([
    AdminReport.countDocuments({ status: { $in: ['open', 'in_review'] } }),
    AdminReport.countDocuments({ status: { $in: ['open', 'in_review'] }, priority: { $in: ['urgent', 'high'] } }),
    NewHire.countDocuments({ status: { $ne: 'completed' } }),
    User.countDocuments(),
  ]);
  res.json({ openReports, urgentReports, activeHires, totalUsers });
});

/* ---------------- New Hires & Onboarding ---------------- */
const DEFAULT_ONBOARDING = [
  { id: 1, text: 'Laptop & hardware issued', done: false },
  { id: 2, text: 'Work email & SSO ready', done: false },
  { id: 3, text: 'Repository & tool access', done: false },
  { id: 4, text: 'Team introduction scheduled', done: false },
];

const hireCreateSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(120),
  position: z.string().trim().min(2, 'Position is required').max(100),
  department: z.string().trim().max(80).optional().default(''),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
  status: z.enum(HIRE_STATUSES).optional().default('pending'),
  notes: z.string().max(2000).optional().default(''),
  createAccount: z.boolean().optional().default(false),
  tempPassword: z.string().min(6, 'Temporary password must be at least 6 characters').max(100).optional(),
});

const hirePatchSchema = z.object({
  status: z.enum(HIRE_STATUSES).optional(),
  notes: z.string().max(2000).optional(),
  position: z.string().trim().min(2).max(100).optional(),
  department: z.string().trim().max(80).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
  toggleStepId: z.number().int().positive().optional(),
  checklist: z.array(z.object({
    id: z.number().int().positive(),
    text: z.string().trim().min(1).max(200),
    done: z.boolean(),
  })).optional(),
});

function hireOut(h) {
  return {
    id: h._id,
    name: h.name,
    email: h.email,
    position: h.position,
    department: h.department || '',
    start_date: h.startDate ?? null,
    status: h.status,
    notes: h.notes || '',
    checklist: h.checklist || [],
    account_user_id: h.accountUserId ?? null,
    created_at: iso(h.createdAt),
  };
}

r.get('/new-hires', async (_req, res) => {
  const rows = await NewHire.find({}).sort({ createdAt: -1, _id: -1 }).lean();
  res.json({ data: rows.map(hireOut) });
});

r.post('/new-hires', validate(hireCreateSchema), async (req, res) => {
  const { name, email, position, department, startDate = null, status, notes, createAccount, tempPassword } = req.valid.body;
  let accountUserId = null;

  if (createAccount) {
    if (!tempPassword) throw new HttpError(400, 'Temporary password is required to create a login account');
    if (await User.exists({ email })) throw new HttpError(409, 'That email already has a user account', { email: ['That email is already registered'] });
    const u = await User.create({
      _id: await nextId('users'),
      name,
      email,
      passwordHash: bcrypt.hashSync(tempPassword, 10),
      role: 'member',
    });
    accountUserId = u._id;
  }

  const hire = await NewHire.create({
    _id: await nextId('new_hires'),
    name,
    email,
    position,
    department,
    startDate,
    status,
    notes,
    checklist: DEFAULT_ONBOARDING.map((step) => ({ ...step })),
    accountUserId,
    createdBy: req.user.id,
  });
  res.status(201).json(hireOut(hire.toObject()));
});

r.patch('/new-hires/:id', validate(hirePatchSchema), async (req, res) => {
  const id = idParam(req.params.id, 'New hire');
  const existing = await NewHire.findById(id).lean();
  if (!existing) throw new HttpError(404, 'New hire not found');

  const b = req.valid.body;
  const set = {};
  if (b.status !== undefined) set.status = b.status;
  if (b.notes !== undefined) set.notes = b.notes;
  if (b.position !== undefined) set.position = b.position;
  if (b.department !== undefined) set.department = b.department;
  if (b.startDate !== undefined) set.startDate = b.startDate;
  if (b.checklist !== undefined) set.checklist = b.checklist;
  else if (b.toggleStepId !== undefined) {
    set.checklist = (existing.checklist || []).map((item) => (item.id === b.toggleStepId ? { ...item, done: !item.done } : item));
  }

  const updated = await NewHire.findByIdAndUpdate(id, { $set: set }, { returnDocument: 'after' }).lean();
  res.json(hireOut(updated));
});

r.delete('/new-hires/:id', async (req, res) => {
  const id = idParam(req.params.id, 'New hire');
  const deleted = await NewHire.deleteOne({ _id: id });
  if (!deleted.deletedCount) throw new HttpError(404, 'New hire not found');
  res.status(204).end();
});

/* ---------------- Office Problems & Admin Reports ---------------- */
const reportFilterQuery = z.object({
  status: z.enum(REPORT_STATUSES).optional(),
  category: z.enum(REPORT_CATEGORIES).optional(),
  priority: z.enum(PRIORITIES).optional(),
});

const reportPatchSchema = z.object({
  status: z.enum(REPORT_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  adminNote: z.string().max(2000).optional(),
});

async function hydrateReports(rows) {
  const reporterIds = rows.filter((x) => !x.anonymous && x.reporterId).map((x) => x.reporterId);
  const users = await usersById(reporterIds, { name: 1, email: 1 });
  return rows.map((x) => {
    const u = !x.anonymous ? users.get(x.reporterId) : null;
    return {
      id: x._id,
      anonymous: !!x.anonymous,
      reporter: u ? { id: u._id, name: u.name, email: u.email } : null,
      category: x.category,
      priority: x.priority,
      title: x.title,
      description: x.description,
      status: x.status,
      admin_note: x.adminNote || '',
      resolved_at: iso(x.resolvedAt),
      created_at: iso(x.createdAt),
      updated_at: iso(x.updatedAt),
    };
  });
}

r.get('/reports', validate(reportFilterQuery, 'query'), async (req, res) => {
  const q = req.valid.query;
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.category) filter.category = q.category;
  if (q.priority) filter.priority = q.priority;
  const rows = await AdminReport.find(filter).sort({ _id: -1 }).lean();
  res.json({ data: await hydrateReports(rows) });
});

r.patch('/reports/:id', validate(reportPatchSchema), async (req, res) => {
  const id = idParam(req.params.id, 'Report');
  const existing = await AdminReport.findById(id).lean();
  if (!existing) throw new HttpError(404, 'Report not found');

  const b = req.valid.body;
  const set = { updatedAt: new Date() };
  if (b.status !== undefined) {
    set.status = b.status;
    if (b.status !== existing.status) {
      set.resolvedAt = b.status === 'resolved' ? new Date() : null;
    }
  }
  if (b.priority !== undefined) set.priority = b.priority;
  if (b.adminNote !== undefined) set.adminNote = b.adminNote;

  const updated = await AdminReport.findByIdAndUpdate(id, { $set: set }, { returnDocument: 'after' }).lean();
  res.json((await hydrateReports([updated]))[0]);
});

r.delete('/reports/:id', async (req, res) => {
  const id = idParam(req.params.id, 'Report');
  const deleted = await AdminReport.deleteOne({ _id: id });
  if (!deleted.deletedCount) throw new HttpError(404, 'Report not found');
  res.status(204).end();
});

export default r;
