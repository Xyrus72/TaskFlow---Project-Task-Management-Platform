import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, CalendarRange, ChevronLeft, ChevronRight, Layers, Plus, Search } from 'lucide-react';
import { api } from '../../api';
import { useBoard, useUI, toast } from '../../store';
import { Avatar, Button, EmptyState, PriorityIcon, Skeleton, StatusIcon } from '../../components';
import { useOpenTask } from '../../taskrow';
import { fmtDate, isOverdue, parseTs, STATUS_COLOR, STATUS_LABEL, STATUSES, taskKey, todayISO } from '../../utils';

const DAY_MS = 86400000;
const ZOOMS = [
  { key: 'day', label: 'Days', px: 42 },
  { key: 'week', label: 'Weeks', px: 22 },
  { key: 'month', label: 'Months', px: 11 },
];
const GROUPS = [
  { key: 'none', label: 'By due date' },
  { key: 'status', label: 'By status' },
  { key: 'assignee', label: 'By assignee' },
];

const toDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const parseISO = (s) => {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const formatISO = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const diffDays = (a, b) => Math.round((toDay(a) - toDay(b)) / DAY_MS);

/** Derive a clean [start, end] date range for every task from created_at and due_date. */
function taskRange(t, todayDate) {
  const created = t.created_at ? toDay(parseTs(t.created_at)) : todayDate;
  const due = parseISO(t.due_date);
  const completed = t.completed_at ? toDay(parseTs(t.completed_at)) : null;

  if (due) {
    let start = created <= due ? created : addDays(due, -3);
    if (diffDays(due, start) > 45) start = addDays(due, -14);
    if (diffDays(due, start) < 1) start = addDays(due, -1);
    return { start, end: due, scheduled: true };
  }
  const end = completed && completed >= created ? completed : addDays(created, 3);
  return { start: created, end, scheduled: false };
}

/** Build timeline column headers (months on top, days/weeks below). */
function buildHeader(rangeStart, totalDays, zoom) {
  const months = [];
  const cells = [];
  let curMonth = null;

  for (let i = 0; i < totalDays; i += 1) {
    const d = addDays(rangeStart, i);
    const mKey = `${d.getFullYear()}-${d.getMonth()}`;
    if (!curMonth || curMonth.key !== mKey) {
      curMonth = {
        key: mKey,
        label: d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
        start: i,
        days: 0,
      };
      months.push(curMonth);
    }
    curMonth.days += 1;

    if (zoom === 'day') {
      cells.push({
        key: i,
        start: i,
        days: 1,
        label: String(d.getDate()),
        sub: d.toLocaleDateString('en-US', { weekday: 'narrow' }),
        weekend: d.getDay() === 0 || d.getDay() === 6,
      });
    } else if (zoom === 'week' && (i === 0 || d.getDay() === 1)) {
      const span = Math.min(7 - (i === 0 ? ((d.getDay() + 6) % 7) : 0), totalDays - i);
      cells.push({
        key: i,
        start: i,
        days: span,
        label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        weekend: false,
      });
    } else if (zoom === 'month' && (i === 0 || d.getDate() === 1)) {
      const nextMonth = new Date(d.getFullYear(), d.getMonth() + 1, 1);
      const span = Math.min(diffDays(nextMonth, d), totalDays - i);
      cells.push({
        key: i,
        start: i,
        days: span,
        label: d.toLocaleDateString('en-US', { month: 'short' }),
        weekend: false,
      });
    }
  }
  return { months, cells };
}

/** Interactive Gantt chart for a project's tasks (shares FilterBar filters & live updates). */
export default function Gantt({ project, canEdit }) {
  const { tasks, loading, filters, resetFilters } = useBoard();
  const openNewTask = useUI((s) => s.openNewTask);
  const openTask = useOpenTask();

  const [zoom, setZoom] = useState('day');
  const [groupBy, setGroupBy] = useState('none');
  const [drag, setDrag] = useState(null); // { taskId, startX, origEnd, deltaDays, previewISO }
  const dragRef = useRef(null);
  const scrollRef = useRef(null);
  const todayDate = useMemo(() => parseISO(todayISO()), []);
  const pxPerDay = ZOOMS.find((z) => z.key === zoom)?.px || 42;

  const items = useMemo(() => tasks.map((t) => ({ task: t, ...taskRange(t, todayDate) })), [tasks, todayDate]);

  const { rangeStart, totalDays, todayOffset } = useMemo(() => {
    let min = addDays(todayDate, -10);
    let max = addDays(todayDate, 28);
    for (const it of items) {
      if (it.start < min) min = addDays(it.start, -5);
      if (it.end > max) max = addDays(it.end, 10);
    }
    const span = Math.max(35, diffDays(max, min) + 1);
    return { rangeStart: min, totalDays: span, todayOffset: diffDays(todayDate, min) };
  }, [items, todayDate]);

  const { months, cells } = useMemo(() => buildHeader(rangeStart, totalDays, zoom), [rangeStart, totalDays, zoom]);
  const timelineWidth = totalDays * pxPerDay;

  const sections = useMemo(() => {
    const byDue = (a, b) => {
      if (a.scheduled !== b.scheduled) return a.scheduled ? -1 : 1;
      return a.end - b.end || a.task.id - b.task.id;
    };
    if (groupBy === 'status') {
      return STATUSES.map((s) => ({
        key: s.key,
        label: s.label,
        color: STATUS_COLOR[s.key],
        rows: items.filter((it) => it.task.status === s.key).sort(byDue),
      })).filter((g) => g.rows.length > 0);
    }
    if (groupBy === 'assignee') {
      const map = new Map();
      for (const it of items) {
        const key = it.task.assignee_name || 'Unassigned';
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(it);
      }
      return [...map.entries()]
        .sort(([a], [b]) => (a === 'Unassigned' ? 1 : b === 'Unassigned' ? -1 : a.localeCompare(b)))
        .map(([label, rows]) => ({ key: label, label, rows: rows.sort(byDue) }));
    }
    return [{ key: 'all', label: null, rows: [...items].sort(byDue) }];
  }, [items, groupBy]);

  const jumpToday = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    const x = Math.max(0, todayOffset * pxPerDay - el.clientWidth * 0.35);
    el.scrollTo({ left: x, behavior: smooth ? 'smooth' : 'auto' });
  };

  useEffect(() => {
    jumpToday(false);
  }, [zoom, project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeDragId = drag?.taskId ?? null;

  useEffect(() => {
    if (!activeDragId) return undefined;
    const onMove = (e) => {
      const cur = dragRef.current;
      if (!cur) return;
      const deltaDays = Math.round((e.clientX - cur.startX) / pxPerDay);
      if (deltaDays === cur.deltaDays) return;
      const next = { ...cur, deltaDays, previewISO: formatISO(addDays(cur.origEnd, deltaDays)) };
      dragRef.current = next;
      setDrag(next);
    };
    const onUp = async () => {
      const final = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!final || final.deltaDays === 0) return;
      const nextDue = formatISO(addDays(final.origEnd, final.deltaDays));
      try {
        const updated = await api(`/tasks/${final.taskId}`, { method: 'PATCH', body: { dueDate: nextDue } });
        useBoard.getState().upsert(updated);
        toast(`Due date updated to ${fmtDate(nextDue)}`);
      } catch (err) {
        toast(err.message || 'Could not update due date', 'error');
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [activeDragId, pxPerDay]);

  const startResize = (e, it) => {
    if (!canEdit) return;
    e.stopPropagation();
    e.preventDefault();
    const initial = {
      taskId: it.task.id,
      startX: e.clientX,
      origEnd: it.end,
      deltaDays: 0,
      previewISO: formatISO(it.end),
    };
    dragRef.current = initial;
    setDrag(initial);
  };

  const filtered = !!(filters.search || filters.priority || filters.assigneeId !== '' || filters.labelId);
  const overdueCount = tasks.filter((t) => isOverdue(t)).length;

  if (loading && !tasks.length) {
    return (
      <div className="card" style={{ padding: 20 }}>
        {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} w="100%" h={34} style={{ marginBottom: 10 }} />)}
      </div>
    );
  }

  if (!tasks.length) {
    return (
      <div className="card">
        {filtered ? (
          <EmptyState icon={Search} title="No tasks match these filters" action={<Button onClick={resetFilters}>Clear filters</Button>}>
            Try clearing your search, priority, assignee, or label filters.
          </EmptyState>
        ) : (
          <EmptyState icon={CalendarRange} title="No tasks on the timeline yet"
            action={canEdit && <Button variant="primary" icon={Plus} onClick={() => openNewTask({ projectId: project.id })}>Create first task</Button>}>
            Add tasks with due dates to visualize your project schedule here.
          </EmptyState>
        )}
      </div>
    );
  }

  return (
    <div className="card gantt-card">
      <div className="gantt-toolbar">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div className="gantt-seg" role="group" aria-label="Zoom level">
            {ZOOMS.map((z) => (
              <button key={z.key} type="button" className={zoom === z.key ? 'active' : ''} onClick={() => setZoom(z.key)}>
                {z.label}
              </button>
            ))}
          </div>
          <Button size="sm" icon={CalendarDays} onClick={() => jumpToday(true)}>Today</Button>
          <Button size="sm" variant="ghost" icon={ChevronLeft} aria-label="Scroll earlier"
            onClick={() => scrollRef.current?.scrollBy({ left: -pxPerDay * 7, behavior: 'smooth' })} />
          <Button size="sm" variant="ghost" icon={ChevronRight} aria-label="Scroll later"
            onClick={() => scrollRef.current?.scrollBy({ left: pxPerDay * 7, behavior: 'smooth' })} />
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="gantt-legend hide-sm">
            {STATUSES.map((s) => (
              <span key={s.key} className="gantt-leg-item">
                <span className="gantt-dot" style={{ background: STATUS_COLOR[s.key] }} />
                {s.label}
              </span>
            ))}
            {overdueCount > 0 && <span className="gantt-leg-item gantt-leg-over">{overdueCount} overdue</span>}
          </div>
          <label className="row text-xs muted" style={{ gap: 6 }}>
            <Layers size={14} aria-hidden />
            <select className="select input-sm" style={{ minHeight: 30, width: 132 }} value={groupBy}
              onChange={(e) => setGroupBy(e.target.value)} aria-label="Group timeline">
              {GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
            </select>
          </label>
        </div>
      </div>

      <div className="gantt-shell">
        <div className="gantt-left">
          <div className="gantt-left-head">
            <span>Task ({tasks.length})</span>
            <span className="faint">Due</span>
          </div>
          {sections.map((sec) => (
            <div key={sec.key}>
              {sec.label && (
                <div className="gantt-group-row">
                  {sec.color && <span className="gantt-dot" style={{ background: sec.color }} />}
                  <span className="strong">{sec.label}</span>
                  <span className="faint">({sec.rows.length})</span>
                </div>
              )}
              {sec.rows.map(({ task: t }) => (
                <div key={t.id} className="gantt-task-row" onClick={() => openTask(t.id)} role="button" tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter') openTask(t.id); }}>
                  <StatusIcon status={t.status} />
                  <div className="gantt-task-meta">
                    <div className="truncate strong">{t.title}</div>
                    <div className="row text-xs faint" style={{ gap: 6 }}>
                      <span>{taskKey(t.id)}</span>
                      <PriorityIcon priority={t.priority} />
                      {t.assignee_name && <span className="truncate">{t.assignee_name}</span>}
                    </div>
                  </div>
                  <span className={`text-xs ${isOverdue(t) ? 'gantt-due-over' : 'muted'}`} style={{ flex: 'none' }}>
                    {t.due_date ? fmtDate(t.due_date) : '—'}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="gantt-right" ref={scrollRef}>
          <div className="gantt-canvas" style={{ width: timelineWidth }}>
            <div className="gantt-head">
              <div className="gantt-months">
                {months.map((m) => (
                  <div key={m.key} className="gantt-month" style={{ left: m.start * pxPerDay, width: m.days * pxPerDay }}>
                    {m.label}
                  </div>
                ))}
              </div>
              <div className="gantt-cells">
                {cells.map((c) => (
                  <div key={c.key} className={`gantt-cell ${c.weekend ? 'is-weekend' : ''}`}
                    style={{ left: c.start * pxPerDay, width: c.days * pxPerDay }}>
                    <span>{c.label}</span>
                    {c.sub && <span className="faint">{c.sub}</span>}
                  </div>
                ))}
              </div>
            </div>

            <div className="gantt-body">
              <div className="gantt-grid-bg" aria-hidden>
                {cells.map((c) => (
                  <div key={c.key} className={`gantt-col-line ${c.weekend ? 'is-weekend' : ''}`}
                    style={{ left: c.start * pxPerDay, width: c.days * pxPerDay }} />
                ))}
                <div className="gantt-today-line" style={{ left: (todayOffset + 0.5) * pxPerDay }} title={`Today · ${fmtDate(todayISO())}`} />
              </div>

              {sections.map((sec) => (
                <div key={sec.key}>
                  {sec.label && <div className="gantt-group-spacer" />}
                  {sec.rows.map((it) => {
                    const { task: t, start, end, scheduled } = it;
                    const activeDrag = drag?.taskId === t.id ? drag : null;
                    const effEnd = activeDrag ? addDays(end, activeDrag.deltaDays) : end;
                    const effStart = start <= effEnd ? start : effEnd;
                    const leftDays = diffDays(effStart, rangeStart);
                    const durDays = Math.max(1, diffDays(effEnd, effStart) + 1);
                    const left = leftDays * pxPerDay + 2;
                    const width = Math.max(28, durDays * pxPerDay - 4);
                    const color = STATUS_COLOR[t.status] || '#2563eb';
                    const overdue = isOverdue(t);
                    const pctDone = t.status === 'done'
                      ? 100
                      : t.checklist_total > 0
                        ? Math.round((t.checklist_done / t.checklist_total) * 100)
                        : 0;

                    return (
                      <div key={t.id} className="gantt-bar-row">
                        <div
                          className={`gantt-bar ${scheduled ? '' : 'is-unscheduled'} ${overdue ? 'is-overdue' : ''} ${activeDrag ? 'is-dragging' : ''}`}
                          style={{ left, width, '--bar-color': color }}
                          onClick={() => openTask(t.id)}
                          title={`${t.title} · ${STATUS_LABEL[t.status]}${t.due_date ? ` · Due ${fmtDate(t.due_date)}` : ' · No due date'}${canEdit ? ' (drag right edge to change due date)' : ''}`}
                        >
                          {pctDone > 0 && pctDone < 100 && <span className="gantt-bar-progress" style={{ width: `${pctDone}%` }} />}
                          {t.assignee_name && <Avatar name={t.assignee_name} size="xs" />}
                          <span className="gantt-bar-label truncate">{t.title}</span>
                          {activeDrag && <span className="gantt-drag-tip">{fmtDate(activeDrag.previewISO)}</span>}
                          {canEdit && (
                            <span className="gantt-resize-handle" onPointerDown={(e) => startResize(e, it)}
                              title="Drag to change due date" />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {canEdit && (
        <div className="gantt-foot text-xs muted">
          Click any bar to inspect or edit the task · Drag the right edge of a bar to reschedule its due date.
        </div>
      )}
    </div>
  );
}
