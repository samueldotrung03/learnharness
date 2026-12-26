import type { ChatRecord, LhMessage } from "learnharness-plugin-api";
import type { SaveRecord, Shape, Status } from "./types.ts";

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const line = (label: string, value: unknown) => text(value) ? [`${label}: ${text(value)}`] : [];
const failed = (message: LhMessage) => message.role === "assistant" && message.stopReason === "error";
const questionTools = new Set(["quiz", "explain", "probe", "recall", "ask_user_question"]);

function calls(message: LhMessage) {
  return message.role !== "assistant" || failed(message) ? [] : message.content.flatMap((block, index) => {
    if (block.type !== "toolCall") return [];
    const plugin = fields(message.lhQuestions?.[index]);
    return [{ id: block.id, name: block.name, args: fields(plugin.input ?? block.arguments), plugin: "input" in plugin ? plugin : null }];
  });
}
type Call = ReturnType<typeof calls>[number];

/** Messages the app could not deliver. The tutor sends them again. */
const undelivered = (messages: readonly LhMessage[]) =>
  new Set(messages.flatMap(message => message.role === "toolResult" && message.toolName === "send_to_user" && message.isError ? [message.toolCallId] : []));

function prose(message: LhMessage, lost: ReadonlySet<string>): string[] {
  if (message.role !== "assistant" || failed(message)) return [];
  return message.content.flatMap(block => {
    const said = block.type === "text" ? text(block.text)
      : block.type === "toolCall" && block.name === "send_to_user" && message.stopReason !== "aborted" && !lost.has(block.id) ? text(fields(block.arguments).message) : "";
    return said ? [said] : [];
  });
}

/** Teaching starts at the first question tied to a plan step, as `phaseAt3Lh`
 * in the app decides. Teaching written earlier in that same turn counts too. */
export function teachingStart(messages: readonly LhMessage[]): number | null {
  const probes = new Set<string>();
  let planned = false, turn = 0;
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") turn = index + 1;
    else if (message.role === "toolResult") {
      const done = message.toolName === "probe_done" && probes.has(message.toolCallId) && !message.isError && fields(message.details).ok !== false;
      if (done) planned = true;
      if (done || message.toolName === "plan_init") turn = index + 1;
    } else if (message.role === "assistant") {
      if (message.stopReason !== "aborted" && !failed(message)) {
        for (const call of calls(message)) if (call.name === "probe_done") probes.add(call.id);
      }
      const teaches = (call: Call) => call.plugin ? call.plugin.variant === "teach" : call.name === "quiz" || call.name === "explain";
      if (planned && calls(message).some(call => teaches(call) && text(call.args.nodeId))) return turn;
    }
  }
  return null;
}

const startOf = (chat: ChatRecord, shape: Shape) => shape === "practice" ? 0 : teachingStart(chat.messages) ?? chat.messages.length;

export function taughtIds(chat: ChatRecord, shape: Shape): string[] {
  const lost = undelivered(chat.messages);
  return chat.messages.slice(startOf(chat, shape)).filter(message => prose(message, lost).length).map(message => message.id);
}

export function lessonStatus(chat: ChatRecord, shape: Shape, record: SaveRecord | null): Status {
  if (!record) return "unsaved";
  if (shape === "practice") return "saved";
  const covered = new Set(record.covered);
  return taughtIds(chat, shape).some(id => !covered.has(id)) ? "new" : "saved";
}

function answer(details: Fields, call: Call | undefined): string[] {
  if (details.dismissed === true) return ["Answer: skipped"];
  const picked = Array.isArray(details.answers) ? details.answers.map(item => text(item) || text(fields(item).label) || text(fields(item).value)) : [];
  const given = [...picked, text(details.text), text(details.other), text(details.answer)].filter(Boolean).join("; ")
    || (details.dontKnow === true ? "I don't know" : "");
  if (!given) return [];
  const verdict = details.dontKnow === true || typeof details.correct !== "boolean" ? "" : details.correct ? " (right)" : " (wrong)";
  const options = Array.isArray(details.options) ? details.options.map(fields) : [];
  const chosen = Array.isArray(details.correctIndices) ? details.correctIndices.map(index => text(options.find(option => option.index === index)?.label)) : [];
  const right = chosen.filter(Boolean).join("; ") || text(details.committed) || text(call?.args.correctAnswer);
  return [`Answer: ${given}${verdict}`, ...line("Correct answer", right), ...line("Explanation", call?.args.explanation)];
}

/** What the AI may read, in order. Answers and solutions appear only once the
 * learner has answered or the problem has ended. */
export function lessonParts(chat: ChatRecord, shape: Shape, covered: readonly string[]): { text: string; ids: string[] }[] {
  const old = new Set(covered), lost = undelivered(chat.messages), asked = new Map<string, Call>();
  const parts: { text: string; ids: string[] }[] = [];
  const add = (id: string, lines: string[]) => { if (lines.length && !old.has(id)) parts.push({ text: lines.join("\n"), ids: [id] }); };
  let problem: Fields = {};
  for (const message of chat.messages.slice(startOf(chat, shape))) {
    if (message.role === "user") {
      const said = typeof message.content === "string" ? message.content : message.content.map(block => block.type === "text" ? block.text : "").join("\n");
      add(message.id, line("Learner", said));
    } else if (message.role === "assistant") {
      const lines = prose(message, lost).map(said => `Tutor: ${said}`);
      for (const call of calls(message)) {
        asked.set(call.id, call);
        if (questionTools.has(call.name) || call.plugin) lines.push(...line("Question", call.args.question));
        else if (call.name === "conclude") lines.push(...line("Outcome", [call.args.outcome, call.args.verdict, call.args.summary].map(text).filter(Boolean).join(". ")), ...line("Solution", problem.modelSolution));
        else if (text(call.args.statement)) { problem = call.args; lines.push(...line("Problem", call.args.statement)); }
      }
      add(message.id, lines);
    } else if (message.role === "toolResult" && !message.isError) {
      const call = asked.get(message.toolCallId);
      if (call && (questionTools.has(call.name) || call.plugin)) add(message.id, answer(fields(message.details), call));
    }
  }
  for (const thread of chat.sideChats ?? []) {
    for (const message of thread.messages) {
      if (!message.pending && !message.error) add(message.id, line(message.role === "user" ? "Side question" : "Side answer", message.text));
    }
  }
  return parts;
}
