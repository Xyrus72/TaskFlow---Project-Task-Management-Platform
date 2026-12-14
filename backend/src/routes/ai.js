import { spawn } from 'node:child_process';
import { Router } from 'express';
import { z } from 'zod';
import { HttpError, validate } from '../middleware.js';
import {
  Activity, AdminReport, ChatMessage, ChatRead, Comment, LABEL_COLORS, NewHire, Notification,
  PRIORITIES, Project, STATUSES, Task, Team, User, VoiceClip, nextId,
} from '../models.js';
import { logActivity, today } from '../db.js';
import { createMessage } from '../chat.js';
import { mentionedIds, notify } from '../notify.js';
import { hydrateTask, memberList, PROJECT_RANK } from '../serialize.js';
import { bus } from '../bus.js';

const router = Router();

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const DEFAULT_MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:3b-instruct-q4_K_M';

/** Strictly restrict every AI endpoint to workspace admins. */
function requireAdmin(req, _res, next) {
  if (req.user?.role !== 'admin') throw new HttpError(403, 'Admin access required');
  next();
}

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Message is required').max(2000),
  currentPath: z.string().max(300).optional().default('/'),
  model: z.string().max(120).optional(),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(2000),
  })).max(10).optional().default([]),
});

/* ---------------- Fuzzy entity resolvers ---------------- */

function norm(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/\bversion\s*(\d+)\b/g, 'v$1')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreMatch(query, targetName) {
  const q = norm(query);
  const t = norm(targetName);
  if (!q || !t) return 0;
  if (q === t) return 100;
  if (t.includes(q) || q.includes(t)) return 80;
  const tWords = t.split(' ').filter((w) => w.length >= 2);
  if (!tWords.length) return 0;
  const hits = tWords.filter((w) => q.includes(w)).length;
  return hits ? Math.round((hits / tWords.length) * 60) + hits * 5 : 0;
}

function parsePageContext(currentPath = '/') {
  const [pathname, search = ''] = String(currentPath).split('?');
  const params = new URLSearchParams(search);
  const projMatch = pathname.match(/^\/projects\/(\d+)(?:\/([a-z]+))?/);
  const teamMatch = pathname.match(/^\/teams\/(\d+)/);
  return {
    currentPath,
    activeProjectId: projMatch ? Number(projMatch[1]) : null,
    activeTab: projMatch ? (projMatch[2] || 'board') : null,
    activeTeamId: teamMatch ? Number(teamMatch[1]) : null,
    activeTaskId: Number(params.get('task')) || null,
  };
}

function resolveProject(ref, projects, ctx) {
  if (ref === null || ref === undefined || ref === '' || /^(here|current|this|this project|active)$/i.test(String(ref).trim())) {
    if (ctx.activeProjectId) return projects.find((p) => p._id === ctx.activeProjectId) || null;
    return null;
  }
  const asNum = Number(ref);
  if (Number.isInteger(asNum) && asNum > 0) {
    const byId = projects.find((p) => p._id === asNum);
    if (byId) return byId;
  }
  let best = null;
  let bestScore = 0;
  for (const p of projects) {
    const s = scoreMatch(ref, p.name);
    if (s > bestScore) { bestScore = s; best = p; }
  }
  return bestScore >= 20 ? best : null;
}

function resolveUser(ref, users, excludeId = null) {
  if (ref === null || ref === undefined || ref === '') return null;
  const pool = excludeId ? users.filter((u) => u._id !== excludeId) : users;
  const asNum = Number(ref);
  if (Number.isInteger(asNum) && asNum > 0) {
    const byId = pool.find((u) => u._id === asNum);
    if (byId) return byId;
  }
  const q = norm(ref);
  if (!q || q === 'none' || q === 'unassigned' || q === 'null') return null;
  let best = null;
  let bestScore = 0;
  for (const u of pool) {
    const first = norm(u.name).split(' ')[0];
    const emailHandle = norm(u.email.split('@')[0]);
    const s = Math.max(scoreMatch(q, u.name), q === first ? 90 : 0, q === emailHandle ? 85 : 0);
    if (s > bestScore) { bestScore = s; best = u; }
  }
  return bestScore >= 25 ? best : null;
}

function resolveTeam(ref, teams, ctx) {
  if (ref === null || ref === undefined || ref === '' || /^(here|current|this|this team)$/i.test(String(ref).trim())) {
    if (ctx.activeTeamId) return teams.find((t) => t._id === ctx.activeTeamId) || null;
    return null;
  }
  const asNum = Number(ref);
  if (Number.isInteger(asNum) && asNum > 0) {
    const byId = teams.find((t) => t._id === asNum);
    if (byId) return byId;
  }
  let best = null;
  let bestScore = 0;
  for (const t of teams) {
    const s = scoreMatch(ref, t.name);
    if (s > bestScore) { bestScore = s; best = t; }
  }
  return bestScore >= 20 ? best : null;
}

function resolveTask(ref, tasks, projectFilterId, ctx) {
  if (ref === null || ref === undefined || ref === '' || /^(this|current|this task|open task)$/i.test(String(ref).trim())) {
    if (ctx.activeTaskId) return tasks.find((t) => t._id === ctx.activeTaskId) || null;
    return null;
  }
  const cleaned = String(ref).replace(/^#/, '').trim();
  const asNum = Number(cleaned);
  if (Number.isInteger(asNum) && asNum > 0) {
    const byId = tasks.find((t) => t._id === asNum);
    if (byId) return byId;
  }
  const pool = projectFilterId ? tasks.filter((t) => t.projectId === projectFilterId) : tasks;
  let best = null;
  let bestScore = 0;
  for (const t of pool) {
    const s = scoreMatch(cleaned, t.title);
    if (s > bestScore) { bestScore = s; best = t; }
  }
  if (!best && projectFilterId) return resolveTask(ref, tasks, null, ctx);
  return bestScore >= 20 ? best : null;
}

function normalizeStatus(raw) {
  const s = norm(raw).replace(/\s+/g, '_');
  if (STATUSES.includes(s)) return s;
  if (/in.?prog|working|doing|active|started/.test(s)) return 'in_progress';
  if (/rev|qa|testing/.test(s)) return 'review';
  if (/done|complete|completed|finished|closed/.test(s)) return 'done';
  if (/to.?do|backlog|open|new/.test(s)) return 'todo';
  return null;
}

function normalizePriority(raw) {
  const p = norm(raw);
  if (PRIORITIES.includes(p)) return p;
  if (/urg|crit|asap|p0/.test(p)) return 'urgent';
  if (/high|important|p1/.test(p)) return 'high';
  if (/low|minor|p3/.test(p)) return 'low';
  if (/med|normal|p2/.test(p)) return 'medium';
  return null;
}

/* ---------------- Workspace snapshot & prompt ---------------- */

function buildSnapshot({ users, teams, projects, tasks, newHires = [], adminReports = [] }, ctx) {
  const t = today();
  const userMap = new Map(users.map((u) => [u._id, u]));
  const projectSummaries = projects.map((p) => {
    const pt = tasks.filter((x) => x.projectId === p._id);
    const done = pt.filter((x) => x.status === 'done').length;
    const inProgress = pt.filter((x) => x.status === 'in_progress').length;
    const review = pt.filter((x) => x.status === 'review').length;
    const todo = pt.filter((x) => x.status === 'todo').length;
    const overdue = pt.filter((x) => x.status !== 'done' && x.dueDate && x.dueDate < t).length;
    const pct = pt.length ? Math.round((done / pt.length) * 100) : 0;
    return {
      id: p._id,
      name: p.name,
      teamId: p.teamId,
      pct,
      total: pt.length,
      done,
      inProgress,
      review,
      todo,
      overdue,
      labels: (p.labels || []).map((l) => l.name),
    };
  });

  // Prioritize tasks in the currently open project + overdue/open tasks so prompt stays fast (~1s)
  const prioritizedTasks = [
    ...tasks.filter((x) => ctx.activeProjectId && x.projectId === ctx.activeProjectId),
    ...tasks.filter((x) => (!ctx.activeProjectId || x.projectId !== ctx.activeProjectId) && x.status !== 'done'),
    ...tasks.filter((x) => (!ctx.activeProjectId || x.projectId !== ctx.activeProjectId) && x.status === 'done'),
  ].slice(0, 30).map((x) => ({
    id: x._id,
    projectId: x.projectId,
    title: x.title,
    status: x.status,
    priority: x.priority,
    assignee: x.assigneeId ? userMap.get(x.assigneeId)?.name : null,
    due: x.dueDate,
  }));

  const activeProject = ctx.activeProjectId ? projects.find((p) => p._id === ctx.activeProjectId) : null;
  const activeTask = ctx.activeTaskId ? tasks.find((x) => x._id === ctx.activeTaskId) : null;

  return {
    today: t,
    userMap,
    rawUsers: users,
    rawTeams: teams,
    rawProjects: projects,
    rawTasks: tasks,
    ctx,
    promptData: {
      currentPage: ctx.currentPath,
      activeProject: activeProject ? { id: activeProject._id, name: activeProject.name, tab: ctx.activeTab } : null,
      activeTask: activeTask ? { id: activeTask._id, title: activeTask.title, status: activeTask.status } : null,
      users: users.map((u) => ({ id: u._id, name: u.name, role: u.role })),
      teams: teams.map((tm) => ({ id: tm._id, name: tm.name, members: tm.members.length })),
      projects: projectSummaries,
      tasks: prioritizedTasks,
      newHires: newHires.slice(0, 15).map((h) => ({ id: h._id, name: h.name, position: h.position, department: h.department, status: h.status, startDate: h.startDate })),
      adminReports: adminReports.slice(0, 15).map((r) => ({ id: r._id, title: r.title, category: r.category, priority: r.priority, status: r.status })),
    },
  };
}

function buildSystemPrompt(me, snap) {
  return `You are TaskFlow's full-control Admin Voice AI. Admin: ${me.name} (id:${me.id}). Today: ${snap.today}.
WORKSPACE STATE:
${JSON.stringify(snap.promptData)}

Return ONLY valid JSON with this shape:
{"reply": "Short spoken confirmation or answer (1-2 sentences)", "actions": [ ... ]}

Use "actions": [] ONLY for pure questions. Whenever the admin asks to DO, CHANGE, SEND, CREATE, UPDATE, MOVE, ASSIGN, DELETE, OPEN, CALL, FILTER, or SWITCH anything on the website, populate "actions" with one or more action objects:

- Send project chat message:
  {"name":"send_chat","args":{"project":"<project id or name>","body":"<exact message text>"}}
- Create task:
  {"name":"create_task","args":{"project":"<project id or name>","title":"<title>","priority":"low|medium|high|urgent","status":"todo|in_progress|review|done","assignee":"<user id or name>","dueDate":"YYYY-MM-DD"}}
- Update / move / assign / rename task:
  {"name":"update_task","args":{"task":"<task id or title>","project":"<optional project>","status":"todo|in_progress|review|done","priority":"low|medium|high|urgent","assignee":"<user name/id or unassigned>","title":"<new title>","dueDate":"YYYY-MM-DD"}}
- Delete task:
  {"name":"delete_task","args":{"task":"<task id or title>","project":"<optional project>"}}
- Open task drawer on screen:
  {"name":"open_task","args":{"task":"<task id or title>"}}
- Comment on a task:
  {"name":"add_comment","args":{"task":"<task id or title>","body":"<comment text>"}}
- Add checklist step to task:
  {"name":"add_checklist","args":{"task":"<task id or title>","text":"<step text>"}}
- Check/uncheck checklist step:
  {"name":"toggle_checklist","args":{"task":"<task id or title>","step":"<step text or id>","done":true}}
- Create project:
  {"name":"create_project","args":{"name":"<name>","description":"<desc>","team":"<optional team name or id>"}}
- Update/rename project:
  {"name":"update_project","args":{"project":"<project id or name>","name":"<new name>","description":"<desc>"}}
- Delete project:
  {"name":"delete_project","args":{"project":"<project id or name>"}}
- Add/change project member:
  {"name":"add_project_member","args":{"project":"<project id or name>","user":"<user name or id>","role":"manager|member|viewer"}}
- Remove project member:
  {"name":"remove_project_member","args":{"project":"<project id or name>","user":"<user name or id>"}}
- Create project label:
  {"name":"create_label","args":{"project":"<project id or name>","name":"<label name>","color":"gray|red|orange|amber|green|teal|blue|purple|pink"}}
- Create team:
  {"name":"create_team","args":{"name":"<team name>","description":"<desc>"}}
- Delete team:
  {"name":"delete_team","args":{"team":"<team name or id>"}}
- Add member to team:
  {"name":"add_team_member","args":{"team":"<team name or id>","user":"<user name or id>","role":"lead|member"}}
- Change workspace user role:
  {"name":"set_user_role","args":{"user":"<user name or id>","role":"admin|member"}}
- Start 1-to-1 voice or video call:
  {"name":"call_user","args":{"user":"<user name or id>","mode":"audio|video"}}
- Hang up active call:
  {"name":"end_call","args":{}}
- Switch dark/light theme:
  {"name":"set_theme","args":{"theme":"dark|light|system"}}
- Filter current board:
  {"name":"filter_board","args":{"search":"<text>","priority":"low|medium|high|urgent","assignee":"<user name>","clear":false}}
- Navigate to any page or project tab:
  {"name":"navigate","args":{"to":"/" | "/my-tasks" | "/projects" | "/teams" | "/admin/users" | "/settings/profile" | "/projects/<id>" | "/projects/<id>/gantt" | "/projects/<id>/chat" | "/projects/<id>/list" | "/projects/<id>/overview" | "/projects/<id>/activity" | "/projects/<id>/members" | "/projects/<id>/settings"}}

Examples:
User: "write a message to mobile app version 2 chat that I'll be late for the meeting today"
{"reply":"I posted your message in the Mobile App v2 chat.","actions":[{"name":"send_chat","args":{"project":2,"body":"I'll be late for the meeting today."}}]}

User: "create an urgent task Fix login crash in Mobile App v2 and assign it to Leo"
{"reply":"Created urgent task Fix login crash in Mobile App v2 and assigned it to Leo.","actions":[{"name":"create_task","args":{"project":2,"title":"Fix login crash","priority":"urgent","assignee":"Leo"}}]}

User: "call Maya on video"
{"reply":"Starting a video call with Maya now.","actions":[{"name":"call_user","args":{"user":"Maya","mode":"video"}}]}

User: "switch to dark mode and open Website Redesign overview"
{"reply":"Switched to dark mode and opened Website Redesign overview.","actions":[{"name":"set_theme","args":{"theme":"dark"}},{"name":"navigate","args":{"to":"/projects/1/overview"}}]}`;
}

/* ---------------- Execute every tool against MongoDB + return UI effects ---------------- */

async function endOfColumn(projectId, status) {
  const last = await Task.findOne({ projectId, status }, { position: 1 }).sort({ position: -1 }).lean();
  return (last?.position || 0) + 1000;
}

async function runSingleAction(rawAction, req, snap) {
  if (!rawAction || typeof rawAction !== 'object') return null;
  const name = String(rawAction.name || rawAction.type || rawAction.action || '').trim().toLowerCase();
  const args = rawAction.args || rawAction.arguments || rawAction.params || rawAction;
  const { rawUsers, rawTeams, rawProjects, rawTasks, ctx } = snap;

  // 1. SEND CHAT MESSAGE
  if (name === 'send_chat' || name === 'send_message' || name === 'post_chat' || name === 'chat') {
    const proj = resolveProject(args.project ?? args.projectId ?? args.project_id ?? args.projectName, rawProjects, ctx);
    const body = String(args.body ?? args.message ?? args.text ?? args.content ?? '').trim();
    if (!proj) throw new Error('Could not find that project');
    if (!body) throw new Error('Chat message text was empty');
    const msg = await createMessage(req.user, proj._id, { body });
    return {
      summary: `Sent chat in ${proj.name}: "${body}"`,
      effect: { type: 'chat_sent', projectId: proj._id, to: `/projects/${proj._id}/chat`, message: msg },
    };
  }

  // 2. CREATE TASK
  if (name === 'create_task' || name === 'add_task' || name === 'new_task') {
    const proj = resolveProject(args.project ?? args.projectId ?? args.project_id, rawProjects, ctx);
    const title = String(args.title ?? args.name ?? args.task ?? '').trim();
    if (!proj) throw new Error('Specify which project to create the task in');
    if (!title) throw new Error('Task title is required');
    const status = normalizeStatus(args.status) || 'todo';
    const priority = normalizePriority(args.priority) || 'medium';
    const assigneeUser = resolveUser(args.assignee ?? args.assigneeId ?? args.user, rawUsers);
    let assigneeId = assigneeUser ? assigneeUser._id : null;

    // Ensure assignee is a member of the project so RBAC integrity always holds
    if (assigneeId && !proj.members.some((m) => m.userId === assigneeId)) {
      await Project.updateOne({ _id: proj._id }, { $push: { members: { userId: assigneeId, role: 'member' } } });
      proj.members.push({ userId: assigneeId, role: 'member' });
      await logActivity({ projectId: proj._id, userId: req.user.id, action: 'member.added', details: `${assigneeUser.name} as member` });
    }

    const dueDate = typeof args.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.dueDate) ? args.dueDate : null;
    const now = new Date();
    const id = await nextId('tasks');
    const doc = await Task.create({
      _id: id,
      projectId: proj._id,
      title,
      description: String(args.description || '').slice(0, 5000),
      status,
      priority,
      assigneeId,
      dueDate,
      labelIds: [],
      position: await endOfColumn(proj._id, status),
      createdBy: req.user.id,
      createdAt: now,
      updatedAt: now,
      completedAt: status === 'done' ? now : null,
    });
    rawTasks.push(doc.toObject());
    await logActivity({ projectId: proj._id, taskId: id, userId: req.user.id, action: 'task.created', details: title });
    if (assigneeId) await notify({ userIds: [assigneeId], actorId: req.user.id, type: 'assigned', projectId: proj._id, taskId: id, text: title });
    const hydrated = await hydrateTask(doc.toObject());
    return {
      summary: `Created task #${id} "${title}" in ${proj.name}`,
      effect: { type: 'task_changed', projectId: proj._id, task: hydrated },
    };
  }

  // 3. UPDATE / MOVE / ASSIGN TASK
  if (name === 'update_task' || name === 'update_task_status' || name === 'move_task' || name === 'assign_task' || name === 'complete_task') {
    const projHint = resolveProject(args.project ?? args.projectId, rawProjects, ctx);
    const target = resolveTask(args.task ?? args.taskId ?? args.task_id ?? args.id ?? args.oldTitle, rawTasks, projHint?._id, ctx);
    if (!target) throw new Error('Could not find that task');
    const set = { updatedAt: new Date() };
    const changes = [];

    if (name === 'complete_task' && !args.status) args.status = 'done';
    if (args.status !== undefined) {
      const st = normalizeStatus(args.status);
      if (st && st !== target.status) {
        set.status = st;
        set.position = await endOfColumn(target.projectId, st);
        set.completedAt = st === 'done' ? new Date() : null;
        changes.push(`status → ${st}`);
      }
    }
    if (args.priority !== undefined) {
      const pr = normalizePriority(args.priority);
      if (pr && pr !== target.priority) { set.priority = pr; changes.push(`priority → ${pr}`); }
    }
    if (args.title !== undefined && String(args.title).trim() && String(args.title).trim() !== target.title) {
      set.title = String(args.title).trim().slice(0, 200);
      changes.push(`renamed to "${set.title}"`);
    }
    if (args.description !== undefined) {
      set.description = String(args.description).slice(0, 5000);
      changes.push('updated description');
    }
    if (args.dueDate !== undefined) {
      if (args.dueDate === null || args.dueDate === 'none' || args.dueDate === '') {
        set.dueDate = null;
        changes.push('cleared due date');
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(args.dueDate))) {
        set.dueDate = String(args.dueDate);
        changes.push(`due → ${set.dueDate}`);
      }
    }
    if (args.assignee !== undefined || args.assigneeId !== undefined || args.user !== undefined) {
      const rawAssignee = args.assignee ?? args.assigneeId ?? args.user;
      if (rawAssignee === null || /^(none|unassigned|nobody|clear)$/i.test(String(rawAssignee).trim())) {
        set.assigneeId = null;
        changes.push('unassigned');
      } else {
        const u = resolveUser(rawAssignee, rawUsers);
        if (u) {
          const proj = rawProjects.find((p) => p._id === target.projectId);
          if (proj && !proj.members.some((m) => m.userId === u._id)) {
            await Project.updateOne({ _id: proj._id }, { $push: { members: { userId: u._id, role: 'member' } } });
            proj.members.push({ userId: u._id, role: 'member' });
          }
          set.assigneeId = u._id;
          changes.push(`assigned to ${u.name}`);
          await notify({ userIds: [u._id], actorId: req.user.id, type: 'assigned', projectId: target.projectId, taskId: target._id, text: set.title || target.title });
        }
      }
    }

    await Task.updateOne({ _id: target._id }, { $set: set });
    Object.assign(target, set);
    await logActivity({
      projectId: target.projectId,
      taskId: target._id,
      userId: req.user.id,
      action: set.status ? 'task.moved' : 'task.updated',
      details: changes.join(', ') || 'updated',
    });
    const hydrated = await hydrateTask(await Task.findById(target._id).lean());
    return {
      summary: `Updated "${hydrated.title}" (${changes.join(', ') || 'saved'})`,
      effect: { type: 'task_changed', projectId: target.projectId, task: hydrated },
    };
  }

  // 4. DELETE TASK
  if (name === 'delete_task' || name === 'remove_task') {
    const projHint = resolveProject(args.project ?? args.projectId, rawProjects, ctx);
    const target = resolveTask(args.task ?? args.taskId ?? args.id, rawTasks, projHint?._id, ctx);
    if (!target) throw new Error('Could not find that task to delete');
    await Promise.all([
      Comment.deleteMany({ taskId: target._id }),
      Activity.updateMany({ taskId: target._id }, { $set: { taskId: null } }),
    ]);
    await Task.deleteOne({ _id: target._id });
    await logActivity({ projectId: target.projectId, userId: req.user.id, action: 'task.deleted', details: target.title, eventTaskId: target._id });
    return {
      summary: `Deleted task "${target.title}"`,
      effect: { type: 'task_deleted', projectId: target.projectId, taskId: target._id },
    };
  }

  // 5. OPEN TASK DRAWER
  if (name === 'open_task' || name === 'show_task' || name === 'view_task') {
    const target = resolveTask(args.task ?? args.taskId ?? args.id, rawTasks, ctx.activeProjectId, ctx);
    if (!target) throw new Error('Could not find that task');
    return {
      summary: `Opened task "${target.title}"`,
      effect: { type: 'open_task', taskId: target._id, projectId: target.projectId },
    };
  }

  // 6. ADD COMMENT ON TASK
  if (name === 'add_comment' || name === 'comment_task' || name === 'comment') {
    const target = resolveTask(args.task ?? args.taskId ?? args.id, rawTasks, ctx.activeProjectId, ctx);
    const body = String(args.body ?? args.comment ?? args.text ?? '').trim();
    if (!target) throw new Error('Could not find that task to comment on');
    if (!body) throw new Error('Comment body is empty');
    const cid = await nextId('comments');
    await Comment.create({ _id: cid, taskId: target._id, projectId: target.projectId, userId: req.user.id, body });
    const excerpt = body.length > 80 ? `${body.slice(0, 77)}…` : body;
    await logActivity({ projectId: target.projectId, taskId: target._id, userId: req.user.id, action: 'comment.added', details: excerpt });
    const proj = rawProjects.find((p) => p._id === target.projectId);
    if (proj) {
      const mentioned = mentionedIds(body, await memberList(proj.members, PROJECT_RANK));
      await notify({ userIds: mentioned, actorId: req.user.id, type: 'mention', projectId: target.projectId, taskId: target._id, text: excerpt });
    }
    return {
      summary: `Commented on "${target.title}"`,
      effect: { type: 'task_changed', projectId: target.projectId, taskId: target._id },
    };
  }

  // 7. CHECKLIST ADD / TOGGLE
  if (name === 'add_checklist' || name === 'add_checklist_item' || name === 'add_subtask') {
    const target = resolveTask(args.task ?? args.taskId ?? args.id, rawTasks, ctx.activeProjectId, ctx);
    const text = String(args.text ?? args.step ?? args.title ?? '').trim();
    if (!target || !text) throw new Error('Specify a task and checklist step text');
    const stepId = await nextId('checklist');
    await Task.updateOne({ _id: target._id }, { $push: { checklist: { id: stepId, text: text.slice(0, 200), done: false } }, $set: { updatedAt: new Date() } });
    await logActivity({ projectId: target.projectId, taskId: target._id, userId: req.user.id, action: 'checklist.added', details: text });
    const hydrated = await hydrateTask(await Task.findById(target._id).lean());
    return {
      summary: `Added checklist step "${text}" to "${target.title}"`,
      effect: { type: 'task_changed', projectId: target.projectId, task: hydrated },
    };
  }

  if (name === 'toggle_checklist' || name === 'complete_checklist') {
    const target = resolveTask(args.task ?? args.taskId ?? args.id, rawTasks, ctx.activeProjectId, ctx);
    if (!target) throw new Error('Could not find that task');
    const full = await Task.findById(target._id).lean();
    const stepRef = args.step ?? args.itemId ?? args.text;
    const item = full.checklist.find((i) => i.id === Number(stepRef))
      || full.checklist.find((i) => scoreMatch(stepRef, i.text) >= 25);
    if (!item) throw new Error('Could not find that checklist step');
    const done = args.done !== undefined ? Boolean(args.done) : true;
    await Task.updateOne({ _id: target._id, 'checklist.id': item.id }, { $set: { 'checklist.$.done': done, updatedAt: new Date() } });
    const hydrated = await hydrateTask(await Task.findById(target._id).lean());
    return {
      summary: `${done ? 'Checked' : 'Unchecked'} "${item.text}" on "${target.title}"`,
      effect: { type: 'task_changed', projectId: target.projectId, task: hydrated },
    };
  }

  // 8. CREATE / UPDATE / DELETE PROJECT
  if (name === 'create_project' || name === 'new_project') {
    const pName = String(args.name ?? args.title ?? '').trim();
    if (pName.length < 2) throw new Error('Project name must be at least 2 characters');
    const team = args.team ? resolveTeam(args.team, rawTeams, ctx) : null;
    const members = [{ userId: req.user.id, role: 'owner' }];
    for (const m of team?.members || []) {
      if (!members.some((x) => x.userId === m.userId)) members.push({ userId: m.userId, role: 'member' });
    }
    const pid = await nextId('projects');
    const created = await Project.create({
      _id: pid,
      name: pName.slice(0, 100),
      description: String(args.description || '').slice(0, 2000),
      teamId: team ? team._id : null,
      ownerId: req.user.id,
      members,
    });
    rawProjects.push(created.toObject());
    await logActivity({ projectId: pid, userId: req.user.id, action: 'project.created', details: pName });
    return {
      summary: `Created project "${pName}"`,
      effect: { type: 'project_created', projectId: pid, to: `/projects/${pid}` },
    };
  }

  if (name === 'update_project' || name === 'rename_project') {
    const proj = resolveProject(args.project ?? args.projectId ?? args.oldName, rawProjects, ctx);
    if (!proj) throw new Error('Could not find that project');
    const set = {};
    if (args.name && String(args.name).trim().length >= 2) set.name = String(args.name).trim().slice(0, 100);
    if (args.description !== undefined) set.description = String(args.description).slice(0, 2000);
    if (Object.keys(set).length) {
      await Project.updateOne({ _id: proj._id }, { $set: set });
      await logActivity({ projectId: proj._id, userId: req.user.id, action: 'project.updated', details: set.name ? `name → ${set.name}` : 'description' });
    }
    return {
      summary: `Updated project "${set.name || proj.name}"`,
      effect: { type: 'refresh_projects', projectId: proj._id },
    };
  }

  if (name === 'delete_project') {
    const proj = resolveProject(args.project ?? args.projectId, rawProjects, ctx);
    if (!proj) throw new Error('Could not find that project to delete');
    const recipients = proj.members.map((m) => m.userId);
    await Promise.all([
      Task.deleteMany({ projectId: proj._id }),
      Comment.deleteMany({ projectId: proj._id }),
      Activity.deleteMany({ projectId: proj._id }),
      Notification.deleteMany({ projectId: proj._id }),
      ChatMessage.deleteMany({ projectId: proj._id }),
      ChatRead.deleteMany({ projectId: proj._id }),
      VoiceClip.deleteMany({ projectId: proj._id }),
    ]);
    await Project.deleteOne({ _id: proj._id });
    bus.emit('change', { projectId: proj._id, userId: req.user.id, action: 'project.deleted', recipients });
    return {
      summary: `Deleted project "${proj.name}"`,
      effect: { type: 'project_deleted', projectId: proj._id, to: '/projects' },
    };
  }

  // 9. PROJECT MEMBERS & LABELS
  if (name === 'add_project_member') {
    const proj = resolveProject(args.project ?? args.projectId, rawProjects, ctx);
    const u = resolveUser(args.user ?? args.userId, rawUsers);
    if (!proj || !u) throw new Error('Specify a valid project and user');
    const role = ['manager', 'member', 'viewer'].includes(String(args.role).toLowerCase()) ? String(args.role).toLowerCase() : 'member';
    const existing = proj.members.find((m) => m.userId === u._id);
    if (existing?.role === 'owner') throw new Error('Cannot change project owner role');
    if (existing) await Project.updateOne({ _id: proj._id, 'members.userId': u._id }, { $set: { 'members.$.role': role } });
    else await Project.updateOne({ _id: proj._id }, { $push: { members: { userId: u._id, role } } });
    await logActivity({ projectId: proj._id, userId: req.user.id, action: existing ? 'member.role_changed' : 'member.added', details: `${u.name} as ${role}` });
    return {
      summary: `${existing ? 'Updated' : 'Added'} ${u.name} as ${role} in ${proj.name}`,
      effect: { type: 'refresh_projects', projectId: proj._id },
    };
  }

  if (name === 'remove_project_member') {
    const proj = resolveProject(args.project ?? args.projectId, rawProjects, ctx);
    const u = resolveUser(args.user ?? args.userId, rawUsers);
    if (!proj || !u) throw new Error('Specify a valid project and user');
    const existing = proj.members.find((m) => m.userId === u._id);
    if (!existing) throw new Error(`${u.name} is not in ${proj.name}`);
    if (existing.role === 'owner') throw new Error('Cannot remove the project owner');
    await Project.updateOne({ _id: proj._id }, { $pull: { members: { userId: u._id }, chatBlocked: u._id } });
    await Task.updateMany({ projectId: proj._id, assigneeId: u._id }, { $set: { assigneeId: null } });
    await logActivity({ projectId: proj._id, userId: req.user.id, action: 'member.removed', details: u.name });
    return {
      summary: `Removed ${u.name} from ${proj.name}`,
      effect: { type: 'refresh_projects', projectId: proj._id },
    };
  }

  if (name === 'create_label' || name === 'add_label') {
    const proj = resolveProject(args.project ?? args.projectId, rawProjects, ctx);
    const lName = String(args.name ?? args.label ?? '').trim().slice(0, 30);
    if (!proj || !lName) throw new Error('Specify a project and label name');
    const color = LABEL_COLORS.includes(String(args.color).toLowerCase()) ? String(args.color).toLowerCase() : 'blue';
    const lid = await nextId('labels');
    await Project.updateOne({ _id: proj._id }, { $push: { labels: { id: lid, name: lName, color } } });
    bus.emit('change', { projectId: proj._id, userId: req.user.id, action: 'project.labels' });
    return {
      summary: `Created ${color} label "${lName}" in ${proj.name}`,
      effect: { type: 'refresh_projects', projectId: proj._id },
    };
  }

  // 10. TEAMS & WORKSPACE USERS
  if (name === 'create_team') {
    const tName = String(args.name ?? args.team ?? '').trim();
    if (tName.length < 2) throw new Error('Team name must be at least 2 characters');
    const tid = await nextId('teams');
    await Team.create({
      _id: tid,
      name: tName.slice(0, 80),
      description: String(args.description || '').slice(0, 500),
      createdBy: req.user.id,
      members: [{ userId: req.user.id, role: 'lead' }],
    });
    return {
      summary: `Created team "${tName}"`,
      effect: { type: 'navigate', to: `/teams/${tid}` },
    };
  }

  if (name === 'delete_team') {
    const tm = resolveTeam(args.team ?? args.teamId, rawTeams, ctx);
    if (!tm) throw new Error('Could not find that team');
    await Project.updateMany({ teamId: tm._id }, { $set: { teamId: null } });
    await Team.deleteOne({ _id: tm._id });
    return {
      summary: `Deleted team "${tm.name}"`,
      effect: { type: 'navigate', to: '/teams' },
    };
  }

  if (name === 'add_team_member') {
    const tm = resolveTeam(args.team ?? args.teamId, rawTeams, ctx);
    const u = resolveUser(args.user ?? args.userId, rawUsers);
    if (!tm || !u) throw new Error('Specify a valid team and user');
    const role = args.role === 'lead' ? 'lead' : 'member';
    const has = tm.members.some((m) => m.userId === u._id);
    if (has) await Team.updateOne({ _id: tm._id, 'members.userId': u._id }, { $set: { 'members.$.role': role } });
    else await Team.updateOne({ _id: tm._id }, { $push: { members: { userId: u._id, role } } });
    return {
      summary: `Added ${u.name} to team ${tm.name} as ${role}`,
      effect: { type: 'refresh_projects' },
    };
  }

  if (name === 'set_user_role') {
    const u = resolveUser(args.user ?? args.userId, rawUsers);
    const role = args.role === 'admin' ? 'admin' : 'member';
    if (!u) throw new Error('Could not find that user');
    if (u.role === 'admin' && role !== 'admin' && (await User.countDocuments({ role: 'admin' })) <= 1) {
      throw new Error('Cannot demote the last workspace admin');
    }
    await User.updateOne({ _id: u._id }, { $set: { role } });
    return {
      summary: `Changed ${u.name}'s workspace role to ${role}`,
      effect: { type: 'refresh_projects' },
    };
  }

  // 11. CLIENT / UI ACTIONS: CALL, HANGUP, THEME, FILTER, NAVIGATE
  if (name === 'call_user' || name === 'call') {
    const target = resolveUser(args.user ?? args.userId ?? args.name, rawUsers, req.user.id);
    if (!target) throw new Error('Could not find that teammate to call');
    const mode = /video/i.test(String(args.mode || '')) ? 'video' : 'audio';
    return {
      summary: `Calling ${target.name} (${mode})`,
      effect: { type: 'call', user: { id: target._id, name: target.name }, mode },
    };
  }

  if (name === 'end_call' || name === 'hang_up' || name === 'hangup') {
    return { summary: 'Ended call', effect: { type: 'end_call' } };
  }

  if (name === 'set_theme' || name === 'theme') {
    const raw = String(args.theme ?? args.mode ?? 'dark').toLowerCase();
    const theme = ['dark', 'light', 'system'].includes(raw) ? raw : 'dark';
    return { summary: `Switched theme to ${theme}`, effect: { type: 'theme', theme } };
  }

  if (name === 'filter_board' || name === 'filter') {
    const u = args.assignee ? resolveUser(args.assignee, rawUsers) : null;
    return {
      summary: args.clear ? 'Cleared board filters' : 'Applied board filters',
      effect: {
        type: 'filter_board',
        clear: Boolean(args.clear),
        search: args.search ?? undefined,
        priority: args.priority ? normalizePriority(args.priority) : undefined,
        assigneeId: u ? u._id : undefined,
      },
    };
  }

  if (name === 'navigate' || name === 'open' || name === 'goto') {
    let to = String(args.to ?? args.path ?? args.url ?? '').trim();
    if (!to.startsWith('/')) {
      const proj = resolveProject(to || args.project, rawProjects, ctx);
      const tab = args.tab ? `/${String(args.tab).toLowerCase()}` : '';
      if (proj) to = `/projects/${proj._id}${tab === '/board' ? '' : tab}`;
      else if (/my.?task/i.test(to)) to = '/my-tasks';
      else if (/project/i.test(to)) to = '/projects';
      else if (/team/i.test(to)) to = '/teams';
      else if (/user|admin/i.test(to)) to = '/admin/users';
      else if (/profile|setting/i.test(to)) to = '/settings/profile';
      else to = '/';
    }
    return { summary: `Navigated to ${to}`, effect: { type: 'navigate', to } };
  }

  return null;
}

/** Deterministic fallback when the 3B LLM replies in prose but omits `actions`. */
function inferFallbackActions(message, snap, meId) {
  const q = message.trim();
  const low = q.toLowerCase();

  // Chat message fallback
  if (/\b(write|send|post|drop|leave)\b.*\b(message|msg|chat|note)\b/i.test(q) || /\bchat\b.*\b(that|saying)\b/i.test(q)) {
    const proj = resolveProject(q, snap.rawProjects, snap.ctx);
    const bodyMatch = q.match(/(?:that|saying|like|:)\s+["']?(.+?)["']?$/i);
    if (proj && bodyMatch?.[1]) {
      return [{ name: 'send_chat', args: { project: proj._id, body: bodyMatch[1].trim() } }];
    }
  }

  // Call fallback
  if (/^(?:please\s+|can you\s+|hey\s+)?(?:video\s+)?(?:call|ring|dial)\s+(.+)/i.test(q)) {
    const target = resolveUser(q, snap.rawUsers, meId);
    if (target) {
      return [{ name: 'call_user', args: { user: target._id, mode: /\bvideo\b/i.test(low) ? 'video' : 'audio' } }];
    }
  }

  // Theme fallback
  if (/\b(dark|light)\s*(mode|theme)\b/i.test(low) && /\b(switch|turn|set|enable|use|go)\b/i.test(low)) {
    return [{ name: 'set_theme', args: { theme: /\bdark\b/i.test(low) ? 'dark' : 'light' } }];
  }

  // Navigate fallback
  if (/^(?:please\s+|can you\s+)?(?:open|go to|take me to|navigate to)\s+(.+)/i.test(q) && !/\b(progress|how|status|task)\b/i.test(low)) {
    const proj = resolveProject(q, snap.rawProjects, snap.ctx);
    if (proj) {
      const tab = /\bchat\b/.test(low) ? '/chat' : /\b(gantt|timeline)\b/.test(low) ? '/gantt' : /\boverview\b/.test(low) ? '/overview' : /\bmember/.test(low) ? '/members' : /\blist\b/.test(low) ? '/list' : /\bactivit/.test(low) ? '/activity' : /\bsetting/.test(low) ? '/settings' : '';
      return [{ name: 'navigate', args: { to: `/projects/${proj._id}${tab}` } }];
    }
    if (/\bmy\s*tasks?\b/.test(low)) return [{ name: 'navigate', args: { to: '/my-tasks' } }];
    if (/\bteams?\b/.test(low)) return [{ name: 'navigate', args: { to: '/teams' } }];
    if (/\busers?\b/.test(low)) return [{ name: 'navigate', args: { to: '/admin/users' } }];
    if (/\bdashboard|home\b/.test(low)) return [{ name: 'navigate', args: { to: '/' } }];
  }

  return [];
}

async function askOllama({ message, history, model, me, snap }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const messages = [
      { role: 'system', content: buildSystemPrompt(me, snap) },
      ...history.slice(-6).map((h) => ({ role: h.role, content: h.content })),
      { role: 'user', content: message },
    ];
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        think: false,
        keep_alive: '30m',
        options: { temperature: 0.15, num_predict: 320 },
        messages,
      }),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const data = await res.json();
    const raw = (data?.message?.content || '').trim();
    const parsed = JSON.parse(raw);

    let actions = [];
    if (Array.isArray(parsed.actions)) actions = parsed.actions;
    else if (parsed.tool && typeof parsed.tool === 'object') actions = [parsed.tool];
    else if (parsed.action && typeof parsed.action === 'object') actions = [parsed.action];

    return {
      reply: typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : 'Done.',
      actions,
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- Endpoints ---------------- */

async function getOllamaTags() {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`);
    if (!r.ok) return { running: false, models: [] };
    const data = await r.json();
    const models = (data.models || [])
      .map((m) => m.name)
      .filter((n) => !/embed|bge|nomic/i.test(n));
    return { running: true, models };
  } catch {
    return { running: false, models: [] };
  }
}

function tryStartOllamaServe() {
  return new Promise((resolve) => {
    try {
      const child = spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => resolve(false));
      child.unref();
      setTimeout(() => resolve(true), 400);
    } catch {
      resolve(false);
    }
  });
}

router.get('/models', requireAdmin, async (_req, res) => {
  const { running, models } = await getOllamaTags();
  const modelReady = running && models.some((m) => m === DEFAULT_MODEL || m.startsWith(DEFAULT_MODEL.split(':')[0]));
  res.json({
    defaultModel: DEFAULT_MODEL,
    models: models.length ? models : [DEFAULT_MODEL],
    ollamaRunning: running,
    modelReady,
  });
});

router.post('/setup', requireAdmin, async (_req, res) => {
  let state = await getOllamaTags();

  // 1. If Ollama isn't running yet, try starting `ollama serve` automatically.
  if (!state.running) {
    await tryStartOllamaServe();
    for (let i = 0; i < 12; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      state = await getOllamaTags();
      if (state.running) break;
    }
  }

  if (!state.running) {
    throw new HttpError(
      422,
      'Ollama is not installed or not running. Click "Download Ollama" to install it, then click "One-Click Setup" again.',
    );
  }

  // 2. Pull the default model if it isn't installed yet.
  const hasDefault = state.models.some((m) => m === DEFAULT_MODEL);
  if (!hasDefault) {
    const pullRes = await fetch(`${OLLAMA_URL}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: DEFAULT_MODEL, stream: false }),
    });
    if (!pullRes.ok) {
      throw new HttpError(502, `Could not download model ${DEFAULT_MODEL} (Ollama HTTP ${pullRes.status})`);
    }
    state = await getOllamaTags();
  }

  res.json({
    ok: true,
    ollamaRunning: true,
    modelReady: true,
    defaultModel: DEFAULT_MODEL,
    models: state.models.length ? state.models : [DEFAULT_MODEL],
    message: hasDefault
      ? `Ollama is running and ${DEFAULT_MODEL} is already ready.`
      : `Downloaded and configured ${DEFAULT_MODEL}. Admin Voice AI is ready!`,
  });
});

router.post('/chat', requireAdmin, validate(chatSchema), async (req, res) => {
  const { message, currentPath, history, model } = req.valid.body;
  const chosenModel = model || DEFAULT_MODEL;
  const ctx = parsePageContext(currentPath);

  const [users, teams, projects, tasks, newHires, adminReports] = await Promise.all([
    User.find({}, { name: 1, email: 1, role: 1 }).lean(),
    Team.find({}, { name: 1, description: 1, members: 1 }).lean(),
    Project.find({}, { name: 1, description: 1, teamId: 1, members: 1, labels: 1 }).lean(),
    Task.find({}, { projectId: 1, title: 1, status: 1, priority: 1, assigneeId: 1, dueDate: 1 }).lean(),
    NewHire.find({}, { name: 1, position: 1, department: 1, status: 1, startDate: 1 }).sort({ createdAt: -1 }).limit(15).lean(),
    AdminReport.find({}, { title: 1, category: 1, priority: 1, status: 1 }).sort({ _id: -1 }).limit(15).lean(),
  ]);

  const snap = buildSnapshot({ users, teams, projects, tasks, newHires, adminReports }, ctx);

  let reply = '';
  let plannedActions = [];
  try {
    const out = await askOllama({ message, history, model: chosenModel, me: req.user, snap });
    reply = out.reply;
    plannedActions = out.actions;
  } catch (err) {
    console.error(`Ollama (${chosenModel}) error:`, err.message);
    plannedActions = inferFallbackActions(message, snap, req.user.id);
    if (!plannedActions.length) {
      return res.json({
        reply: `Ollama model "${chosenModel}" timed out or failed (${err.message}). Switch back to ${DEFAULT_MODEL} for fast responses.`,
        effects: [],
        executed: [],
        model: chosenModel,
      });
    }
    reply = 'Done.';
  }

  if (!plannedActions.length) {
    plannedActions = inferFallbackActions(message, snap, req.user.id);
  }

  const executed = [];
  const effects = [];
  const errors = [];

  for (const act of plannedActions) {
    try {
      const r = await runSingleAction(act, req, snap);
      if (r) {
        executed.push(r.summary);
        if (r.effect) effects.push(r.effect);
      }
    } catch (e) {
      errors.push(e.message);
    }
  }

  if (errors.length) {
    reply = executed.length
      ? `${reply} (Note: ${errors.join('; ')})`
      : `I couldn't complete that action: ${errors.join('; ')}.`;
  }

  return res.json({
    reply,
    effects,
    executed,
    action: effects[0] || null, // backwards compatibility
    model: chosenModel,
  });
});

export default router;
