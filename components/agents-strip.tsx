"use client";

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ChatSettings, DispatchJobStatus, JobKind, JobUsage, LhMessage, UserSettings } from "@/src/core";
import { isPlanningTurn, resolveConversationSpec, resolveRoleSpec, resolveSlot } from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { JobsContext } from "@/components/jobs-context";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { useSettingsSaved } from "@/components/settings-signal";

/**
 * THE AGENTS DIAGRAM (owner, 2026-11-17): the lesson's agent workflow as a
 * small node graph at the top of the right-hand column. Every node lights
 * (glow + pulse in the primary color) while its agent works, and the
 * dashed line from the agent that started it animates toward it; idle
 * nodes dim. "You" lights whenever no conversation turn is running (the
 * lesson is waiting on the learner). A node turns red when its last run in this lesson failed,
 * until it runs again. Hover: model, thinking level, elapsed time.
 *
 * Data — nothing new is polled; every source already exists:
 *  - Prober / Teacher: the chat's own turn state (busy) + phase.
 *  - PDF reader / Researcher / Demo builder / Visual maker / Plugin: this
 *    chat's job records (JobsContext, refreshed on jobs-changed). Plugin
 *    background jobs (0.6.1) share one node; the hover names the plugin.
 *  - Extractor / Auditor: this chat's extraction run in GET /api/activity
 *    (re-read on activity-changed), phase "extracting" / "auditing".
 * Model + thinking for the hover resolve through the same core chain the
 * server runs (settings record + the session's own settings).
 */

export const AGENTS_OPEN_STORAGE_KEY = "lh:agents-open";

export type NodeId =
	| "learner"
	| "prober"
	| "teacher"
	| "pdf"
	| "research"
	| "demo"
	| "visual"
	| "plugin"
	| "extractor"
	| "auditor";

export type NodeState = "running" | "idle" | "error";
type Role = Parameters<typeof resolveRoleSpec>[0];

/** Layout in a 520×160 coordinate box (x = left edge, y = center). */
const NODES: ReadonlyArray<{ id: NodeId; label: string; x: number; y: number; w: number }> = [
	{ id: "learner", label: "You", x: 6, y: 62, w: 62 },
	{ id: "prober", label: "Prober", x: 96, y: 62, w: 86 },
	{ id: "teacher", label: "Teacher", x: 212, y: 62, w: 92 },
	{ id: "pdf", label: "PDF reader", x: 396, y: 14, w: 118 },
	{ id: "research", label: "Researcher", x: 396, y: 46, w: 118 },
	{ id: "demo", label: "Demo builder", x: 396, y: 78, w: 118 },
	{ id: "visual", label: "Visual maker", x: 396, y: 110, w: 118 },
	{ id: "plugin", label: "Plugin", x: 396, y: 142, w: 118 },
	{ id: "extractor", label: "Extractor", x: 150, y: 138, w: 96 },
	{ id: "auditor", label: "Auditor", x: 278, y: 138, w: 86 },
];
const BOX_W = 520;
const BOX_H = 160;
const NODE_H = 24;

/** Edges point from the starting agent to the started one. */
const EDGES: ReadonlyArray<{ from: NodeId; to: NodeId }> = [
	{ from: "learner", to: "prober" },
	{ from: "prober", to: "teacher" },
	{ from: "teacher", to: "pdf" },
	{ from: "teacher", to: "research" },
	{ from: "teacher", to: "demo" },
	{ from: "teacher", to: "visual" },
	{ from: "teacher", to: "plugin" },
	{ from: "teacher", to: "extractor" },
	{ from: "extractor", to: "auditor" },
];

/** The page seeds only the card fields; the live job feed then brings the
 *  whole record, with the helper's model and the plugin's id. */
type AgentJob = Omit<DispatchJobStatus, "plugin"> & {
	usage?: Pick<JobUsage, "model">;
	plugin?: NonNullable<DispatchJobStatus["plugin"]> & { pluginId?: string };
};
const JOB_NODE: Record<JobKind, NodeId> = { pdf: "pdf", research: "research", demo: "demo", visual: "visual", plugin: "plugin" };
const NODE_ROLE: Partial<Record<NodeId, Role>> = {
	pdf: "pdfReader",
	research: "researcher",
	demo: "demoBuilder",
	visual: "visualMaker",
	extractor: "extractor",
	auditor: "auditor",
};

function edgePath(from: (typeof NODES)[number], to: (typeof NODES)[number]): string {
	if (to.id === "extractor") {
		// Down from the teacher's underside into the extractor's top.
		const sx = from.x + from.w / 2, sy = from.y + NODE_H / 2;
		const tx = to.x + to.w / 2, ty = to.y - NODE_H / 2;
		return `M ${sx} ${sy} C ${sx} ${sy + 24}, ${tx} ${ty - 24}, ${tx} ${ty}`;
	}
	const sx = from.x + from.w, sy = from.y;
	const tx = to.x, ty = to.y;
	const mx = (sx + tx) / 2;
	return `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`;
}

function elapsed(since: number, now: number): string {
	const s = Math.max(0, Math.floor((now - since) / 1000));
	const m = Math.floor(s / 60);
	return m > 0 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function prettyModel(spec: { provider: string; id: string } | undefined | null): string {
	return spec ? `${spec.provider}:${spec.id}` : "no model set";
}

export interface ActivityExtractionRow {
	chatId: string;
	phase: string;
	startedAt: number;
}

/** The diagram's state fold — pure, exported for tests. */
export function agentNodeStates({
	busy,
	failedTurn,
	conversationNode,
	turnStart,
	jobs,
	extractions,
}: {
	busy: boolean;
	failedTurn: boolean;
	conversationNode: "prober" | "teacher";
	turnStart: number | null;
	jobs: readonly AgentJob[];
	extractions: readonly ActivityExtractionRow[];
}): { state: Record<NodeId, NodeState>; since: Partial<Record<NodeId, number>>; model: Partial<Record<NodeId, string>>; pluginName?: string } {
	const state: Record<NodeId, NodeState> = {
		learner: "idle", prober: "idle", teacher: "idle", pdf: "idle", research: "idle",
		demo: "idle", visual: "idle", plugin: "idle", extractor: "idle", auditor: "idle",
	};
	const since: Partial<Record<NodeId, number>> = {};
	const model: Partial<Record<NodeId, string>> = {};

	if (busy) {
		state[conversationNode] = "running";
		if (turnStart !== null) since[conversationNode] = turnStart;
	} else {
		// No conversation turn in flight: the lesson waits on the learner
		// (reading, answering a check, writing a reply) — "You" lights.
		state.learner = "running";
		if (failedTurn) state[conversationNode] = "error";
	}

	// Jobs: the latest record per kind decides running / error.
	const latest = new Map<JobKind, AgentJob>();
	for (const job of jobs) {
		const prev = latest.get(job.kind);
		if (!prev || job.createdAt >= prev.createdAt) latest.set(job.kind, job);
	}
	for (const job of jobs) {
		if (job.status !== "running") continue;
		const id = JOB_NODE[job.kind];
		state[id] = "running";
		const started = Date.parse(job.createdAt);
		if (!Number.isNaN(started)) since[id] = Math.min(since[id] ?? started, started);
		if (job.usage?.model) model[id] = job.usage.model;
	}
	for (const [kind, job] of latest) {
		const id = JOB_NODE[kind];
		if (state[id] !== "running" && job.status === "error") state[id] = "error";
	}
	// The plugin node's hover names the plugin: the newest running plugin
	// job, else the latest one.
	const pluginJob = jobs.filter((j) => j.kind === "plugin" && j.status === "running").sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? latest.get("plugin");
	const pluginName = pluginJob?.plugin ? pluginJob.plugin.label ?? pluginJob.plugin.pluginId ?? pluginJob.plugin.toolName : undefined;

	for (const run of extractions) {
		const id: NodeId | null = run.phase === "extracting" ? "extractor" : run.phase === "auditing" ? "auditor" : null;
		if (!id) continue;
		state[id] = "running";
		since[id] = Math.min(since[id] ?? run.startedAt, run.startedAt);
	}
	return { state, since, model, ...(pluginName ? { pluginName } : {}) };
}

export function AgentsStrip({
	chatId,
	busy,
	phase,
	practice,
	failedTurn,
	nativeMessages,
	onClose,
}: {
	chatId: string;
	/** A conversation turn (prober or teacher) is in flight. */
	busy: boolean;
	/** The session's current phase — probe means the prober is the agent. */
	phase: "probe" | "plan" | "teach";
	practice: boolean;
	/** The last conversation turn failed (and none is running). */
	failedTurn: boolean;
	nativeMessages: readonly LhMessage[];
	onClose: () => void;
}) {
	const jobs = useContext(JobsContext);
	const [record, setRecord] = useState<UserSettings | null>(null);
	const [chatSettings, setChatSettings] = useState<ChatSettings | undefined>();
	const [extractions, setExtractions] = useState<ActivityExtractionRow[]>([]);
	const [now, setNow] = useState(() => Date.now());
	const turnStartRef = useRef<number | null>(null);

	// Turn start time (client-side): the moment busy flips on.
	if (busy && turnStartRef.current === null) turnStartRef.current = Date.now();
	if (!busy && turnStartRef.current !== null) turnStartRef.current = null;

	const readSettings = useCallback(() => {
		fetch("/api/settings")
			.then((r) => (r.ok ? (r.json() as Promise<{ settings?: UserSettings | null }>) : null))
			.then((body) => { if (body) setRecord(body.settings ?? null); })
			.catch(() => {});
		fetch(`/api/chats/${encodeURIComponent(chatId)}`)
			.then((r) => (r.ok ? (r.json() as Promise<{ settings?: ChatSettings }>) : null))
			.then((body) => { if (body) setChatSettings(body.settings); })
			.catch(() => {});
	}, [chatId]);

	const readActivity = useCallback(() => {
		fetch("/api/activity")
			.then((r) => (r.ok ? (r.json() as Promise<{ extractions?: ActivityExtractionRow[] }>) : null))
			.then((body) => { if (body) setExtractions((body.extractions ?? []).filter((e) => e.chatId === chatId)); })
			.catch(() => {});
	}, [chatId]);

	useEffect(() => { readSettings(); readActivity(); }, [readSettings, readActivity]);
	// The session's own settings can change from its model picker; a turn
	// start is the cheap moment to re-read them for the hover.
	useEffect(() => { if (busy) readSettings(); }, [busy, readSettings]);
	useSettingsSaved((section) => { if (section === "models") readSettings(); });
	useServerEvent("activity-changed", readActivity);
	useServerResync(readActivity);

	const anyRunning = busy || extractions.some((e) => e.phase === "extracting" || e.phase === "auditing") || jobs.some((j) => j.status === "running");
	useEffect(() => {
		if (!anyRunning) return;
		const t = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(t);
	}, [anyRunning]);

	const conversationNode: "prober" | "teacher" = !practice && phase === "probe" ? "prober" : "teacher";
	const planning = !practice && isPlanningTurn(nativeMessages);

	const turnStart = turnStartRef.current;
	const view = useMemo(
		() => agentNodeStates({ busy, failedTurn, conversationNode, turnStart, jobs, extractions }),
		[busy, failedTurn, conversationNode, turnStart, jobs, extractions],
	);

	function hintFor(id: NodeId, label: string): string {
		if (id === "learner") return view.state.learner === "running" ? "You · your turn" : "You · waiting for the agent";
		const st = view.state[id];
		const status = st === "running" ? `running ${view.since[id] !== undefined ? elapsed(view.since[id]!, now) : ""}`.trim() : st === "error" ? "last run failed" : "idle";
		if (id === "plugin") return [label, view.pluginName, view.model.plugin, status].filter(Boolean).join(" · ");
		let spec: { provider: string; id: string; thinkingLevel?: string } | null | undefined;
		if (id === "prober" || id === "teacher") {
			const turnPlanning = id === "teacher" && planning;
			spec = resolveConversationSpec(chatSettings, resolveSlot(record?.models?.strong), turnPlanning);
		} else {
			const role = NODE_ROLE[id];
			spec = role ? resolveRoleSpec(role, record) : undefined;
		}
		const modelText = view.model[id] ?? prettyModel(spec);
		const thinking = spec?.thinkingLevel ? ` · ${spec.thinkingLevel}` : "";
		return `${label} · ${modelText}${thinking} · ${status}`;
	}

	const byId = new Map(NODES.map((n) => [n.id, n]));

	return (
		<section data-testid="agents-strip" aria-label="Agents" className="shrink-0 border-b border-border">
			<div className="flex items-center gap-2 px-3 pt-2">
				<div className="min-w-0 flex-1 truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">Agents</div>
				<button
					type="button"
					aria-label="Hide the agents diagram"
					onClick={onClose}
					className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
						<path d="M18 6 6 18M6 6l12 12" />
					</svg>
				</button>
			</div>
			<div className="relative mx-3 mb-2 mt-1" style={{ aspectRatio: `${BOX_W} / ${BOX_H}` }}>
				<svg viewBox={`0 0 ${BOX_W} ${BOX_H}`} className="absolute inset-0 size-full" aria-hidden>
					{EDGES.map((e) => {
						const from = byId.get(e.from)!, to = byId.get(e.to)!;
						const active = view.state[e.to] === "running";
						return (
							<path
								key={`${e.from}-${e.to}`}
								d={edgePath(from, to)}
								fill="none"
								strokeWidth={active ? 1.5 : 1}
								strokeDasharray="3 4"
								data-active={active || undefined}
								className={active ? "lh-agent-flow" : undefined}
								style={{ stroke: active ? "var(--primary)" : "var(--border)" }}
							/>
						);
					})}
				</svg>
				{NODES.map((n) => {
					const st = view.state[n.id];
					return (
						<Hint key={n.id} label={hintFor(n.id, n.label)} side="bottom">
							<div
								tabIndex={0}
								data-testid={`agent-node-${n.id}`}
								data-state={st}
								className={`absolute flex items-center gap-1.5 rounded-full border bg-card px-2 text-[11px] leading-none outline-none transition-opacity focus-visible:ring-1 focus-visible:ring-ring ${
									st === "running" ? "border-primary/60 text-foreground" : st === "error" ? "border-destructive/70 text-foreground" : "border-border text-muted-foreground opacity-50"
								}`}
								style={{
									left: `${(n.x / BOX_W) * 100}%`,
									top: `${((n.y - NODE_H / 2) / BOX_H) * 100}%`,
									width: `${(n.w / BOX_W) * 100}%`,
									height: `${(NODE_H / BOX_H) * 100}%`,
								}}
							>
								<span className="relative flex size-2 shrink-0 items-center justify-center">
									{st === "running" && <span className="lh-agent-glow absolute inset-0 rounded-full" style={{ background: "var(--primary)" }} />}
									<span
										className="relative size-2 rounded-full"
										style={{ background: st === "running" ? "var(--primary)" : st === "error" ? "var(--destructive)" : "var(--muted-foreground)" }}
									/>
								</span>
								<span className="truncate">{n.label}</span>
							</div>
						</Hint>
					);
				})}
			</div>
		</section>
	);
}
