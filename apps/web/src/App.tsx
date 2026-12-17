import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity, Archive, ArrowUpRight, Bell, BookOpen, Bot, Brain, Check, CheckCircle2, ChevronDown,
  Clock3, Code2, Command, Compass, FileText, FolderKanban, HardDrive, Home, Image, ListTodo,
  LogOut, Menu, MessageSquare, Moon, Search, ShieldCheck, Sparkles, Sun, Users, X, Router
} from "lucide-react";
import { Phase4Page } from "./Phase4Pages.js";

type User = {
  id: string;
  email: string;
  displayName: string;
  workspaceId: string;
  workspaceName: string;
  role: "Owner" | "Member" | "Client";
};

type AuthMode = "login" | "register";
type Page = "Home" | "Projects" | "Tasks" | "Needs You" | "Agents" | "Memory" | "Workflows" | "CRM" | "Support" | "Docs" | "Reading" | "Highlights" | "Brag" | "Files" | "PDF" | "Backups" | "Dev Studio" | "Infra" | "Notifications" | "Media" | "Security" | "Devices" | "Account";
type Phase4PageName = "Dev Studio" | "Infra" | "Notifications" | "Media" | "Security" | "Devices";

const pageDescriptions: Record<Page, string> = {
  Home: "See your workspace status and find a good place to start.",
  Projects: "Plan projects and keep related work in one place.",
  Tasks: "Track what needs doing and move work forward.",
  "Needs You": "Review proposals and approve sensitive actions before they happen.",
  Agents: "Set up AI agents, skills, and the tools they are allowed to use.",
  Memory: "Save useful notes and knowledge for your workspace.",
  Workflows: "Manage repeatable workflows and scheduled runs.",
  CRM: "Keep track of leads, outreach, and customer relationships.",
  Support: "Organize support requests and draft replies for review.",
  Docs: "Write and organize private Markdown notes.",
  Reading: "Collect reading items and keep their progress handy.",
  Highlights: "Save useful highlights from your work and reading.",
  Brag: "Capture wins and turn them into a weekly summary.",
  Files: "Store and manage files locally in your workspace.",
  PDF: "Work with local PDFs without sending them to a cloud service.",
  Backups: "Create encrypted local backups and request safe restores.",
  "Dev Studio": "Manage development tasks and agent-assisted work.",
  Infra: "Monitor the services and endpoints you rely on.",
  Notifications: "Manage local app tokens and notification delivery.",
  Media: "Organize local media and build a project showcase.",
  Security: "Review security scans and manage protective rules.",
  Devices: "Register devices and check their availability.",
  Account: "Manage your local identity and workspace access."
};

const orbitaValueSummary = "One private local app for projects, CRM leads, support tickets, Markdown notes, local PDFs, encrypted backups, and approval-gated AI agents.";

const quickStartSteps: { title: string; description: string; page: Page }[] = [
  { title: "1. Organize (Projects, Docs & PDFs)", description: "Plan work, write notes, and manage local documents.", page: "Projects" },
  { title: "2. Grow & Support (Leads & Tickets)", description: "Keep leads and customer requests moving.", page: "CRM" },
  { title: "3. Automate Safely (AI Skills & Needs You)", description: "Configure agents and review actions before they run.", page: "Agents" }
];

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!(init?.body instanceof FormData)) headers.set("content-type", "application/json");
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: "Request failed." })) as { error?: string };
    throw new Error(body.error ?? `Request failed (${response.status}).`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function AuthScreen() {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const mutation = useMutation({
    mutationFn: () => request<User>(`/api/auth/${mode === "login" ? "login" : "register"}`, {
      method: "POST",
      body: JSON.stringify(mode === "login"
        ? { email, password }
        : { email, password, displayName, workspaceName })
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["me"] })
  });

  function switchMode(next: AuthMode) {
    mutation.reset();
    setMode(next);
  }

  return (
    <main className="auth-page">
      <div className="auth-brand"><div className="brand-mark"><Compass size={21} /></div><span>orbita</span></div>
      <section className="auth-card">
        <div className="eyebrow"><span className="live-dot" /> YOUR WORKSPACE, IN ORBIT</div>
        <h1>{mode === "login" ? "Welcome back." : "Make space for what matters."}</h1>
        <p className="muted-copy">
          {mode === "login" ? "Sign in to pick up where you left off." : "Create a local-first workspace for your work."}
        </p>
        <form className="auth-form" onSubmit={(event) => { event.preventDefault(); mutation.mutate(); }}>
          {mode === "register" && (
            <>
              <label>Your name<input autoComplete="name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required maxLength={80} /></label>
              <label>Workspace name<input value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} required maxLength={100} /></label>
            </>
          )}
          <label>Email address<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
          <label>Password<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(event) => setPassword(event.target.value)} minLength={mode === "login" ? 1 : 12} maxLength={128} required /></label>
          {mode === "register" && <span className="field-hint">Use at least 12 characters.</span>}
          {mutation.error && <div className="form-error" role="alert">{mutation.error.message}</div>}
          <button className="primary-button wide" type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Please wait…" : mode === "login" ? "Sign in" : "Create workspace"} <ArrowUpRight size={16} />
          </button>
        </form>
        <div className="auth-switch">
          {mode === "login" ? "New to Orbita?" : "Already have an account?"}
          <button onClick={() => switchMode(mode === "login" ? "register" : "login")}>
            {mode === "login" ? "Create an account" : "Sign in"}
          </button>
        </div>
        <div className="local-note"><span className="lock-icon">⌑</span> Your data stays on this device.</div>
      </section>
      <div className="auth-footer">A calmer command center for your everyday work.</div>
    </main>
  );
}

function App() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState<Page>("Home");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteSearch, setPaletteSearch] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideDismissed, setGuideDismissed] = useState(() => localStorage.getItem("orbita-guide-dismissed") === "true");
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem("orbita-theme") !== "light");
  const inputRef = useRef<HTMLInputElement>(null);
  const userQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => request<User>("/api/auth/me"),
    retry: false
  });
  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: () => request<{ status: string }>("/api/health"),
    refetchInterval: 30_000
  });
  const logoutMutation = useMutation({
    mutationFn: () => request<void>("/api/auth/logout", { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["me"] })
  });
  const paletteItems = useMemo(() => [
    ...(["Home", "Projects", "Tasks", "Needs You", "Agents", "Memory", "Workflows", "CRM", "Support", "Docs", "Reading", "Highlights", "Brag", "Files", "PDF", "Backups", "Dev Studio", "Infra", "Notifications", "Media", "Security", "Devices", "Account"] as const)
      .filter((item) => userQuery.data?.role !== "Client" || item !== "Dev Studio")
      .map((item) => ({ label: `Open ${item}`, action: () => setPage(item) })),
    { label: darkMode ? "Switch to light theme" : "Switch to dark theme", action: toggleTheme },
    { label: "Sign out", action: () => logoutMutation.mutate() }
  ].filter((item) => item.label.toLowerCase().includes(paletteSearch.toLowerCase())), [paletteSearch, darkMode, userQuery.data?.role]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("orbita-theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteSearch("");
        setPaletteOpen((open) => !open);
      }
      if (event.key === "Escape") {
        setPaletteOpen(false);
        setGuideOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (paletteOpen) inputRef.current?.focus();
  }, [paletteOpen]);

  function toggleTheme() {
    setDarkMode((dark) => !dark);
  }

  if (userQuery.isLoading) {
    return <main className="loading-screen"><div className="brand-mark"><Compass size={21} /></div><span>Connecting to your workspace…</span></main>;
  }
  if (userQuery.isError) return <AuthScreen />;
  const user = userQuery.data;
  if (!user) return <AuthScreen />;

  return (
    <div className={`app-shell ${darkMode ? "" : "light-mode"} ${sidebarOpen ? "" : "sidebar-collapsed"}`}>
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark"><Compass size={19} /></div>
          {sidebarOpen && <span className="brand-name">orbita</span>}
          <button className="icon-button sidebar-collapse" aria-label="Toggle sidebar" onClick={() => setSidebarOpen((open) => !open)}><Menu size={17} /></button>
        </div>
        {sidebarOpen && (
          <div className="workspace-switcher">
            <div className="workspace-avatar">{user.workspaceName.charAt(0).toUpperCase()}</div>
            <div className="workspace-label"><strong>{user.workspaceName}</strong><span>Personal workspace</span></div>
            <ChevronDown size={15} className="muted-icon" />
          </div>
        )}
        <div className="nav-caption">{sidebarOpen ? "WORKSPACE" : ""}</div>
        <nav className="side-nav" aria-label="Main navigation">
          <button className={`nav-item ${page === "Home" ? "selected" : ""}`} onClick={() => setPage("Home")} title="Home"><Home size={17} /><span>Home</span></button>
          {([
            ["Projects", FolderKanban],
            ["Tasks", ListTodo],
            ["Needs You", CheckCircle2],
            ["Agents", Bot],
            ["Memory", Brain],
            ["Workflows", Clock3],
            ["CRM", Users],
            ["Support", MessageSquare],
            ["Docs", FileText],
            ["Reading", BookOpen],
            ["Highlights", Sparkles],
            ["Brag", Clock3],
            ["Files", HardDrive],
            ["PDF", FileText],
            ["Backups", Archive],
            ["Dev Studio", Code2],
            ["Infra", Activity],
            ["Notifications", Bell],
            ["Media", Image],
            ["Security", ShieldCheck],
            ["Devices", Router]
          ] as const).filter(([label]) => user.role !== "Client" || label !== "Dev Studio").map(([label, Icon]) => (
            <button key={label} className={`nav-item ${page === label ? "selected" : ""}`} onClick={() => setPage(label)} title={label}>
              <Icon size={17} /><span>{label}</span>
            </button>
          ))}
          <button className={`nav-item ${page === "Account" ? "selected" : ""}`} onClick={() => setPage("Account")} title="Account"><div className="user-avatar small">{user.displayName.charAt(0).toUpperCase()}</div><span>Account</span></button>
        </nav>
        <div className="sidebar-bottom">
          <div className={`connection-state ${!sidebarOpen ? "centered" : ""}`}><span className={`live-dot ${healthQuery.isError ? "offline" : ""}`} />{sidebarOpen && <span>{healthQuery.isError ? "API disconnected" : "Local workspace"}</span>}</div>
          {sidebarOpen && <span className="version-label">FOUNDATION · PHASE 1</span>}
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-heading">
            <button className="breadcrumb-button" onClick={() => setPage("Home")}><span>{user.workspaceName}</span><span className="crumb-slash">/</span><strong>{page}</strong></button>
            <span className="page-subtitle">{pageDescriptions[page]}</span>
          </div>
          <div className="topbar-actions">
            <button className="command-trigger" onClick={() => setPaletteOpen(true)}><Search size={15} /><span>Quick search</span><kbd><Command size={11} /> K</kbd></button>
            <button className="icon-button help-trigger" aria-label="Open quick guide" title="Open quick guide" onClick={() => setGuideOpen(true)}>?</button>
            <button className="icon-button theme-toggle" aria-label={darkMode ? "Switch to light theme" : "Switch to dark theme"} onClick={toggleTheme}>{darkMode ? <Sun size={17} /> : <Moon size={17} />}</button>
            <button className="profile-button" title={user.email} onClick={() => setPage("Account")}><span className="user-avatar">{user.displayName.charAt(0).toUpperCase()}</span></button>
          </div>
        </header>

        <div className="page-content">
          <div className="page-transition" key={page}>
          {page === "Home"
            ? <HomePage user={user} apiOnline={!healthQuery.isError} guideDismissed={guideDismissed} onDismissGuide={() => { localStorage.setItem("orbita-guide-dismissed", "true"); setGuideDismissed(true); }} onNavigate={setPage} onOpenAccount={() => setPage("Account")} />
            : page === "Account"
              ? <AccountPage user={user} onLogout={() => logoutMutation.mutate()} />
              : page === "Brag"
                ? <BragPage canWrite={user.role !== "Client"} />
                : page === "Files"
                  ? <FileVaultPage canWrite={user.role !== "Client"} />
                  : page === "Backups"
                    ? <BackupPage canWrite={user.role !== "Client"} workspaceName={user.workspaceName} />
                    : page === "PDF"
                      ? <PdfWorkbench canWrite={user.role !== "Client"} />
                      : (["Dev Studio", "Infra", "Notifications", "Media", "Security", "Devices"] as const).includes(page as Phase4PageName)
                        ? <Phase4Page page={page as Phase4PageName} canWrite={user.role !== "Client"} />
                        : <WorkspacePage page={page as Exclude<Page, "Home" | "Account" | "Brag" | "Files" | "PDF" | "Backups" | Phase4PageName>} canWrite={user.role !== "Client"} />}
          </div>
        </div>
      </main>

      {guideOpen && (
        <div className="guide-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setGuideOpen(false); }}>
          <section className="guide-modal" role="dialog" aria-modal="true" aria-labelledby="guide-title">
            <div className="guide-heading">
              <div><div className="eyebrow">A QUICK TOUR</div><h2 id="guide-title">Start Here — What Orbita Does</h2></div>
              <button className="icon-button" aria-label="Close quick guide" onClick={() => setGuideOpen(false)}><X size={17} /></button>
            </div>
            <p className="muted-copy">{orbitaValueSummary}</p>
            <QuickStartSteps onNavigate={(target) => { setPage(target); setGuideOpen(false); }} />
          </section>
        </div>
      )}

      {paletteOpen && (
        <div className="palette-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPaletteOpen(false); }}>
          <section className="command-palette" role="dialog" aria-modal="true" aria-label="Command palette">
            <div className="palette-search"><Search size={18} /><input ref={inputRef} value={paletteSearch} onChange={(event) => setPaletteSearch(event.target.value)} placeholder="Search pages and actions…" /><kbd>ESC</kbd><button className="icon-button" aria-label="Close command palette" onClick={() => setPaletteOpen(false)}><X size={16} /></button></div>
            <div className="palette-caption">QUICK ACTIONS</div>
            {paletteItems.length ? paletteItems.map((item) => (
              <button key={item.label} className="palette-option" onClick={() => { item.action(); setPaletteOpen(false); }}><span><Command size={15} />{item.label}</span><ArrowUpRight size={14} /></button>
            )) : <div className="palette-empty">No matching actions.</div>}
          </section>
        </div>
      )}
    </div>
  );
}

function QuickStartSteps({ onNavigate }: { onNavigate: (page: Page) => void }) {
  return <div className="quick-start-grid">
    {quickStartSteps.map((step) => <button className="quick-start-card" key={step.title} onClick={() => onNavigate(step.page)}>
      <strong>{step.title}</strong><span>{step.description}</span><span className="card-link">Go to {step.page} <ArrowUpRight size={13} /></span>
    </button>)}
  </div>;
}

function HomePage({ user, apiOnline, guideDismissed, onDismissGuide, onNavigate, onOpenAccount }: { user: User; apiOnline: boolean; guideDismissed: boolean; onDismissGuide: () => void; onNavigate: (page: Page) => void; onOpenAccount: () => void }) {
  return (
    <>
      {!guideDismissed && <section className="onboarding-card" aria-labelledby="onboarding-title">
        <div className="onboarding-heading">
          <div><div className="eyebrow">YOUR QUICK GUIDE</div><h2 id="onboarding-title">Start Here — What Orbita Does</h2></div>
          <button className="icon-button" aria-label="Dismiss quick guide" title="Dismiss quick guide" onClick={onDismissGuide}><X size={17} /></button>
        </div>
        <p className="muted-copy">{orbitaValueSummary}</p>
        <QuickStartSteps onNavigate={onNavigate} />
      </section>}
      <div className="welcome-row">
        <div><div className="eyebrow">YOUR SPACE IS READY</div><h1>Good to have you here, {user.displayName.split(" ")[0]}.</h1><p className="muted-copy">Your work has a home. Let’s make it useful.</p></div>
        <div className="orbit-art" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit-core"><Compass size={25} /></div></div>
      </div>
      <section className="foundation-banner">
        <div className="banner-icon"><Check size={18} /></div>
        <div><strong>Your local foundation is live</strong><p>Orbita is connected to its local database and ready to grow with you.</p></div>
        <span className="status-pill"><span className={`live-dot ${apiOnline ? "" : "offline"}`} />{apiOnline ? "ALL SYSTEMS READY" : "API OFFLINE"}</span>
      </section>
      <div className="section-heading"><div><h2>Start with the essentials</h2><p>Phase 1 gives your workspace a secure, reliable foundation.</p></div></div>
      <div className="starter-grid">
        <button className="starter-card" onClick={onOpenAccount}>
          <div className="starter-card-top"><div className="starter-icon teal"><Compass size={19} /></div><ArrowUpRight size={16} className="card-arrow" /></div>
          <h3>Your workspace</h3><p>Manage your account and see your local workspace details.</p><span className="card-link">View account <ArrowUpRight size={13} /></span>
        </button>
        <div className="starter-card status-card">
          <div className="starter-card-top"><div className="starter-icon green"><Check size={19} /></div><span className="ready-label">READY</span></div>
          <h3>Private by default</h3><p>Sign-in sessions are stored locally and protected with secure, HttpOnly cookies.</p><span className="card-footnote">LOCAL SQLITE · NO CLOUD REQUIRED</span>
        </div>
        <div className="starter-card status-card">
          <div className="starter-card-top"><div className="starter-icon blue"><Command size={19} /></div><kbd className="shortcut-key">⌘ K</kbd></div>
          <h3>Move at your pace</h3><p>Open the command palette any time to jump between workspace areas.</p><span className="card-footnote">KEYBOARD SHORTCUT ENABLED</span>
        </div>
      </div>
      <div className="phase-note"><span className="note-line" /><p>Built to be useful without AI. More workspace modules arrive in upcoming phases.</p></div>
    </>
  );
}

function AccountPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  return (
    <section className="account-page">
      <div className="eyebrow">WORKSPACE SETTINGS</div><h1>Your account</h1><p className="muted-copy">Your local identity and workspace access.</p>
      <div className="account-card">
        <div className="account-profile"><div className="user-avatar large">{user.displayName.charAt(0).toUpperCase()}</div><div><h2>{user.displayName}</h2><p>{user.email}</p></div><span className="role-pill">{user.role}</span></div>
        <div className="account-details">
          <div><span>Workspace</span><strong>{user.workspaceName}</strong></div>
          <div><span>Access</span><strong>{user.role}</strong></div>
          <div><span>Storage</span><strong>Local SQLite</strong></div>
        </div>
        <div className="account-actions"><span>Signed in securely on this device.</span><button className="secondary-button" onClick={onLogout}><LogOut size={15} /> Sign out</button></div>
      </div>
    </section>
  );
}

type Field = {
  name: string;
  label: string;
  type?: "text" | "email" | "number" | "textarea" | "select";
  required?: boolean;
  options?: string[];
  list?: boolean;
  nullable?: boolean;
};

const moduleConfigs: Record<Exclude<Page, "Home" | "Account" | "Brag" | "Files" | "PDF" | "Backups" | Phase4PageName>, {
  title: string;
  description: string;
  endpoint: string;
  fields: Field[];
  primary: string;
  secondary: string;
}> = {
  Projects: {
    title: "Projects",
    description: "Keep active work organized in one place.",
    endpoint: "/api/projects",
    fields: [
      { name: "name", label: "Project name", required: true },
      { name: "description", label: "Description", type: "textarea" },
      { name: "status", label: "Status", type: "select", options: ["active", "on_hold", "complete"] }
    ],
    primary: "name",
    secondary: "description"
  },
  Tasks: {
    title: "Tasks",
    description: "Track the next concrete steps across your workspace.",
    endpoint: "/api/tasks",
    fields: [
      { name: "title", label: "Task title", required: true },
      { name: "projectId", label: "Project ID (optional)" },
      { name: "description", label: "Description", type: "textarea" },
      { name: "priority", label: "Priority", type: "select", options: ["low", "normal", "high", "urgent"] },
      { name: "assignee", label: "Assignee (person or agent)" }
    ],
    primary: "title",
    secondary: "description"
  },
  "Needs You": {
    title: "Needs You",
    description: "Review drafts and proposed actions before anything external happens.",
    endpoint: "/api/approvals",
    fields: [
      { name: "type", label: "Request type", type: "select", options: ["email_draft", "ticket_reply", "scheduled_action", "file_task"] },
      { name: "title", label: "Title", required: true },
      { name: "description", label: "Context", type: "textarea" },
      { name: "payload", label: "Draft or action details", type: "textarea" }
    ],
    primary: "title",
    secondary: "description"
  },
  Agents: {
    title: "Agent roster",
    description: "Configure scoped agents. Enabling an agent does not run it; tool execution is not available yet.",
    endpoint: "/api/agents",
    fields: [
      { name: "name", label: "Agent name", required: true },
      { name: "role", label: "Role", type: "select", options: ["Research", "Sales", "Support", "Writer", "DevOps"] },
      { name: "model", label: "Model (optional)" },
      { name: "allowedTools", label: "Allowed tools (comma-separated)", list: true },
      { name: "skillFiles", label: "Skill files (names only, comma-separated)", list: true },
      { name: "enabled", label: "Configured as enabled", type: "select", options: ["false", "true"] }
    ],
    primary: "name",
    secondary: "role"
  },
  Memory: {
    title: "Memory vault",
    description: "Visible, searchable notes scoped to a workspace, project, or agent.",
    endpoint: "/api/memories",
    fields: [
      { name: "scope", label: "Scope", type: "select", options: ["workspace", "project", "agent"] },
      { name: "scopeId", label: "Project or agent ID (optional)" },
      { name: "title", label: "Memory title", required: true },
      { name: "content", label: "Memory", type: "textarea", required: true },
      { name: "tags", label: "Tags (comma-separated)", list: true }
    ],
    primary: "title",
    secondary: "content"
  },
  Workflows: {
    title: "Workflows",
    description: "When a task is completed, prepare a proposal in Needs You for human review. No external actions run.",
    endpoint: "/api/workflows",
    fields: [{ name: "name", label: "Workflow name", required: true }],
    primary: "name",
    secondary: "triggerType"
  },
  CRM: {
    title: "Lead intake",
    description: "Import and score leads, record source provenance, audit public websites, and honor opt-outs.",
    endpoint: "/api/leads",
    fields: [
      { name: "name", label: "Contact name", required: true },
      { name: "email", label: "Email (optional)", type: "email", nullable: true },
      { name: "company", label: "Company" },
      { name: "source", label: "Source", type: "select", options: ["manual", "csv", "manual_url"] },
      { name: "sourceDetail", label: "Source details / URL / file name", required: true },
      { name: "score", label: "Lead score (0–100)", type: "number" }
    ],
    primary: "name",
    secondary: "company"
  },
  Support: {
    title: "Support inbox",
    description: "Track customer requests. Replies are not sent from Orbita; draft them for approval first.",
    endpoint: "/api/tickets",
    fields: [
      { name: "subject", label: "Subject", required: true },
      { name: "requester", label: "Requester", required: true },
      { name: "body", label: "Message", type: "textarea", required: true },
      { name: "slaHours", label: "Initial response SLA (hours)", type: "number" }
    ],
    primary: "subject",
    secondary: "requester"
  },
  Docs: {
    title: "Markdown docs",
    description: "Write workspace notes as plain Markdown. Every content update creates a version.",
    endpoint: "/api/documents",
    fields: [
      { name: "title", label: "Document title", required: true },
      { name: "content", label: "Markdown content", type: "textarea" },
      { name: "tags", label: "Tags (comma-separated)", list: true }
    ],
    primary: "title",
    secondary: "content"
  },
  Reading: {
    title: "Reading library",
    description: "Keep reading metadata and progress locally alongside your PDF workbench.",
    endpoint: "/api/reading",
    fields: [
      { name: "kind", label: "Item type", type: "select", options: ["article", "pdf", "epub"] },
      { name: "title", label: "Title", required: true },
      { name: "sourceUrl", label: "Source URL (optional)" },
      { name: "progress", label: "Progress (0–100)", type: "number" }
    ],
    primary: "title",
    secondary: "sourceUrl"
  },
  Highlights: {
    title: "Reading highlights",
    description: "Save quotations and notes against an item in your reading library.",
    endpoint: "/api/highlights",
    fields: [
      { name: "readingItemId", label: "Reading item ID", required: true },
      { name: "quote", label: "Highlight", type: "textarea", required: true },
      { name: "note", label: "Note", type: "textarea" },
      { name: "location", label: "Page, chapter, or location" }
    ],
    primary: "quote",
    secondary: "note"
  }
};

function TaskBoard({ tasks, onAdvance }: {
  tasks: Array<Record<string, unknown>>;
  onAdvance: (task: Record<string, unknown>) => void;
}) {
  const stages = ["todo", "doing", "done"] as const;
  return <div className="task-kanban">
    {stages.map((stage) => <section className="kanban-column" key={stage}>
      <h3>{stage === "todo" ? "To do" : stage === "doing" ? "In progress" : "Done"}
        <span>{tasks.filter((task) => task.status === stage).length}</span>
      </h3>
      {tasks.filter((task) => task.status === stage).map((task) => <article className="kanban-task" key={String(task.id)}>
        <strong>{String(task.title)}</strong>
        <p>{String(task.description || "No description")}</p>
        <small>{String(task.priority)} priority{task.assignee ? ` · ${String(task.assignee)}` : ""}</small>
        <button className="secondary-button" onClick={() => onAdvance(task)}>{stage === "done" ? "Reopen" : "Advance"}</button>
      </article>)}
      {!tasks.some((task) => task.status === stage) && <p className="kanban-empty">No tasks in this stage.</p>}
    </section>)}
  </div>;
}

function LeadImportPanel() {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [sourceDetail, setSourceDetail] = useState("");
  const mutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Choose a CSV file.");
      if (file.size > 2_000_000) throw new Error("CSV file exceeds the 2 MB limit.");
      return request<{ imported: number }>("/api/leads/import", {
        method: "POST",
        body: JSON.stringify({ csv: await file.text(), sourceDetail: sourceDetail.trim() || file.name })
      });
    },
    onSuccess: () => {
      setFile(null);
      setSourceDetail("");
      queryClient.invalidateQueries({ queryKey: ["workspace", "CRM"] });
    }
  });
  return <form className="module-form compact-panel" onSubmit={(event) => { event.preventDefault(); mutation.mutate(); }}>
    <div className="module-form-heading"><strong>Import leads from CSV</strong><span>Headers: name, email, company</span></div>
    <div className="inline-fields">
      <input type="file" accept=".csv,text/csv" onChange={(event) => setFile(event.target.files?.[0] ?? null)} required />
      <input value={sourceDetail} onChange={(event) => setSourceDetail(event.target.value)} placeholder="Source label (optional)" aria-label="CSV source label" />
      <button className="primary-button module-submit" disabled={!file || mutation.isPending}>{mutation.isPending ? "Importing…" : "Import CSV"}</button>
    </div>
    {mutation.error && <div className="form-error" role="alert">{mutation.error.message}</div>}
    {mutation.data && <div className="success-text" role="status">Imported {mutation.data.imported} leads with row-level provenance.</div>}
  </form>;
}

function SuppressionPanel() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const query = useQuery({
    queryKey: ["suppression"],
    queryFn: () => request<Array<{ id: string; email: string; reason: string; source: string }>>("/api/suppression")
  });
  const add = useMutation({
    mutationFn: () => request("/api/suppression", { method: "POST", body: JSON.stringify({ email, reason }) }),
    onSuccess: () => {
      setEmail("");
      setReason("");
      queryClient.invalidateQueries({ queryKey: ["suppression"] });
      queryClient.invalidateQueries({ queryKey: ["workspace", "CRM"] });
    }
  });
  return <section className="module-form compact-panel">
    <div className="module-form-heading"><strong>Suppression & opt-out list</strong><span>Suppressed leads cannot receive drafts.</span></div>
    <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); add.mutate(); }}>
      <input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email to suppress" aria-label="Email to suppress" />
      <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason (optional)" aria-label="Suppression reason" />
      <button className="secondary-button" disabled={add.isPending}>{add.isPending ? "Saving…" : "Add opt-out"}</button>
    </form>
    {add.error && <div className="form-error" role="alert">{add.error.message}</div>}
    {add.isSuccess && <div className="success-text" role="status">Address added to the suppression list.</div>}
    {query.isLoading ? <p className="panel-state">Loading suppression list…</p>
      : query.error ? <p className="panel-state error-text">{query.error.message}</p>
        : query.data?.length ? <ul className="suppression-list">{query.data.map((item) => <li key={item.id}><strong>{item.email}</strong><span>{item.reason || item.source}</span></li>)}</ul>
          : <p className="panel-state">No opted-out addresses recorded.</p>}
  </section>;
}

function OutreachDraftPanel() {
  const queryClient = useQueryClient();
  const [leadId, setLeadId] = useState("");
  const [recipient, setRecipient] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const mutation = useMutation({
    mutationFn: () => request("/api/outreach-drafts", {
      method: "POST",
      body: JSON.stringify({ leadId: leadId || null, recipient, subject, body })
    }),
    onSuccess: () => {
      setLeadId("");
      setRecipient("");
      setSubject("");
      setBody("");
      queryClient.invalidateQueries({ queryKey: ["workspace", "CRM"] });
      queryClient.invalidateQueries({ queryKey: ["workspace", "Needs You"] });
    }
  });
  return <form className="module-form compact-panel" onSubmit={(event) => { event.preventDefault(); mutation.mutate(); }}>
    <div className="module-form-heading"><strong>Prepare outreach draft</strong><span>Creates a Needs You approval; never sends.</span></div>
    <div className="module-fields">
      <label>Lead ID (optional)<input value={leadId} onChange={(event) => setLeadId(event.target.value)} /></label>
      <label>Recipient<input type="email" required value={recipient} onChange={(event) => setRecipient(event.target.value)} /></label>
      <label className="full-field">Subject<input required value={subject} onChange={(event) => setSubject(event.target.value)} /></label>
      <label className="full-field">Draft body<textarea rows={3} required value={body} onChange={(event) => setBody(event.target.value)} /></label>
    </div>
    {mutation.error && <div className="form-error" role="alert">{mutation.error.message}</div>}
    {mutation.isSuccess && <div className="success-text" role="status">Draft saved. Review it in Needs You before any further action.</div>}
    <button className="primary-button module-submit" disabled={mutation.isPending}>{mutation.isPending ? "Saving draft…" : "Create approval draft"}</button>
  </form>;
}

function WebsiteAuditButton({ leadId, initialUrl }: { leadId: string; initialUrl: string }) {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState(initialUrl);
  const history = useQuery({
    queryKey: ["website-audits", leadId],
    queryFn: () => request<Array<Record<string, unknown>>>(`/api/leads/${leadId}/website-audits`)
  });
  const mutation = useMutation({
    mutationFn: () => request<Record<string, unknown>>(`/api/leads/${leadId}/website-audit`, {
      method: "POST",
      body: JSON.stringify({ url })
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["website-audits", leadId] })
  });
  const latest = mutation.data ?? history.data?.[0];
  return <div className="audit-control">
    <div className="inline-fields">
      <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} aria-label="Website URL to audit" />
      <button className="secondary-button" disabled={mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? "Checking…" : "Audit website"}</button>
    </div>
    {mutation.error && <p className="panel-state error-text">{mutation.error.message}</p>}
    {history.isLoading && <p className="panel-state">Loading prior audit…</p>}
    {history.error && <p className="panel-state error-text">{history.error.message}</p>}
    {latest && <p className="panel-state" role="status">
      {String(latest.statusCode)} · {String(latest.responseTimeMs)} ms · {latest.isHttps ? "HTTPS" : "HTTP"} ·
      {latest.title ? ` ${String(latest.title)}` : " no title"} ·
      {latest.contactPagePresent ? " contact/about link found" : " no contact/about link"}
    </p>}
  </div>;
}

function CannedRepliesPanel() {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const query = useQuery({
    queryKey: ["canned-replies"],
    queryFn: () => request<Array<{ id: string; title: string; body: string }>>("/api/canned-replies")
  });
  const add = useMutation({
    mutationFn: () => request("/api/canned-replies", { method: "POST", body: JSON.stringify({ title, body }) }),
    onSuccess: () => {
      setTitle("");
      setBody("");
      queryClient.invalidateQueries({ queryKey: ["canned-replies"] });
    }
  });
  return <section className="module-form compact-panel">
    <div className="module-form-heading"><strong>Canned replies</strong><span>Saved locally for ticket response drafts.</span></div>
    {query.isLoading ? <p className="panel-state">Loading canned replies…</p>
      : query.error ? <p className="panel-state error-text">{query.error.message}</p>
        : <p className="panel-state">{query.data?.length ?? 0} reusable replies are available.</p>}
    <form className="module-fields" onSubmit={(event) => { event.preventDefault(); add.mutate(); }}>
      <label>Reply title<input required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="full-field">Reply text<textarea required rows={2} value={body} onChange={(event) => setBody(event.target.value)} /></label>
      {add.error && <div className="form-error" role="alert">{add.error.message}</div>}
      {add.isSuccess && <div className="success-text" role="status">Canned reply saved.</div>}
      <button className="secondary-button" disabled={add.isPending}>{add.isPending ? "Saving…" : "Save canned reply"}</button>
    </form>
  </section>;
}

function TicketReplyForm({ ticketId }: { ticketId: string }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const canned = useQuery({
    queryKey: ["canned-replies"],
    queryFn: () => request<Array<{ id: string; title: string; body: string }>>("/api/canned-replies")
  });
  const draft = useMutation({
    mutationFn: () => request(`/api/tickets/${ticketId}/reply-drafts`, { method: "POST", body: JSON.stringify({ body }) }),
    onSuccess: () => {
      setBody("");
      queryClient.invalidateQueries({ queryKey: ["workspace", "Needs You"] });
    }
  });
  return <form className="ticket-reply-form" onSubmit={(event) => { event.preventDefault(); draft.mutate(); }}>
    <select aria-label="Insert canned reply" disabled={canned.isLoading || !canned.data?.length}
      onChange={(event) => {
        const reply = canned.data?.find((item) => item.id === event.target.value);
        if (reply) setBody(reply.body);
      }}>
      <option value="">Insert canned reply…</option>
      {canned.data?.map((item) => <option value={item.id} key={item.id}>{item.title}</option>)}
    </select>
    <textarea rows={2} required value={body} onChange={(event) => setBody(event.target.value)} placeholder="Draft a reply for approval" />
    {draft.error && <p className="panel-state error-text">{draft.error.message}</p>}
    {draft.isSuccess && <p className="success-text" role="status">Reply draft added to Needs You for approval (not sent to requester).</p>}
    <button className="secondary-button" disabled={draft.isPending || !body.trim()}>{draft.isPending ? "Drafting…" : "Draft reply for approval"}</button>
  </form>;
}

function WorkspacePage({ page, canWrite }: { page: Exclude<Page, "Home" | "Account" | "Brag" | "Files" | "PDF" | "Backups" | Phase4PageName>; canWrite: boolean }) {
  const config = moduleConfigs[page];
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [taskView, setTaskView] = useState<"kanban" | "list">("kanban");
  const query = useQuery({
    queryKey: ["workspace", page],
    queryFn: () => request<Array<Record<string, unknown>>>(config.endpoint),
    refetchInterval: page === "Support" ? 60_000 : false
  });
  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) => request(
      editingId ? `${config.endpoint}/${editingId}` : config.endpoint,
      { method: editingId ? "PATCH" : "POST", body: JSON.stringify(body) }
    ),
    onSuccess: () => {
      setValues({});
      setEditingId(null);
      setEditError(null);
      queryClient.invalidateQueries({ queryKey: ["workspace", page] });
    }
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      request(`${config.endpoint}/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["workspace", page] })
  });
  const review = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "approve" | "reject" }) =>
      request(`/api/approvals/${id}/review`, { method: "POST", body: JSON.stringify({ decision }) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["workspace", page] })
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body: Record<string, unknown> = {};
    for (const field of config.fields) {
      const raw = (values[field.name] ?? (field.type === "select" ? field.options?.[0] : "") ?? "").trim();
      if (field.nullable && !raw) body[field.name] = null;
      else if (field.list) body[field.name] = raw ? raw.split(",").map((value) => value.trim()).filter(Boolean) : [];
      else if (field.type === "number") body[field.name] = raw ? Number(raw) : field.name === "slaHours" ? 24 : 0;
      else if (field.name === "enabled") body[field.name] = raw === "true";
      else if (raw || field.required) body[field.name] = raw;
    }
    create.mutate(body);
  }

  function actOnRow(row: Record<string, unknown>) {
    const id = String(row.id);
    if (page === "Needs You" && row.status === "pending") {
      review.mutate({ id, decision: "approve" });
    } else if (page === "Tasks") {
      const next = row.status === "todo" ? "doing" : row.status === "doing" ? "done" : "todo";
      update.mutate({ id, body: { status: next } });
    } else if (page === "Support") {
      const next = row.status === "open" ? "pending" : row.status === "pending" ? "resolved" : "open";
      update.mutate({ id, body: { status: next } });
    } else if (page === "Workflows") {
      update.mutate({ id, body: { enabled: !row.enabled } });
    }
  }

  return (
    <section className="module-page">
      <div className="eyebrow">DAILY WORKSPACE</div>
      <h1>{config.title}</h1>
      <p className="muted-copy">{config.description}</p>
      {page === "Needs You" && <div className="approval-caution"><CheckCircle2 size={16} /><span>Approve, edit, or reject every proposal here. Approved file actions and workspace restores execute locally; message drafts are never sent.</span></div>}
      {page === "CRM" && <><LeadImportPanel /><SuppressionPanel /><OutreachDraftPanel /></>}
      {page === "Support" && <CannedRepliesPanel />}
      {page === "Tasks" && <div className="task-view-toggle" role="group" aria-label="Task view">
        <button className={`secondary-button ${taskView === "kanban" ? "selected-view" : ""}`} onClick={() => setTaskView("kanban")}>Kanban</button>
        <button className={`secondary-button ${taskView === "list" ? "selected-view" : ""}`} onClick={() => setTaskView("list")}>List</button>
      </div>}
      {canWrite && (
        <form className="module-form" onSubmit={submit}>
          <div className="module-form-heading"><strong>{editingId ? `Edit ${config.title}` : `Add to ${config.title}`}</strong><span>Saved to your local workspace</span></div>
          <div className="module-fields">
            {config.fields.map((field) => (
              <label key={field.name} className={field.type === "textarea" ? "full-field" : ""}>
                {field.label}
                {field.type === "select" ? (
                  <select value={values[field.name] ?? field.options?.[0] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}>
                    {field.options?.map((option) => <option key={option} value={option}>{option.replaceAll("_", " ")}</option>)}
                  </select>
                ) : field.type === "textarea" ? (
                  <textarea rows={3} value={values[field.name] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} required={field.required} maxLength={page === "Docs" ? 50000 : field.name === "content" || field.name === "body" ? 10000 : undefined} />
                ) : (
                  <input type={field.type ?? "text"} min={field.name === "score" ? 0 : undefined} max={field.name === "score" ? 100 : undefined} value={values[field.name] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} required={field.required} />
                )}
              </label>
            ))}
          </div>
          {create.error && <div className="form-error" role="alert">{create.error.message}</div>}
          {create.isSuccess && <div className="success-text" role="status">{editingId ? "Changes saved." : "Record saved to this workspace."}</div>}
          {editError && <div className="form-error" role="alert">{editError}</div>}
          <button className="primary-button module-submit" type="submit" disabled={create.isPending}>{create.isPending ? "Saving…" : editingId ? "Save changes" : "Save"}</button>
          {editingId && <button className="secondary-button cancel-edit" type="button" onClick={() => { setEditingId(null); setValues({}); setEditError(null); }}>Cancel</button>}
        </form>
      )}
      {!canWrite && <div className="permission-note">Client access is read-only for this workspace.</div>}
      {update.error && <div className="form-error" role="alert">{update.error.message}</div>}
      {review.error && <div className="form-error" role="alert">{review.error.message}</div>}
      <div className="module-list-header"><h2>Recent records</h2><span>{query.data?.length ?? 0} items</span></div>
      {query.isLoading ? <div className="module-empty">Loading workspace data…</div>
        : query.error ? <div className="module-empty error-text">{query.error.message}</div>
          : query.data?.length ? (
            page === "Tasks" && taskView === "kanban"
              ? <TaskBoard tasks={query.data} onAdvance={(row) => actOnRow(row)} />
              : <div className="module-records">
              {query.data.map((row) => {
                const status = String(row.status ?? (row.enabled ? "enabled" : ""));
                const secondaryValue = row[config.secondary];
                const secondary = Array.isArray(secondaryValue) ? secondaryValue.join(", ") : String(secondaryValue ?? "");
                const primary = String(row[config.primary] ?? "Untitled");
                const isActionable = page === "Tasks" || page === "Support" || page === "Workflows" || (page === "Needs You" && status === "pending");
                return (
                  <article className="module-record" key={String(row.id)}>
                    <div className="record-copy"><strong>{primary}</strong><p>{secondary || "—"}</p><small>{page === "CRM" && typeof row.sourceDetail === "string" ? `Source: ${row.source} · ${row.sourceDetail} · Score: ${row.score}/100` : ""}{page === "Agents" && Array.isArray(row.allowedTools) ? `Tools: ${(row.allowedTools as string[]).join(", ") || "none configured"} · Skills: ${(row.skillFiles as string[] | undefined)?.join(", ") || "none configured"}` : ""}{page === "Projects" && row.taskCount !== undefined ? `${row.taskCount} tasks · ${row.completedTaskCount ?? 0} complete · Project ID: ${row.id}` : ""}{page === "Tasks" && typeof row.priority === "string" ? `Priority: ${row.priority}` : ""}{page === "Support" && typeof row.slaDueAt === "number" ? `Initial response due ${new Date(row.slaDueAt).toLocaleString()} · ${status === "resolved" ? "resolved" : row.slaDueAt < Date.now() ? "SLA overdue" : "SLA active"}` : ""}{page === "Reading" ? `Item ID: ${row.id}` : ""}{page === "Docs" ? `Version ${row.version} · ${(row.tags as string[] | undefined)?.join(", ") ?? ""}` : ""}{page === "Memory" ? `Scope: ${row.scope} · Tags: ${(row.tags as string[] | undefined)?.join(", ") ?? ""}` : ""}</small>{page === "Needs You" && typeof row.payload === "string" && row.payload.length > 0 ? <p className="record-payload">{row.payload}</p> : null}{page === "CRM" && canWrite && typeof row.sourceDetail === "string" ? <WebsiteAuditButton leadId={String(row.id)} initialUrl={row.sourceDetail} /> : null}{page === "Support" && canWrite ? <TicketReplyForm ticketId={String(row.id)} /> : null}</div>
                    <div className="record-meta">{status && <span className={`record-status status-${status}`}>{status.replaceAll("_", " ")}</span>}
                      {page === "Docs" && canWrite && <button className="record-action secondary-button" onClick={async () => {
                        try {
                          const document = await request<Record<string, unknown>>(`/api/documents/${row.id}`);
                          setEditingId(String(document.id));
                          setValues({ title: String(document.title), content: String(document.content), tags: (document.tags as string[]).join(", ") });
                          setEditError(null);
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        } catch (error) {
                          setEditError(error instanceof Error ? error.message : "Could not load the document.");
                        }
                      }}>Edit</button>}
                      {page === "Needs You" && canWrite && status === "pending" && <button className="record-action secondary-button" onClick={() => {
                        setEditingId(String(row.id));
                        setValues({ type: String(row.type), title: String(row.title), description: String(row.description ?? ""), payload: String(row.payload ?? "") });
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}>Edit</button>}
                      {page === "Needs You" && status === "pending" && <button className="record-action secondary-button" disabled={review.isPending} onClick={() => review.mutate({ id: String(row.id), decision: "reject" })}>Reject</button>}
                      {isActionable && <button className="record-action secondary-button" disabled={update.isPending || review.isPending} onClick={() => actOnRow(row)}>{page === "Needs You" ? "Approve" : page === "Tasks" ? status === "done" ? "Reopen" : "Advance" : page === "Workflows" ? row.enabled ? "Disable" : "Enable" : status === "resolved" ? "Reopen" : "Update status"}</button>}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : <div className="module-empty">Nothing here yet. Add a record above to get started.</div>}
    </section>
  );
}

function BragPage({ canWrite }: { canWrite: boolean }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["brag"],
    queryFn: () => request<{ id: string; weekStart: string; markdown: string } | null>("/api/brag")
  });
  const generate = useMutation({
    mutationFn: () => request("/api/brag/generate", { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["brag"] })
  });
  return (
    <section className="module-page">
      <div className="eyebrow">KNOWLEDGE & PROGRESS</div>
      <h1>Weekly brag</h1>
      <p className="muted-copy">Generate an exportable digest of completed tasks, resolved tickets, and achieved milestones.</p>
      <MilestonePanel canWrite={canWrite} />
      {canWrite && <button className="primary-button module-submit" onClick={() => generate.mutate()} disabled={generate.isPending}>{generate.isPending ? "Collecting progress…" : "Generate this week’s digest"}</button>}
      {generate.error && <div className="form-error" role="alert">{generate.error.message}</div>}
      {query.isLoading ? <div className="module-empty">Loading saved digest…</div>
        : query.error ? <div className="module-empty error-text">{query.error.message}</div>
          : query.data ? <><div className="export-links"><a className="secondary-button" href="/api/brag/export?format=markdown">Export Markdown</a><a className="secondary-button" href="/api/brag/export?format=html">Export HTML</a></div><pre className="brag-output">{query.data.markdown}</pre></>
            : <div className="module-empty">No digest generated yet.</div>}
    </section>
  );
}

function MilestonePanel({ canWrite }: { canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const query = useQuery({
    queryKey: ["milestones"],
    queryFn: () => request<Array<{ id: string; title: string; description: string; achievedAt: number }>>("/api/milestones")
  });
  const create = useMutation({
    mutationFn: () => request("/api/milestones", { method: "POST", body: JSON.stringify({ title, description }) }),
    onSuccess: () => {
      setTitle("");
      setDescription("");
      queryClient.invalidateQueries({ queryKey: ["milestones"] });
      queryClient.invalidateQueries({ queryKey: ["brag"] });
    }
  });
  return <section className="module-form compact-panel">
    <div className="module-form-heading"><strong>Project milestones</strong><span>Record completed milestones to include them in the report.</span></div>
    {canWrite && <form className="inline-fields" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
      <input required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Milestone title" aria-label="Milestone title" />
      <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Description (optional)" aria-label="Milestone description" />
      <button className="secondary-button" disabled={create.isPending}>{create.isPending ? "Saving…" : "Record milestone"}</button>
    </form>}
    {create.error && <div className="form-error" role="alert">{create.error.message}</div>}
    {create.isSuccess && <p className="success-text" role="status">Milestone recorded.</p>}
    {query.isLoading ? <p className="panel-state">Loading milestones…</p>
      : query.error ? <p className="panel-state error-text">{query.error.message}</p>
        : query.data?.length ? <ul className="suppression-list">{query.data.slice(0, 5).map((milestone) =>
          <li key={milestone.id}><strong>{milestone.title}</strong><span>{new Date(milestone.achievedAt).toLocaleDateString()}</span></li>)}</ul>
          : <p className="panel-state">No milestones recorded yet.</p>}
  </section>;
}

function VaultFileActions({ item, canWrite }: {
  item: { id: string; originalName: string; folderPath?: string };
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(item.originalName);
  const [folderPath, setFolderPath] = useState(item.folderPath ?? "");
  const action = useMutation({
    mutationFn: ({ operation, body }: { operation: "rename" | "move" | "delete"; body?: Record<string, string> }) =>
      request<{ approvalId: string }>(`/api/files/${item.id}/${operation}-request`, {
        method: "POST",
        body: JSON.stringify(body ?? {})
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["workspace", "Needs You"] })
  });
  if (!canWrite) return <a className="secondary-button record-action" href={`/api/files/${item.id}/preview`} target="_blank" rel="noreferrer">Preview</a>;
  return <div className="vault-actions">
    <a className="secondary-button record-action" href={`/api/files/${item.id}/preview`} target="_blank" rel="noreferrer">Preview</a>
    <input aria-label="New filename" value={name} onChange={(event) => setName(event.target.value)} />
    <button className="secondary-button record-action" disabled={action.isPending} onClick={() => action.mutate({ operation: "rename", body: { originalName: name } })}>Request rename</button>
    <input aria-label="Workspace folder path" value={folderPath} onChange={(event) => setFolderPath(event.target.value)} placeholder="Folder path (optional)" />
    <button className="secondary-button record-action" disabled={action.isPending} onClick={() => action.mutate({ operation: "move", body: { folderPath } })}>Request move</button>
    <button className="secondary-button record-action" disabled={action.isPending} onClick={() => action.mutate({ operation: "delete" })}>Request delete</button>
    {action.error && <p className="form-error" role="alert">{action.error.message}</p>}
    {action.data && <p className="success-text" role="status">Approval {action.data.approvalId.slice(0, 8)} is waiting in Needs You.</p>}
  </div>;
}

function FileVaultPage({ canWrite }: { canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const query = useQuery({
    queryKey: ["files"],
    queryFn: () => request<Array<{ id: string; originalName: string; mimeType: string; size: number; folderPath: string; createdAt: number }>>("/api/files")
  });
  const upload = useMutation({
    mutationFn: (selected: File) => {
      const body = new FormData();
      body.append("file", selected);
      return request<{ id: string }>("/api/files", { method: "POST", body });
    },
    onSuccess: () => {
      setFile(null);
      queryClient.invalidateQueries({ queryKey: ["files"] });
    }
  });
  return (
    <section className="module-page">
      <div className="eyebrow">LOCAL FILE VAULT</div>
      <h1>Your files</h1>
      <p className="muted-copy">Files stay on this device under workspace-scoped generated paths. Destructive changes require approval.</p>
      {canWrite && <form className="upload-row" onSubmit={(event) => { event.preventDefault(); if (file) upload.mutate(file); }}>
        <input type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        <button className="primary-button module-submit" type="submit" disabled={!file || upload.isPending}>{upload.isPending ? "Uploading…" : "Upload file"}</button>
      </form>}
      {upload.error && <div className="form-error" role="alert">{upload.error.message}</div>}
      {upload.isSuccess && <div className="success-text" role="status">File stored locally in the selected workspace.</div>}
      <div className="module-list-header"><h2>Stored files</h2><span>{query.data?.length ?? 0} items</span></div>
      {query.isLoading ? <div className="module-empty">Loading local file metadata…</div>
        : query.error ? <div className="module-empty error-text">{query.error.message}</div>
          : query.data?.length ? <div className="module-records">
            {query.data.map((item) => <article className="module-record vault-record" key={item.id}>
              <div className="record-copy"><strong>{item.originalName}</strong><p>{item.mimeType} · {(item.size / 1024).toFixed(1)} KB</p><small>{item.folderPath || "Root folder"} · Workspace ID: {item.id}</small>
                <a className="vault-download" href={`/api/files/${item.id}/download`}>Download file</a>
              </div>
              <VaultFileActions item={item} canWrite={canWrite} />
            </article>)}
          </div> : <div className="module-empty">No files uploaded yet.</div>}
    </section>
  );
}

function PdfWorkbench({ canWrite }: { canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [fileId, setFileId] = useState("");
  const [mergeIds, setMergeIds] = useState<string[]>([]);
  const [pageGroups, setPageGroups] = useState("1;2");
  const [rotateDegrees, setRotateDegrees] = useState("90");
  const [rotatePages, setRotatePages] = useState("");
  const [outputName, setOutputName] = useState("orbita-output.pdf");
  const files = useQuery({
    queryKey: ["files"],
    queryFn: () => request<Array<{ id: string; originalName: string; mimeType: string }>>("/api/files")
  });
  const pdfFiles = files.data?.filter((file) => file.mimeType.toLowerCase() === "application/pdf") ?? [];
  useEffect(() => {
    if (!fileId && pdfFiles[0]) setFileId(pdfFiles[0].id);
  }, [fileId, pdfFiles]);
  const operation = useMutation({
    mutationFn: ({ path, body }: { path: string; body: Record<string, unknown> }) =>
      request<Record<string, unknown>>(path, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["files"] })
  });
  function run(path: string, body: Record<string, unknown>) {
    operation.mutate({ path, body });
  }
  function getPageGroups() {
    return pageGroups.split(";").map((group) => group.split(",").map((value) => Number(value.trim())));
  }
  return <section className="module-page">
    <div className="eyebrow">LOCAL PDF WORKBENCH</div>
    <h1>PDF workbench</h1>
    <p className="muted-copy">Inspect and process PDFs locally with no third-party upload. Generated files are saved in your Vault.</p>
    {files.isLoading ? <div className="module-empty">Loading local PDF files…</div>
      : files.error ? <div className="module-empty error-text">{files.error.message}</div>
        : !pdfFiles.length ? <div className="module-empty">No PDFs found. Upload a PDF in Files to begin.</div>
          : <div className="pdf-workbench">
            <label>Source PDF
              <select value={fileId} onChange={(event) => setFileId(event.target.value)}>
                {pdfFiles.map((file) => <option value={file.id} key={file.id}>{file.originalName}</option>)}
              </select>
            </label>
            <div className="pdf-action-grid">
              <section className="module-form">
                <h2>Inspect</h2><p className="panel-state">Read PDF metadata or extract text on this device.</p>
                <button className="secondary-button" disabled={operation.isPending} onClick={() => run("/api/pdf/metadata", { fileId })}>Inspect metadata</button>
                <button className="secondary-button" disabled={operation.isPending} onClick={() => run("/api/pdf/text", { fileId })}>Extract text</button>
              </section>
              {canWrite && <>
                <form className="module-form" onSubmit={(event) => { event.preventDefault(); run("/api/pdf/merge", { fileIds: mergeIds, outputName }); }}>
                  <h2>Merge</h2><label>Choose at least two PDFs
                    <select multiple value={mergeIds} onChange={(event) => setMergeIds(Array.from(event.target.selectedOptions, (option) => option.value))}>
                      {pdfFiles.map((file) => <option value={file.id} key={file.id}>{file.originalName}</option>)}
                    </select>
                  </label>
                  <button className="secondary-button" disabled={operation.isPending || mergeIds.length < 2}>Merge PDFs</button>
                </form>
                <form className="module-form" onSubmit={(event) => { event.preventDefault(); run("/api/pdf/split", { fileId, pageGroups: getPageGroups(), outputName }); }}>
                  <h2>Split</h2><label>Page groups (comma separated; groups split by semicolons)
                    <input value={pageGroups} onChange={(event) => setPageGroups(event.target.value)} placeholder="1,2;3,4" required />
                  </label>
                  <button className="secondary-button" disabled={operation.isPending}>Create split PDFs</button>
                </form>
                <form className="module-form" onSubmit={(event) => {
                  event.preventDefault();
                  run("/api/pdf/rotate", { fileId, degrees: Number(rotateDegrees), pages: rotatePages ? rotatePages.split(",").map((page) => Number(page.trim())) : undefined, outputName });
                }}>
                  <h2>Rotate</h2><div className="inline-fields">
                    <select value={rotateDegrees} onChange={(event) => setRotateDegrees(event.target.value)}><option value="90">90°</option><option value="180">180°</option><option value="270">270°</option></select>
                    <input value={rotatePages} onChange={(event) => setRotatePages(event.target.value)} placeholder="Pages (blank = all)" aria-label="Pages to rotate" />
                  </div>
                  <button className="secondary-button" disabled={operation.isPending}>Create rotated PDF</button>
                </form>
                <label className="pdf-output-name">Generated filename<input value={outputName} onChange={(event) => setOutputName(event.target.value)} /></label>
              </>}
            </div>
          </div>}
    {operation.isPending && <div className="module-empty">Processing PDF locally…</div>}
    {operation.error && <div className="form-error" role="alert">{operation.error.message}</div>}
    {operation.data && <div className="pdf-result"><strong>Operation complete</strong><pre>{JSON.stringify(operation.data, null, 2)}</pre></div>}
  </section>;
}

function BackupPage({ canWrite, workspaceName }: { canWrite: boolean; workspaceName: string }) {
  const queryClient = useQueryClient();
  const [verifiedId, setVerifiedId] = useState<string | null>(null);
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const [confirmWorkspaceName, setConfirmWorkspaceName] = useState("");
  const query = useQuery({
    queryKey: ["backups"],
    queryFn: () => request<Array<{ id: string; checksum: string; size: number; createdAt: number }>>("/api/backups")
  });
  const create = useMutation({
    mutationFn: () => request<{ id: string }>("/api/backups", { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["backups"] })
  });
  const verify = useMutation({
    mutationFn: (id: string) => request<{ verified: boolean }>(`/api/backups/${id}/verify`, { method: "POST" }),
    onSuccess: (_result, id) => setVerifiedId(id)
  });
  const restore = useMutation({
    mutationFn: ({ id, confirmWorkspaceName: confirmed }: { id: string; confirmWorkspaceName: string }) =>
      request<{ approvalId: string }>(`/api/backups/${id}/restore-request`, {
        method: "POST", body: JSON.stringify({ confirmWorkspaceName: confirmed })
      }),
    onSuccess: () => {
      setRestoreId(null);
      setConfirmWorkspaceName("");
      queryClient.invalidateQueries({ queryKey: ["workspace", "Needs You"] });
    }
  });
  return (
    <section className="module-page">
      <div className="eyebrow">ENCRYPTED SNAPSHOTS</div>
      <h1>Backup center</h1>
      <p className="muted-copy">Create a workspace-scoped encrypted snapshot of local records and uploaded files. Set BACKUP_ENCRYPTION_KEY to enable this feature.</p>
      <div className="approval-caution"><Archive size={16} /><span>Restore replaces this workspace’s records and files only. You must confirm the workspace name, then approve the restore in Needs You.</span></div>
      {canWrite && <button className="primary-button module-submit" onClick={() => create.mutate()} disabled={create.isPending}>{create.isPending ? "Encrypting snapshot…" : "Create encrypted snapshot"}</button>}
      {create.error && <div className="form-error" role="alert">{create.error.message}</div>}
      {verify.error && <div className="form-error" role="alert">{verify.error.message}</div>}
      {restore.error && <div className="form-error" role="alert">{restore.error.message}</div>}
      {restore.data && <div className="success-text" role="status">Restore request is waiting in Needs You for explicit approval.</div>}
      <div className="module-list-header"><h2>Backup history</h2><span>{query.data?.length ?? 0} snapshots</span></div>
      {query.isLoading ? <div className="module-empty">Loading backup metadata…</div>
        : query.error ? <div className="module-empty error-text">{query.error.message}</div>
          : query.data?.length ? <div className="module-records">
            {query.data.map((backup) => <article className="module-record" key={backup.id}>
              <div className="record-copy"><strong>Snapshot {backup.id.slice(0, 8)}</strong><p>{(backup.size / 1024).toFixed(1)} KB · SHA-256 {backup.checksum.slice(0, 16)}…</p></div>
              <div className="record-meta">{verifiedId === backup.id && <span className="record-status status-approved">verified</span>}<button className="secondary-button record-action" onClick={() => verify.mutate(backup.id)} disabled={verify.isPending}>Verify</button>
                {canWrite && restoreId !== backup.id && <button className="secondary-button record-action" onClick={() => { setRestoreId(backup.id); setConfirmWorkspaceName(""); }}>Request restore</button>}
              </div>
              {restoreId === backup.id && <form className="restore-confirm" onSubmit={(event) => { event.preventDefault(); restore.mutate({ id: backup.id, confirmWorkspaceName }); }}>
                <label>Type <strong>{workspaceName}</strong> to request restore<input value={confirmWorkspaceName} onChange={(event) => setConfirmWorkspaceName(event.target.value)} required /></label>
                <button className="secondary-button" disabled={restore.isPending}>{restore.isPending ? "Verifying…" : "Submit approval request"}</button>
                <button type="button" className="secondary-button" onClick={() => setRestoreId(null)}>Cancel</button>
              </form>}
            </article>)}
          </div> : <div className="module-empty">No snapshots yet.</div>}
    </section>
  );
}

export default App;
