import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { CheckCircle2, Lock, SendHorizontal } from 'lucide-react';
import { api } from '../api';
import { useAuth, toast } from '../store';
import { useDocumentTitle } from '../hooks';
import { Button, Field, Picker, PriorityIcon } from '../components';
import { PRIORITIES } from '../utils';

const CATEGORIES = [
  { value: 'office_problem', label: 'Office Problem' },
  { value: 'it_hardware', label: 'IT & Hardware' },
  { value: 'hr_new_hire', label: 'New Hire / HR Request' },
  { value: 'blocker_urgent', label: 'Urgent Blocker' },
  { value: 'other', label: 'Other Important' },
];
const PRIORITY_OPTIONS = PRIORITIES.map((p) => ({ value: p.key, label: p.label, icon: <PriorityIcon priority={p.key} /> }));

/** Developer / member page for submitting office problems and important issues privately to admins. */
export default function ReportIssue() {
  useDocumentTitle('Report Issue');
  const me = useAuth((s) => s.user);
  const [category, setCategory] = useState('office_problem');
  const [priority, setPriority] = useState('medium');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  if (me?.role === 'admin') return <Navigate to="/admin/users?tab=reports" replace />;

  const submit = async (e) => {
    e.preventDefault();
    if (title.trim().length < 3) { toast('Enter a short title (at least 3 characters)', 'error'); return; }
    if (description.trim().length < 5) { toast('Describe the issue (at least 5 characters)', 'error'); return; }
    setBusy(true);
    try {
      await api('/reports', {
        method: 'POST',
        body: { category, priority, title: title.trim(), description: description.trim(), anonymous },
      });
      toast('Report sent to workspace admins');
      setTitle('');
      setDescription('');
      setAnonymous(false);
      setPriority('medium');
      setSent(true);
    } catch (err) {
      toast(err.message || 'Could not submit report', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Report an Office or Team Issue</h1>
          <p className="page-desc">Send office problems, hardware issues, HR requests, or urgent blockers directly to workspace admins.</p>
        </div>
      </div>

      <section className="card" style={{ maxWidth: 680 }}>
        <div className="card-header">
          <div>
            <h2>Submit a Report to Admin</h2>
            <p>Only workspace admins can view and resolve submitted issues.</p>
          </div>
        </div>
        <div className="card-body">
          {sent ? (
            <div className="report-sent-banner" role="status">
              <CheckCircle2 size={22} aria-hidden />
              <div className="grow">
                <div className="strong">Report sent to admins</div>
                <p className="text-sm muted" style={{ marginTop: 2 }}>
                  Only workspace admins can view and resolve submitted issues.
                </p>
              </div>
              <Button variant="primary" size="sm" onClick={() => setSent(false)}>Submit another report</Button>
            </div>
          ) : (
            <form className="stack" onSubmit={submit} noValidate>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 200px' }}>
                  <Field label="Category">
                    <Picker value={category} options={CATEGORIES} onChange={setCategory} label="Report category" />
                  </Field>
                </div>
                <div style={{ flex: '1 1 160px' }}>
                  <Field label="Priority">
                    <Picker value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} label="Report priority" />
                  </Field>
                </div>
              </div>

              <Field label="Subject / Title" htmlFor="rep-title">
                <input id="rep-title" className="input" maxLength={160} value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Wi-Fi keeps dropping on 3rd floor / Need monitor cable" />
              </Field>

              <Field label="Details" htmlFor="rep-desc">
                <textarea id="rep-desc" className="textarea" rows={5} maxLength={3000} value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Explain what happened, where it is, and what needs to be fixed..." />
              </Field>

              <label className="row text-sm" style={{ gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
                <span>Submit anonymously (hide my name from admins)</span>
              </label>

              <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
                <span className="row text-xs muted" style={{ gap: 5 }}>
                  <Lock size={13} aria-hidden />
                  Private — only admins can see submitted reports.
                </span>
                <Button type="submit" variant="primary" icon={SendHorizontal} loading={busy}>Submit report</Button>
              </div>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
