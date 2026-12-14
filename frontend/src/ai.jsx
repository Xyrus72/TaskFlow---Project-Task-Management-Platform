import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, Download, Mic, MicOff, Radio, SendHorizontal, Sparkles, Trash2, Volume2, VolumeX, Wand2, X } from 'lucide-react';
import { api } from './api';
import { useAuth, useBoard, toast } from './store';
import { useChat } from './chat';
import { useCall } from './call';
import { useTheme } from './theme';
import { useHotkey } from './hooks';
import { Button } from './components';

const SpeechRec = typeof window !== 'undefined'
  ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
  : null;

const SUGGESTIONS = [
  'Overall project progress',
  'Create urgent task Fix login bug in Mobile App v2',
  'Send message to Mobile App v2 saying Standup in 5 mins',
  'Call Maya',
  'Switch to dark mode',
];

function stopSpeaking() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
}

function speakText(text, onDone) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
    onDone?.();
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.05;
    utter.onend = () => onDone?.();
    utter.onerror = () => onDone?.();
    window.speechSynthesis.speak(utter);
  } catch {
    onDone?.();
  }
}

/** Admin-only interactive voice & full-control AI assistant. */
export function AdminAIAssistant() {
  const user = useAuth((s) => s.user);
  const isAdmin = user?.role === 'admin';
  const navigate = useNavigate();
  const location = useLocation();

  const [open, setOpen] = useState(false);
  const [voiceReply, setVoiceReply] = useState(true);
  const [liveVoice, setLiveVoice] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const [models, setModels] = useState(['qwen2.5:3b-instruct-q4_K_M']);
  const [model, setModel] = useState('qwen2.5:3b-instruct-q4_K_M');
  const [ollamaRunning, setOllamaRunning] = useState(null);
  const [modelReady, setModelReady] = useState(null);
  const [settingUp, setSettingUp] = useState(false);
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hi Admin! I have full control over TaskFlow via your local Ollama LLM. Ask about any project, create/move/assign tasks, post in project chats, manage teams, switch themes, or call teammates — by voice or text.',
      executed: [],
    },
  ]);

  const recRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const liveVoiceRef = useRef(false);
  const sendRef = useRef(null);
  const startListenRef = useRef(null);
  const pathRef = useRef(location.pathname + location.search);
  const messagesRef = useRef(messages);

  useEffect(() => { pathRef.current = location.pathname + location.search; }, [location.pathname, location.search]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { liveVoiceRef.current = liveVoice; }, [liveVoice]);

  useHotkey('alt+a', () => {
    if (!isAdmin) return;
    setOpen((v) => !v);
  });

  useEffect(() => {
    if (!isAdmin || !open) return;
    api('/ai/models').then((r) => {
      if (r?.models?.length) setModels(r.models);
      if (r?.defaultModel) setModel((prev) => (r.models?.includes(prev) ? prev : r.defaultModel));
      if (typeof r?.ollamaRunning === 'boolean') setOllamaRunning(r.ollamaRunning);
      if (typeof r?.modelReady === 'boolean') setModelReady(r.modelReady);
    }).catch(() => {});
  }, [isAdmin, open]);

  const runOneClickSetup = async () => {
    if (settingUp) return;
    setSettingUp(true);
    toast('Setting up Ollama and downloading AI model… this may take a minute.', 'info');
    try {
      const r = await api('/ai/setup', { method: 'POST' });
      if (r?.models?.length) setModels(r.models);
      if (r?.defaultModel) setModel(r.defaultModel);
      setOllamaRunning(true);
      setModelReady(true);
      toast(r.message || 'Ollama & AI model are ready!', 'success');
      setMessages((prev) => [
        ...prev,
        { id: `setup_${Date.now()}`, role: 'assistant', text: r.message || 'Ollama & AI model are ready!', executed: ['Ollama setup complete'] },
      ]);
    } catch (e) {
      toast(e.message || 'Setup failed', 'error');
    } finally {
      setSettingUp(false);
    }
  };

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, open, busy]);

  useEffect(() => () => {
    liveVoiceRef.current = false;
    recRef.current?.stop();
    stopSpeaking();
  }, []);

  const applyEffects = useCallback((effects = []) => {
    let refreshGlobal = false;
    for (const ef of effects) {
      if (!ef?.type) continue;

      if (ef.type === 'chat_sent') {
        const chatState = useChat.getState();
        if (chatState.projectId === ef.projectId && ef.message) {
          chatState.receive(ef.message);
        }
        if (ef.to && pathRef.current !== ef.to) {
          navigate(ef.to);
        } else if (chatState.projectId === ef.projectId) {
          chatState.load()?.catch?.(() => {});
        }
      } else if (ef.type === 'task_changed') {
        refreshGlobal = true;
        const board = useBoard.getState();
        if (board.projectId === ef.projectId) {
          if (ef.task) board.upsert(ef.task);
          board.load({ silent: true });
        }
        window.dispatchEvent(new CustomEvent('tf:change', {
          detail: { projectId: ef.projectId, taskId: ef.task?.id || ef.taskId, action: 'task.updated' },
        }));
      } else if (ef.type === 'task_deleted') {
        refreshGlobal = true;
        const board = useBoard.getState();
        if (board.projectId === ef.projectId) {
          if (ef.taskId) board.removeLocal(ef.taskId);
          board.load({ silent: true });
        }
        window.dispatchEvent(new CustomEvent('tf:change', {
          detail: { projectId: ef.projectId, taskId: ef.taskId, action: 'task.deleted' },
        }));
      } else if (ef.type === 'open_task' && ef.taskId) {
        const targetUrl = ef.projectId ? `/projects/${ef.projectId}?task=${ef.taskId}` : `${location.pathname}?task=${ef.taskId}`;
        navigate(targetUrl);
      } else if (ef.type === 'project_created' || ef.type === 'project_deleted' || ef.type === 'refresh_projects') {
        refreshGlobal = true;
        if (ef.projectId) {
          window.dispatchEvent(new CustomEvent('tf:change', { detail: { projectId: ef.projectId, action: 'project.updated' } }));
        }
        if (ef.to) navigate(ef.to);
      } else if (ef.type === 'call' && ef.user) {
        useCall.getState().startCall(ef.user, ef.mode || 'audio');
      } else if (ef.type === 'end_call') {
        useCall.getState().endCall();
      } else if (ef.type === 'theme' && ef.theme) {
        useTheme.getState().setTheme(ef.theme);
      } else if (ef.type === 'filter_board') {
        const board = useBoard.getState();
        if (ef.clear) board.resetFilters();
        else {
          if (ef.search !== undefined) board.setFilter('search', ef.search);
          if (ef.priority !== undefined) board.setFilter('priority', ef.priority || '');
          if (ef.assigneeId !== undefined) board.setFilter('assigneeId', ef.assigneeId);
        }
      } else if (ef.type === 'navigate' && ef.to) {
        navigate(ef.to);
      }
    }

    if (refreshGlobal) {
      window.dispatchEvent(new Event('tf:projects-changed'));
    }
  }, [navigate, location.pathname]);

  const startListening = useCallback((continuousLoop = false) => {
    if (!SpeechRec) {
      toast('Browser speech recognition unavailable — dictate with Wispr Flow into the box', 'info');
      setLiveVoice(false);
      inputRef.current?.focus();
      return;
    }
    stopSpeaking();
    setSpeaking(false);
    try { recRef.current?.abort?.(); } catch { /* ignore */ }

    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false;

    let finalTranscript = '';
    rec.onstart = () => setListening(true);
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        const chunk = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalTranscript += chunk;
        else interim += chunk;
      }
      setInput((finalTranscript + interim).trim());
    };
    rec.onerror = (e) => {
      setListening(false);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        toast('Microphone permission blocked by browser', 'error');
        setLiveVoice(false);
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        toast(`Voice input stopped (${e.error})`, 'info');
      }
    };
    rec.onend = () => {
      setListening(false);
      const spoken = finalTranscript.trim();
      if (spoken) {
        sendRef.current?.(spoken);
      } else if (continuousLoop && liveVoiceRef.current) {
        // Keep listening if no speech was detected yet during Live Voice mode
        setTimeout(() => {
          if (liveVoiceRef.current) startListenRef.current?.(true);
        }, 350);
      }
    };
    recRef.current = rec;
    try { rec.start(); } catch { setListening(false); }
  }, []);

  useEffect(() => { startListenRef.current = startListening; }, [startListening]);

  const sendMessage = useCallback(async (rawText) => {
    const text = (rawText ?? input).trim();
    if (!text || busy) return;
    setInput('');
    stopSpeaking();

    const prevHistory = messagesRef.current
      .filter((m) => m.id !== 'welcome')
      .slice(-6)
      .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }));

    const userMsg = { id: `u_${Date.now()}`, role: 'user', text };
    setMessages((prev) => [...prev, userMsg]);
    setBusy(true);

    try {
      const res = await api('/ai/chat', {
        method: 'POST',
        body: {
          message: text,
          currentPath: pathRef.current,
          history: prevHistory,
          model,
        },
      });

      const aiMsg = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: res.reply,
        executed: res.executed || [],
      };
      setMessages((prev) => [...prev, aiMsg]);

      if (res.effects?.length) applyEffects(res.effects);

      if ((voiceReply || liveVoiceRef.current) && res.reply) {
        setSpeaking(true);
        speakText(res.reply, () => {
          setSpeaking(false);
          if (liveVoiceRef.current) {
            setTimeout(() => {
              if (liveVoiceRef.current) startListenRef.current?.(true);
            }, 250);
          }
        });
      } else if (liveVoiceRef.current) {
        startListenRef.current?.(true);
      }
    } catch (e) {
      toast(e.message || 'AI request failed', 'error');
      setMessages((prev) => [...prev, { id: `e_${Date.now()}`, role: 'assistant', text: `Error: ${e.message}`, executed: [] }]);
    } finally {
      setBusy(false);
      if (!liveVoiceRef.current) inputRef.current?.focus();
    }
  }, [input, busy, model, applyEffects, voiceReply]);

  useEffect(() => { sendRef.current = sendMessage; }, [sendMessage]);

  const toggleLiveVoice = () => {
    if (liveVoice) {
      setLiveVoice(false);
      liveVoiceRef.current = false;
      recRef.current?.stop();
      stopSpeaking();
      setListening(false);
      setSpeaking(false);
    } else {
      setOpen(true);
      setVoiceReply(true);
      setLiveVoice(true);
      liveVoiceRef.current = true;
      startListening(true);
    }
  };

  const toggleSingleMic = () => {
    if (listening) {
      setLiveVoice(false);
      liveVoiceRef.current = false;
      recRef.current?.stop();
      setListening(false);
    } else {
      startListening(liveVoiceRef.current);
    }
  };

  // Strictly admin-only on the frontend as well as the backend.
  if (!isAdmin) return null;

  if (!open) {
    return (
      <div className="ai-fab-group">
        <button type="button" className="ai-fab" onClick={() => setOpen(true)}
          aria-label="Open Admin AI Assistant" title="Open Admin AI (Alt+A)">
          <Sparkles aria-hidden />
          <span>Admin AI</span>
        </button>
        <button type="button" className="ai-fab ai-fab-mic" onClick={toggleLiveVoice}
          aria-label="Start Live Voice AI" title="Hands-free Live Voice Mode">
          <Mic aria-hidden />
        </button>
      </div>
    );
  }

  const statusText = listening
    ? 'Listening… speak now'
    : busy
      ? `Running on ${model}…`
      : speaking
        ? 'Speaking reply…'
        : liveVoice
          ? 'Hands-free Live Voice ON'
          : 'Full website control · Ollama';

  return (
    <div className={`ai-panel ${liveVoice ? 'is-live' : ''}`} role="dialog" aria-label="Admin AI Assistant">
      <div className="ai-header">
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <span className={`ai-badge ${listening ? 'pulse' : ''}`}><Sparkles size={15} aria-hidden /></span>
          <div style={{ minWidth: 0 }}>
            <div className="strong truncate">Admin Voice AI</div>
            <div className="text-xs muted truncate">{statusText}</div>
          </div>
        </div>
        <div className="row" style={{ gap: 2 }}>
          <button type="button" className={`ai-live-btn ${liveVoice ? 'on' : ''}`} onClick={toggleLiveVoice}
            title={liveVoice ? 'Stop hands-free Live Voice loop' : 'Start hands-free Live Voice loop'}>
            <Radio size={13} aria-hidden />
            <span>{liveVoice ? 'Live' : 'Live Voice'}</span>
          </button>
          <Button variant="ghost" size="sm" icon={voiceReply ? Volume2 : VolumeX}
            onClick={() => { if (voiceReply) { stopSpeaking(); setSpeaking(false); } setVoiceReply((v) => !v); }}
            title={voiceReply ? 'Mute voice replies' : 'Enable voice replies'}
            aria-label={voiceReply ? 'Mute voice replies' : 'Enable voice replies'} />
          <Button variant="ghost" size="sm" icon={Trash2}
            onClick={() => setMessages((prev) => prev.slice(0, 1))}
            title="Clear chat" aria-label="Clear chat" />
          <Button variant="ghost" size="sm" icon={X}
            onClick={() => { setLiveVoice(false); liveVoiceRef.current = false; recRef.current?.stop(); stopSpeaking(); setOpen(false); }}
            title="Close (Alt+A)" aria-label="Close Admin AI" />
        </div>
      </div>

      <div className="ai-subbar" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <div className="row" style={{ gap: 6 }}>
          <a
            href="https://ollama.com/download"
            target="_blank"
            rel="noreferrer"
            className="btn btn-sm btn-ghost"
            title="Download Ollama installer"
          >
            <Download size={13} aria-hidden />
            <span>Download Ollama</span>
          </a>
          <Button
            variant={ollamaRunning && modelReady ? 'ghost' : 'primary'}
            size="sm"
            icon={Wand2}
            loading={settingUp}
            onClick={runOneClickSetup}
            title="Automatically start Ollama and download the AI model"
          >
            {settingUp ? 'Setting up…' : (ollamaRunning && modelReady ? 'AI Ready' : 'One-Click Setup')}
          </Button>
        </div>
        {models.length > 1 && (
          <select className="ai-model-select" value={model} onChange={(e) => setModel(e.target.value)} aria-label="Ollama model">
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        )}
      </div>

      <div className="ai-messages" ref={listRef}>
        {messages.map((m) => (
          <div key={m.id} className={`ai-msg ${m.role === 'user' ? 'is-user' : 'is-ai'}`}>
            <div>{m.text}</div>
            {m.executed?.length > 0 && (
              <div className="ai-executed">
                {m.executed.map((item, idx) => (
                  <div key={idx} className="ai-exec-pill">
                    <CheckCircle2 size={12} aria-hidden />
                    <span>{item}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="ai-msg is-ai muted">Executing with Ollama…</div>}
      </div>

      <div className="ai-chips">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="ai-chip" disabled={busy} onClick={() => sendMessage(s)}>
            {s}
          </button>
        ))}
      </div>

      <form className="ai-input-row" onSubmit={(e) => { e.preventDefault(); sendMessage(); }}>
        <Button type="button" variant={listening ? 'danger' : 'ghost'} size="sm" icon={listening ? MicOff : Mic}
          onClick={toggleSingleMic} title={listening ? 'Stop listening' : 'Speak once (or use Wispr Flow)'}
          aria-label={listening ? 'Stop listening' : 'Speak'} />
        <input ref={inputRef} className="input grow" value={input} onChange={(e) => setInput(e.target.value)}
          placeholder={listening ? 'Listening…' : 'Ask or command anything…'} autoFocus />
        <Button type="submit" variant="primary" size="sm" icon={SendHorizontal} disabled={busy || !input.trim()}
          aria-label="Send" title="Send" />
      </form>
    </div>
  );
}
