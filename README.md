# TaskFlow — Project & Task Management Platform

> **Hands-Free Admin Voice Control:** TaskFlow includes a built-in, admin-only **Voice AI Assistant** powered by a local Ollama LLM and the Web Speech API. Workspace admins **don't even need to touch their laptop, keyboard, or mouse** to interact with the website — just enable **Live Voice Mode** and speak naturally to check project progress, create/move/assign tasks, send project chat messages, manage teams & members, switch themes, navigate any page, or start/end 1-to-1 voice and video calls completely hands-free.

TaskFlow is a full-stack project and task management platform for small and mid-sized teams. Teams organize work across **Kanban boards** (with mouse drag-and-drop for both task cards and state columns), **sortable task lists**, and an **interactive Gantt timeline**, collaborate in real time with **Socket.IO project chat**, **voice messages**, and **1-to-1 WebRTC voice/video calls**, stay synchronized via **Server-Sent Events**, and manage onboarding and private issue reports in an **Admin Panel**.

```
TaskFlow---Project-Task-Management-Platform/
├── backend/
│   ├── src/
│   │   ├── app.js              Express 5 app, CORS, Swagger UI, SSE & route mounting
│   │   ├── server.js           HTTP server + Socket.IO attachment + MongoDB boot
│   │   ├── models.js           Mongoose 9 schemas (Users, Teams, Projects, Tasks, Chat, VoiceClips, NewHires, AdminReports, etc.)
│   │   ├── middleware.js       JWT auth, Zod validation, RBAC helpers & centralized error handler
│   │   ├── socket.js           Socket.IO server (project chat, typing, presence, read receipts, 1-to-1 WebRTC signaling)
│   │   ├── events.js           Server-Sent Events (/api/events) for live board/dashboard sync
│   │   ├── chat.js             Chat persistence, unread tracking & access moderation
│   │   ├── notify.js           @mention parsing & real-time notification dispatch
│   │   ├── openapi.js          OpenAPI 3 specification served at /api/docs
│   │   ├── embedded.js / db.js / mongo-dev.js   Embedded MongoDB (mongodb-memory-server) & DB connection helpers
│   │   ├── seed.js             Demo workspace seeder
│   │   └── routes/
│   │       ├── auth.js         Registration, login, profile & password management
│   │       ├── dashboard.js    Workspace & per-project metrics and workload stats
│   │       ├── search.js       Cross-project search (Ctrl/Cmd + K)
│   │       ├── teams.js        Team CRUD, lead/member roles & leave rules
│   │       ├── projects.js     Project CRUD, RBAC members & custom labels
│   │       ├── tasks.js        Task CRUD, Kanban moves, checklists, comments & activity history
│   │       ├── chat.js         Chat history, voice clip upload/stream & chat moderation
│   │       ├── notifications.js Notification feed & read state
│   │       ├── reports.js      Private member-to-admin issue/problem submission
│   │       ├── admin.js        Admin user management, new-hire onboarding & report inbox
│   │       └── ai.js           Admin-only local Ollama AI assistant & workspace action executor
│   └── tests/                  43 API & live Socket.IO integration tests (node:test + supertest)
├── frontend/
│   ├── src/
│   │   ├── App.jsx             Route-level code splitting & auth gating
│   │   ├── Layout.jsx          App shell, sidebar, live SSE sync, global hotkeys, CallOverlay & AdminAIAssistant
│   │   ├── call.jsx            1-to-1 WebRTC voice/video calling store & overlay UI
│   │   ├── ai.jsx              Admin Voice & Text AI Assistant panel (Web Speech API + Ollama)
│   │   ├── voice.jsx           Voice message recorder (MediaRecorder + Web Audio) & waveform player
│   │   ├── chat.js             Socket.IO client store & call socket binding
│   │   ├── store.js            Zustand stores (auth, board, live status, UI, toasts, confirmations)
│   │   ├── components.jsx / modals.jsx / TaskDrawer.jsx / CommandPalette.jsx
│   │   ├── index.css           Plain CSS design system with light & dark theme tokens
│   │   └── pages/
│   │       ├── Landing.jsx, Login.jsx, Dashboard.jsx, MyTasks.jsx
│   │       ├── Projects.jsx, ProjectBoard.jsx, Teams.jsx, TeamDetail.jsx
│   │       ├── Profile.jsx, ReportIssue.jsx, AdminUsers.jsx, NotFound.jsx
│   │       └── project/        Board.jsx, ListView.jsx, Gantt.jsx, Chat.jsx, Overview.jsx, ActivityTab.jsx, Members.jsx, Settings.jsx
│   └── src/utils.test.js       19 frontend unit tests (Vitest)
└── docs/                       API reference, ER diagram, architecture, test plan, demo script, Git workflow
```

---

## Core Features

| Area | What you get | Where |
|---|---|---|
| **Teams & member management** | Create teams, add users by search, `lead` / `member` roles, leave teams (always keeps at least one lead) | **Teams** page, team detail page |
| **Projects & RBAC** | Projects optionally belong to a team (team members join automatically); per-project roles (`owner` / `manager` / `member` / `viewer`) plus workspace `admin` role enforced on every request | **Projects**, project **Members** & **Settings** tabs |
| **Tasks, labels & checklists** | Assignee, priority (`low` / `medium` / `high` / `urgent`), due date, colored project labels, and interactive step checklists (`2/5` progress). Create from dialogs, board columns, or the `C` shortcut and edit inline | Board, List, Gantt, Task Drawer |
| **Kanban board** | Four columns (`To Do` → `In Progress` → `Review` → `Done`) with mouse, touch & keyboard drag-and-drop for both **task cards** and **reordering the state columns themselves** (`dnd-kit`, column order saved per project), plus optimistic updates with rollback | Project **Board** tab |
| **List view & shared filters** | Sortable columns plus shared FilterBar (text search, priority, assignee, label) across Board, List, and Gantt views | Project **List** tab |
| **Gantt chart / timeline** | Interactive timeline with `Days` / `Weeks` / `Months` zoom levels, grouping (`By due date`, `By status`, `By assignee`), a Today marker & jump button, overdue highlights, checklist progress fill, and **drag-the-right-edge bar resizing** to reschedule task due dates live (`PATCH /api/tasks/:id`) | Project **Gantt** tab |
| **Comments & activity history** | Editable/deletable task comments with `@name` mentions; field-level change audit log (`before → after`) and project-wide activity feed | Task Drawer, project **Activity** tab |
| **Dashboards & analytics** | Open / due-this-week / overdue / completed-this-week metrics, status and priority breakdowns, project progress, and workload per person | **Dashboard**, project **Overview** tab |
| **Global search & My Tasks** | `Ctrl + K` / `Cmd + K` command palette across projects and tasks; **My tasks** cross-project view with status tabs and quick done/undo | Command Palette, **My tasks** page |
| **Live sync & theming** | Server-Sent Events (`/api/events`) refresh boards, dashboards, reports badge, and open tasks automatically; Light, Dark, and System themes; responsive layout down to mobile | Everywhere |

---

## Real-Time Collaboration & Communication

- **Project Chat (Socket.IO):** Every project includes a live **Chat** tab powered by Socket.IO 4:
  - **Voice messages:** Record up to 120 seconds using the browser `MediaRecorder` and Web Audio API with a live loudness meter, preview before sending, and play back on a seekable waveform at `1×`, `1.5×`, or `2×` speed.
  - **Read receipts & presence:** "Seen by" avatars and full viewer lists, live typing indicators (`"is typing…"`), online member presence, unread tab badges, and a `"New"` message divider.
  - **Mentions & moderation:** `@mentions` trigger notifications, messages support clickable links, editing, and deleting, viewers have read-only access, and managers/admins can remove or restore a user's chat access without removing them from the project.
- **1-to-1 Voice & Video Calling (WebRTC + Socket.IO):**
  - Peer-to-peer audio and video calling built on native browser `RTCPeerConnection`, `navigator.mediaDevices.getUserMedia`, and `MediaStream` (`frontend/src/call.jsx`), signaled over the existing JWT-authenticated Socket.IO connection (`backend/src/socket.js`).
  - Start voice or video calls directly from a project's **Members** tab (or via the Admin AI Assistant). Includes incoming call prompts (Accept / Decline), live call timer, mute/unmute, camera toggle, busy/offline handling, and automatic cleanup on disconnect.
  - Configured with public Google STUN servers (`stun:stun.l.google.com:19302` and `stun:stun1.l.google.com:19302`). *(Note: for deployments behind strict symmetric NATs or corporate firewalls, add a TURN server to `RTC_CONFIG` in `frontend/src/call.jsx`.)*
- **Notifications:** Real-time bell counter, browser tab unread badge, All / Unread filtering, live toast notifications, and deep links to tasks for assignments, comments, `@mentions`, and project additions (your own actions never notify you).

---

## Admin Panel, New-Hire Onboarding & Private Issue Reporting

- **Admin Panel (`/admin/users`):** Strictly admin-only, with a live open-reports count badge in the sidebar and three tabs:
  - **Users:** Searchable, paginated directory showing each user's team count, project count, and open tasks, plus workspace role switching (`admin` / `member`) with protection against demoting the last admin.
  - **New Hires & Onboarding:** Track incoming hires (name, work email, position, department, start date, status `pending` / `onboarding` / `completed`, notes), toggle the default 4-step onboarding checklist (*Laptop & hardware issued*, *Work email & SSO ready*, *Repository & tool access*, *Team introduction scheduled*), and optionally auto-create their TaskFlow login account with a temporary password.
  - **Issue Reports:** Filterable admin inbox (by status: `open`, `in_review`, `resolved`, `dismissed`, and by category) with priority controls, internal admin notes, resolution tracking, and deletion.
- **Private Issue Reporting (`/report`):** Non-admin members can privately submit workplace issues directly to admins across categories (`Office Problem`, `IT & Hardware`, `New Hire / HR Request`, `Urgent Blocker`, `Other Important`), with priority selection and an optional **anonymous submission** checkbox. Reports are submit-only for members—only workspace admins can view and manage them.

---

## Admin Voice & Text AI Assistant (Local Ollama)

Workspace admins have access to an interactive **Admin Voice AI** floating panel (`frontend/src/ai.jsx` + `backend/src/routes/ai.js`), strictly gated to `role === 'admin'` on both client and server:

- **Local LLM execution:** Connects to a local **Ollama** instance (`OLLAMA_URL`, default `http://127.0.0.1:11434`, default model `qwen2.5:3b-instruct-q4_K_M`) with dynamic model switching via `/api/ai/models` and deterministic fallback parsing if the model omits structured action JSON.
- **Voice & text interaction:** Type commands, use single-shot microphone input (Web Speech API `SpeechRecognition`), dictate with external tools like Wispr Flow, or enable **hands-free Live Voice mode** with spoken responses via `speechSynthesis`.
- **Full workspace control:** Aware of the active page, open project/tab, open task, users, teams, tasks, new hires, and admin reports. Supports natural-language execution for:
  - **Tasks:** Create, update, move columns, change priority/due dates, assign/unassign, delete, open task drawers, add comments, and add/toggle checklist steps.
  - **Projects & Teams:** Create, rename, or delete projects and teams; add/remove members and change project roles; create labels; update workspace user roles.
  - **Communication & Calls:** Post messages to any project chat, start 1-to-1 voice or video calls (`call_user`), and hang up active calls (`end_call`).
  - **UI Control:** Switch themes (`dark` / `light` / `system`), filter the active board, and navigate directly to any page or project tab (`board`, `list`, `gantt`, `chat`, `overview`, `activity`, `members`, `settings`).

---

## Keyboard Shortcuts

| Shortcut | Action | Scope |
|---|---|---|
| `Ctrl + K` / `Cmd + K` | Open global search / command palette | Signed-in app |
| `C` | Create a new task (pre-selects the current project when on a project page) | Signed-in app (outside text inputs) |
| `Alt + A` | Toggle the Admin Voice AI Assistant | Workspace admins only |

---

## Tech Stack

| Layer | Technologies | Purpose |
|---|---|---|
| **Frontend** | React 18, Vite 6, React Router 6, Zustand 5 | SPA, route-level lazy loading, lightweight state stores |
| **Board & UI** | `dnd-kit` (core, sortable, utilities), `lucide-react`, Plain CSS + Plus Jakarta Sans | Accessible drag-and-drop Kanban, line icons, light/dark token design system |
| **Voice, Video & Speech** | Native WebRTC (`RTCPeerConnection`), `MediaRecorder` + Web Audio API, Web Speech API | 1-to-1 voice/video calling, voice message recording/waveforms, Admin Voice AI |
| **Backend** | Node.js 20+, Express 5, Mongoose 9, MongoDB | REST API, document persistence with embedded members/labels/checklists |
| **Dev Database** | `mongodb-memory-server` | Zero-config embedded MongoDB for local dev and isolated test runs |
| **Auth & Validation** | `jsonwebtoken`, `bcryptjs`, Zod, custom RBAC middleware | Stateless JWT auth, hashed passwords, strict input validation, role checks |
| **Realtime & AI** | Socket.IO 4, Server-Sent Events, local Ollama HTTP API | Live chat & WebRTC signaling, live workspace sync, admin AI action execution |
| **API Docs & Testing** | OpenAPI 3 + `swagger-ui-express`, `node:test`, `supertest`, `socket.io-client`, Vitest, `concurrently` | Interactive `/api/docs`, 43 backend integration tests, 19 frontend unit tests |

---

## API & Socket.IO Overview

Interactive API documentation is available at `http://localhost:4000/api/docs` (and raw OpenAPI JSON at `/api/openapi.json`), with full endpoint details in [docs/API.md](docs/API.md).

### REST Endpoints

| Prefix / Route | Coverage |
|---|---|
| `GET /api/health`, `GET /api/events` | Server & DB health check; Server-Sent Events stream for live changes |
| `/api/auth/*` | Register, login, session validation (`/me`), profile update, password change |
| `/api/dashboard`, `/api/search` | Workspace stats & global cross-project search |
| `/api/teams/*` | Team CRUD, member additions/role updates, leaving teams |
| `/api/projects/*` | Project CRUD, members & role management, labels, project stats & activity |
| `/api/tasks/*` | My Tasks, task CRUD, Kanban move/reorder, comments, checklists & activity |
| `/api/projects/:id/chat/*` | Chat history pagination, message send/edit/delete, read receipts, voice clip upload/stream, chat moderation |
| `/api/notifications/*` | List notifications, mark one or all as read |
| `POST /api/reports` | Submit private office/IT/HR/blocker issue reports to admins (with optional anonymity) |
| `/api/admin/*` | Admin summary counts, user directory & roles, new-hire onboarding CRUD, admin report inbox |
| `/api/ai/*` | Admin-only Ollama model discovery (`GET /models`) and AI chat/action execution (`POST /chat`) |

### Socket.IO Events (`backend/src/socket.js`)

- **Project Chat & Presence:** `project:join`, `project:leave`, `chat:send`, `chat:typing`, `chat:read`, `chat:message`, `chat:updated`, `chat:deleted`, `chat:removed`, `chat:restored`, `presence`, `project:access-lost`.
- **WebRTC Call Signaling:** `call:invite`, `call:incoming`, `call:accept`, `call:accepted`, `call:reject`, `call:rejected`, `call:signal` (SDP offer/answer & ICE candidates), `call:end`, `call:ended`.

---

## Requirements

- **Node.js 20 or newer** (tested on Node 24).
- **MongoDB** — choose any of:
  1. **Zero setup (recommended for local dev):** `npm run dev` automatically starts an embedded MongoDB via `mongodb-memory-server` (first run downloads the MongoDB binary once, ~600 MB).
  2. **Local MongoDB:** Running on `localhost:27017`.
  3. **Hosted MongoDB (e.g., MongoDB Atlas):** Set `MONGODB_URI`.
- **Ollama (optional, for Admin Voice AI):** Install [Ollama](https://ollama.com/), ensure it is running (`ollama serve`), and pull the default model:
  ```bash
  ollama pull qwen2.5:3b-instruct-q4_K_M
  ```

---

## Getting Started

```bash
git clone https://github.com/Xyrus72/TaskFlow---Project-Task-Management-Platform.git
cd TaskFlow---Project-Task-Management-Platform

npm run setup     # Installs root, backend, and frontend dependencies
npm run seed      # Resets and seeds the demo workspace in MongoDB
npm run dev       # Starts embedded MongoDB (:27017), API (:4000), and Vite app (:5173)
```

Open **http://localhost:5173**. The login screen provides one-click demo accounts.

Prefer separate terminals? Run `cd backend && npm run db` (skip if using your own MongoDB), `cd backend && npm run dev`, and `cd frontend && npm run dev` (Vite proxies `/api` and `/socket.io` to port `4000`).

### Demo Accounts (password: `password123`)

| Email | Workspace role | Highlights |
|---|---|---|
| `admin@taskflow.dev` | `admin` | Full workspace access, **Admin panel** (Users, New Hires, Reports), **Admin Voice AI** |
| `maya@taskflow.dev` | `member` | Owner of *Website Redesign* and *Mobile App v2*, lead of *Product Engineering* |
| `leo@taskflow.dev` | `member` | Manager on *Mobile App v2*, owner of *Internal Tools* |
| `zara@taskflow.dev` | `member` | Member across projects, manager on *Q4 Holiday Campaign* |
| `victor@taskflow.dev` | `member` | **Viewer** on *Website Redesign* (read-only permissions demo) |
| `noah@taskflow.dev` | `member` | QA member with tasks across multiple projects |
| `priya@taskflow.dev` | `member` | Member on *Q4 Holiday Campaign* |

On an unseeded database, the first user who registers automatically becomes the workspace `admin`.

---

## Scripts

| Scope | Command | Purpose |
|---|---|---|
| Root | `npm run setup` | Install root, backend, and frontend dependencies |
| Root | `npm run seed` | Reset and seed demo data into MongoDB |
| Root | `npm run dev` | Run embedded MongoDB, Express API, and Vite frontend concurrently |
| Root | `npm test` | Run all backend and frontend tests |
| Root | `npm run build` | Build the production frontend bundle (`frontend/dist`) |
| Root | `npm run db` | Start only the embedded development MongoDB |
| Backend | `npm test` | Run 43 API & Socket.IO integration tests (`node:test` + `supertest`, isolated in-memory DB) |
| Frontend | `npm test` | Run 19 helper unit tests (`vitest run`) |

---

## Configuration (Backend Environment Variables)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4000` | HTTP & Socket.IO server port |
| `JWT_SECRET` | `dev-secret-change-me` | Secret for signing JWTs (**always set a strong secret in production**) |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/taskflow` | MongoDB connection string (e.g., MongoDB Atlas `mongodb+srv://...`) |
| `MONGO_PORT` | `27017` | Port used by `npm run db` and the default `MONGODB_URI` |
| `MONGO_DATA_DIR` | `backend/data/mongo` | Directory where `npm run db` stores persistent local data |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Local or remote Ollama server URL for the Admin AI Assistant |
| `OLLAMA_MODEL` | `qwen2.5:3b-instruct-q4_K_M` | Default Ollama model used by `/api/ai/chat` |

---

## Documentation

- [API Reference](docs/API.md) (plus interactive Swagger UI at `http://localhost:4000/api/docs`)
- [ER Diagram](docs/ER_DIAGRAM.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Test Plan](docs/TEST_PLAN.md)
- [Product Demo Script](docs/DEMO.md)
- [Git Branching Strategy](docs/GIT_WORKFLOW.md)
