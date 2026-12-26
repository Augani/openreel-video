import { create } from "zustand";
import { translateNow } from "@openreel/i18n/translate";
import { pendingMediaBatch } from "../services/import-batch-queue";
import type {
  AgentEvent,
  ConfirmDecision,
  StepReview,
  ToolCall,
  ToolResult,
  LoopMessage,
} from "@openreel/agent";
import { resolveAIEditTarget, type AIEditTarget } from "../services/agent/edit-target";
import { aiUndoCheckpoint } from "../services/agent/undo-checkpoint";

// The agent runtime (tool registry, editing tools, LLM transport) loads on the first send, not with the
// editor: this store is statically imported by the settings dialog.
let chatRuntime: Promise<typeof import("../services/agent/chat-runtime")> | undefined;
const loadChatRuntime = () => (chatRuntime ??= import("../services/agent/chat-runtime").catch((error) => {
  chatRuntime = undefined;
  throw error;
}));
import { useAIConnectionStore } from "./ai-connection-store";
import {
  conversationTitle,
  useChatHistoryStore,
} from "./chat-history-store";
import { useSettingsStore } from "./settings-store";
import { useProjectStore } from "./project-store";

/** Every "I stopped early" notice contains this phrase; the chat panel matches it to offer "Keep going". */
export const CONTINUE_NOTICE_PHRASE = "Ask me to continue";
export const CONTINUE_NOTICE_PATTERN = new RegExp(CONTINUE_NOTICE_PHRASE, "i");

type ChatStatus = "idle" | "running" | "awaiting_confirm" | "error";

export type ToolCallStatus = "running" | "done" | "error" | "rejected" | "retrying" | "corrected";

export interface ToolCallView {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly status: ToolCallStatus;
  readonly result?: ToolResult;
  readonly timelineTarget?: AIEditTarget;
}

export interface ChatMessage {
  readonly id: string;
  readonly createdAt?: number;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly toolCalls: ToolCallView[];
  readonly notice?: string;
  /** Uncommitted edits must never look like applied timeline actions. */
  readonly editState?: "draft" | "discarded" | "preview";
  readonly editSummary?: {
    readonly beforeDuration: number;
    readonly afterDuration: number;
    readonly undone?: boolean;
    readonly checkpoint?: { readonly projectId: string; readonly actionId: string; readonly undoSize: number };
  };
}

type PendingConfirm =
  | { readonly kind: "tool"; readonly call: ToolCall; readonly resolve: (decision: ConfirmDecision) => void }
  | { readonly kind: "steps"; readonly review: StepReview; readonly resolve: (decision: "continue" | "reject") => void };

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

interface ChatState {
  messages: ChatMessage[];
  status: ChatStatus;
  preparing?: "media" | "runtime";
  conversation: LoopMessage[];
  pendingConfirm: PendingConfirm | null;
  error: string | null;
  abortController: AbortController | null;
  lastTurnCommitted: boolean;
  lastTurnUndoSize: number | null;
  lastTurnActionId: string | null;
  usage: TokenUsage;
  projectId: string | null;
  currentConversationId: string | null;
  conversationStartedAt: number | null;

  /** The composer releases its draft only when the turn enters the conversation. */
  send: (text: string, onAccepted?: () => void) => Promise<void>;
  resolveConfirm: (decision: ConfirmDecision | "continue") => void;
  stop: () => void;
  undoLastTurn: () => Promise<void>;
  syncHistory: () => void;
  clearError: () => void;
  setProjectContext: (projectId: string | null) => void;
  newChat: () => void;
  openConversation: (conversationId: string) => void;
  deleteConversation: (conversationId: string) => void;
  reset: () => void;
}

const genId = (): string =>
  (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto
    ?.randomUUID?.() ?? `m-${Date.now()}-${Math.random().toString(36).slice(2)}`;

// Monotonic turn id: a completion whose seq is stale (reset/superseded) must not
// write back into the store.
let activeSeq = 0;

function undoStackSize(): number | null {
  try {
    return aiUndoCheckpoint(useProjectStore.getState()).size;
  } catch {
    return null;
  }
}

function conversationFromMessages(messages: ChatMessage[]): LoopMessage[] {
  return messages.flatMap((message): LoopMessage[] => {
    if (!message.text.trim()) return [];
    return message.role === "user"
      ? [{ role: "user", content: message.text }]
      : [{ role: "assistant", content: message.text, toolUses: [] }];
  });
}

/** Tool history keeps the measurements and IDs. Do not resend old footage
 * on every turn or to a different provider after a model switch. */
export function withoutFrameImages(messages: LoopMessage[]): LoopMessage[] {
  return messages.map(message => message.role !== "tool" ? message : {
    ...message, results: message.results.map(result => typeof result.content === "string" ? result : {
      ...result, content: result.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n"),
    }),
  });
}

function saveConversationSnapshot(state: ChatState): void {
  if (
    !state.currentConversationId ||
    !state.projectId ||
    !state.messages.some((message) => message.role === "user")
  ) {
    return;
  }
  const now = Date.now();
  useChatHistoryStore.getState().saveConversation({
    id: state.currentConversationId,
    projectId: state.projectId,
    title: conversationTitle(state.messages),
    createdAt: state.conversationStartedAt ?? now,
    updatedAt: now,
    messages: state.messages,
    usage: state.usage,
    error: state.error ?? undefined,
  });
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  status: "idle",
  conversation: [],
  pendingConfirm: null,
  error: null,
  abortController: null,
  lastTurnCommitted: false,
  lastTurnUndoSize: null, lastTurnActionId: null,
  usage: { inputTokens: 0, outputTokens: 0 },
  projectId: null,
  currentConversationId: null,
  conversationStartedAt: null,

  send: async (text, onAccepted) => {
    const trimmed = text.trim();
    const current = get();
    if (!trimmed || current.status === "running" || current.status === "awaiting_confirm") return;
    const projectState = useProjectStore.getState();
    if (!projectState.hasOpenProject) {
      set({ error: "Open or create a project before chatting." });
      return;
    }
    const currentProjectId = projectState.project.id;
    const executor = projectState.actionExecutor;
    if (current.projectId !== currentProjectId) get().setProjectContext(currentProjectId);

    const { provider, model, baseUrl: inputBaseUrl, apiKey } = useAIConnectionStore.getState();
    if (!["openai", "anthropic", "compatible"].includes(provider)) { set({ error: "Choose an API format in Settings → AI Editor." }); return; }
    if (!model.trim()) { set({ error: "Enter a model ID in Settings → AI Editor." }); return; }
    if (provider !== "compatible" && !apiKey) {
      set({ error: "Add your session API key in Settings → AI Editor before sending an edit request." });
      return;
    }

    // Claim this turn synchronously. Stop, a project switch or a second Enter
    // can happen while the tool registry downloads or the picker imports files.
    const controller = new AbortController();
    const seq = ++activeSeq;
    const media = pendingMediaBatch(executor);
    set({ status: "running", preparing: media ? "media" : "runtime", abortController: controller, error: null });
    const cancel = (error: string | null = null) => {
      if (activeSeq === seq) set({ status: "idle", preparing: undefined, abortController: null, error });
    };
    let runtime: Awaited<ReturnType<typeof loadChatRuntime>>;
    try {
      const stopped = new Promise<null>((resolve) => {
        if (controller.signal.aborted) resolve(null);
        else controller.signal.onabort = () => resolve(null);
      });
      const ready = await Promise.race([Promise.all([loadChatRuntime(), media ?? true]), stopped]);
      if (activeSeq !== seq || !ready || controller.signal.aborted) return cancel();
      if (!ready[1]) return cancel(translateNow("Media import did not finish. Check the files and send your edit again."));
      runtime = ready[0];
    } catch {
      return cancel(translateNow("Could not load the AI editor. Check your connection and try again."));
    } finally {
      controller.signal.onabort = null;
    }
    const live = useProjectStore.getState();
    if (!live.hasOpenProject || live.project.id !== currentProjectId || live.actionExecutor !== executor) return cancel();
    const sameConnection = () => {
      const connection = useAIConnectionStore.getState();
      return connection.provider === provider && connection.baseUrl === inputBaseUrl && connection.model === model && connection.apiKey === apiKey;
    };
    if (!sameConnection()) {
      return cancel(translateNow("The AI connection changed. Check the model and send your edit again."));
    }
    const { runTurn, runExclusive, makeDirectBYOKClient, validateAIEndpoint, EditingSession, editingToolDefs, editingToolReadOnly, executeEditingTool, EDITING_SYSTEM } = runtime;
    let baseUrl: string;
    try { baseUrl = validateAIEndpoint(inputBaseUrl); } catch { return cancel("Enter a valid HTTPS endpoint, or HTTP on localhost."); }
    const beforeDuration = live.project.timeline?.duration;
    const active = get();
    const conversationId = active.currentConversationId ?? genId();
    const conversationStartedAt = active.conversationStartedAt ?? Date.now();
    const createdAt = Date.now();
    const userMessage: ChatMessage = {
      id: genId(),
      createdAt,
      role: "user",
      text: trimmed,
      toolCalls: [],
    };
    const assistantMessage: ChatMessage = {
      id: genId(),
      createdAt,
      role: "assistant",
      editState: "draft",
      text: "",
      toolCalls: [],
    };
    const assistantId = assistantMessage.id;

    set((state) => ({
      messages: [...state.messages, userMessage, assistantMessage],
      conversation: [...state.conversation, { role: "user", content: trimmed }],
      preparing: undefined,
      pendingConfirm: null,
      projectId: currentProjectId,
      currentConversationId: conversationId,
      conversationStartedAt,
    }));

    onAccepted?.();

    const updateAssistant = (fn: (m: ChatMessage) => ChatMessage): void => {
      if (activeSeq !== seq) return;
      set((state) => ({
        messages: state.messages.map((m) => (m.id === assistantId ? fn(m) : m)),
      }));
    };

    const onEvent = (event: AgentEvent): void => {
      switch (event.type) {
        case "text_delta":
        case "turn_complete":
          updateAssistant((m) => ({ ...m, text: event.text || m.text }));
          break;
        case "tool_call":
          updateAssistant((m) => ({
            ...m,
            toolCalls: [
              ...m.toolCalls,
              {
                id: event.call.id,
                name: event.call.name,
                args: event.call.args,
                status: "running",
                timelineTarget: editingToolReadOnly(event.call.name) ? undefined : resolveAIEditTarget(host.getProject(), event.call),
              },
            ],
          }));
          break;
        case "tool_result":
          updateAssistant((m) => ({
            ...m,
            toolCalls: m.toolCalls.map((tc) =>
              tc.id === event.call.id
                ? {
                    ...tc,
                    result: event.result,
                    timelineTarget: editingToolReadOnly(tc.name) ? undefined : resolveAIEditTarget(host.getProject(), { ...tc, result: event.result }),
                    status: event.result.ok
                      ? "done"
                      : event.result.error?.code === "REJECTED"
                        ? "rejected"
                        : event.result.error?.recoverable && event.result.error.retryOf
                          ? "retrying"
                          : "error",
                  }
                : tc,
            ),
          }));
          break;
        case "tool_recovered":
          updateAssistant((m) => ({ ...m, toolCalls: m.toolCalls.map((tc) => event.callIds.includes(tc.id) ? { ...tc, status: "corrected" } : tc) }));
          break;
        case "error":
          if (activeSeq === seq) set({ error: event.error.message });
          break;
        case "awaiting_confirmation":
          break;
      }
    };

    const host = new EditingSession(controller.signal);
    let llm;
    try { llm = makeDirectBYOKClient({
      provider,
      model,
      baseUrl,
      apiKey,
      signal: controller.signal,
    }); } catch (error) {
      updateAssistant(m => ({ ...m, editState: "discarded" }));
      set({ status: "error", error: error instanceof Error ? error.message : "Invalid connection settings", abortController: null });
      return;
    }
    const tools = editingToolDefs(provider === "anthropic" ? "anthropic" : "openai");
    const { agentAutoConfirm: autoConfirm, agentDryRun: dryRun, agentFrameImages } = useSettingsStore.getState();

    // A draft can wait while the user edits elsewhere. Recheck it before asking
    // and after approval, before sending another prompt or any frame images.
    const checkDraft = () => {
      host.assertCurrentProject();
      if (!sameConnection()) throw new Error(translateNow("The AI connection changed. Check the model and send your edit again."));
      const settings = useSettingsStore.getState();
      if (settings.agentFrameImages !== agentFrameImages || settings.agentAutoConfirm !== autoConfirm || settings.agentDryRun !== dryRun) {
        throw new Error(translateNow("AI settings changed. Review your settings and send the edit again."));
      }
    };
    const reviewSteps = async (review: StepReview) => {
      if (controller.signal.aborted || activeSeq !== seq) return false;
      checkDraft();
      const approved = await new Promise<boolean>((resolve) => {
        set({
          status: "awaiting_confirm",
          pendingConfirm: { kind: "steps", review, resolve: decision => resolve(decision === "continue") },
        });
      });
      if (!approved || controller.signal.aborted || activeSeq !== seq) return false;
      checkDraft();
      return true;
    };

    // The chat panel may be closed while the assistant waits. A project can
    // also reopen with the same ID but a different executor and undo history.
    const unsubscribe = useProjectStore.subscribe(
      state => state.hasOpenProject && state.project.id === currentProjectId && state.actionExecutor === executor,
      current => {
        if (!current && activeSeq === seq) get().stop();
      },
    );
    let result;
    try { result = await runExclusive(() =>
      runTurn({
        host,
        llm,
        tools,
        system: agentFrameImages === false
          ? EDITING_SYSTEM + " Images are disabled. Use numerical inspection results and never claim to see the frames."
          : EDITING_SYSTEM,
        messages: get().conversation,
        execute: executeEditingTool,
        readOnly: editingToolReadOnly,
        atomic: true,
        signal: controller.signal,
        dryRun,
        // Auto-approval only covers editing tools. Extra model steps always
        // require a separate decision and keep the original tool-call ceiling.
        limits: { maxSteps: 48 },
        stepReview: { interval: 12, confirm: reviewSteps },
        confirmGate: autoConfirm
          ? () => "approve_for_turn"
          : (call) =>
              new Promise<ConfirmDecision>((resolve) => {
                if (controller.signal.aborted) { resolve("reject"); return; }
                set({ status: "awaiting_confirm", pendingConfirm: { kind: "tool", call, resolve } });
              }),
        onEvent,
        turnLabel: "AI edit",
      }),
    );
    } catch (error) {
      if (activeSeq !== seq) return;
      updateAssistant(m => ({ ...m, editState: "discarded" }));
      set({ status: controller.signal.aborted ? "idle" : "error", error: controller.signal.aborted ? null : error instanceof Error ? error.message : "The AI turn failed.", abortController: null, pendingConfirm: null, conversation: [] });
      saveConversationSnapshot(get()); return;
    } finally {
      unsubscribe();
    }

    // A reset() (or a newer turn) during the run supersedes this completion.
    if (activeSeq !== seq) return;
    const wasAborted = controller.signal.aborted;
    const stopNotice =
      result.stoppedReason === "max_steps"
        ? `I stopped after reaching this turn's step limit. ${CONTINUE_NOTICE_PHRASE} if more work is needed.`
        : result.stoppedReason === "max_tool_calls"
          ? `I stopped after reaching this turn's tool-call limit. ${CONTINUE_NOTICE_PHRASE} if more work is needed.`
          : result.stoppedReason === "budget"
            ? `The model stopped at its response or token limit. ${CONTINUE_NOTICE_PHRASE}, or increase the model's output limit.`
            : undefined;
    const committedCheckpoint = result.committed && host.committed ? aiUndoCheckpoint(useProjectStore.getState()) : null;
    set((state) => ({
      messages: state.messages.map((message) => {
        if (message.id !== assistantId) return message;
        const finalText = wasAborted ? "Cancelled. Pending edits were discarded." : !result.committed ? "The turn failed. No edits were applied." : result.text || message.text;
        const emptyNotice =
          !finalText && result.stoppedReason === "end_turn"
            ? message.toolCalls.length > 0
              ? "The edits finished, but the model did not provide a written summary."
              : "The model returned an empty response. Try again or choose another model."
            : undefined;
        return {
          ...message,
          text: finalText,
          editState: !result.committed ? "discarded" : dryRun ? "preview" : undefined,
          notice: stopNotice ?? emptyNotice,
          ...(result.committed && host.committed && Number.isFinite(beforeDuration) && Number.isFinite(useProjectStore.getState().project.timeline?.duration)
            ? { editSummary: { beforeDuration, afterDuration: useProjectStore.getState().project.timeline.duration,
                ...(committedCheckpoint?.actionId && currentProjectId ? { checkpoint: { projectId: currentProjectId, actionId: committedCheckpoint.actionId, undoSize: committedCheckpoint.size } } : {}) } } : {}),
          toolCalls: message.toolCalls.map((tc) => !result.committed && tc.status === "retrying" ? { ...tc, status: "error" } : tc),
        };
      }),
      conversation: result.committed ? withoutFrameImages(result.messages) : [],
      status: wasAborted
        ? "idle"
        : result.stoppedReason === "error"
          ? "error"
          : "idle",
      lastTurnCommitted: result.committed && host.committed,
      lastTurnUndoSize: result.committed && host.committed ? undoStackSize() : null,
      lastTurnActionId: result.committed && host.committed ? useProjectStore.getState().actionExecutor.getHistory().peekUndo?.()?.action.id ?? null : null,
      abortController: null,
      pendingConfirm: null,
      usage: {
        inputTokens: state.usage.inputTokens + result.usage.inputTokens,
        outputTokens: state.usage.outputTokens + result.usage.outputTokens,
      },
      error: wasAborted
        ? null
        : result.stoppedReason === "error"
          ? (state.error ?? "The AI turn failed.")
          : state.error,
    }));
    saveConversationSnapshot(get());
  },

  resolveConfirm: (decision) => {
    const pending = get().pendingConfirm;
    if (!pending) return;
    if (pending.kind === "steps") {
      if (decision !== "continue") return;
      pending.resolve(decision);
    } else {
      if (decision === "continue") return;
      pending.resolve(decision);
    }
    set({ pendingConfirm: null, status: "running" });
  },

  stop: () => {
    const { abortController, pendingConfirm } = get();
    pendingConfirm?.resolve("reject");
    abortController?.abort();
    set({ pendingConfirm: null });
  },

  undoLastTurn: async () => {
    if (!get().lastTurnCommitted) return;
    // If the project's undo stack moved since the turn committed, a later edit
    // is on top — undoing it would hit the wrong action, so just drop the
    // affordance rather than clobber the user's edit.
    const checkpoint = get().lastTurnUndoSize;
    const actionId = get().lastTurnActionId;
    if (checkpoint !== null && undoStackSize() !== checkpoint || actionId !== null && useProjectStore.getState().actionExecutor.getHistory().peekUndo?.()?.action.id !== actionId) {
      set({ lastTurnCommitted: false, lastTurnUndoSize: null });
      return;
    }
    const result = await useProjectStore.getState().undo();
    if (!result.success) {
      set({ error: result.error?.message ?? "The AI edit could not be undone. Try again." });
      return;
    }
    set(state => ({ lastTurnCommitted: false, lastTurnUndoSize: null,
      messages: result.success ? state.messages.map((message, index) =>
        index === state.messages.length - 1 && message.editSummary ? { ...message, editSummary: { ...message.editSummary, undone: true } } : message) : state.messages,
    }));
    saveConversationSnapshot(get());
  },

  syncHistory: () => {
    const state = get();
    const project = useProjectStore.getState();
    const tracked = state.messages.filter(message => message.editSummary?.checkpoint?.projectId === project.project.id);
    if (!tracked.length) return;
    const history = project.actionExecutor.getHistory();
    const applied = new Set(history.getHistoryEntries().map(entry => entry.action.id));
    const undone = new Set(history.getRedoEntries().map(entry => entry.action.id));
    let changed = false;
    const messages = state.messages.map(message => {
      const checkpoint = message.editSummary?.checkpoint;
      if (!checkpoint || checkpoint.projectId !== project.project.id) return message;
      const isUndone = undone.has(checkpoint.actionId) ? true : applied.has(checkpoint.actionId) ? false : undefined;
      // Cleared/expired journals cannot establish the state of a saved turn.
      if (isUndone === undefined || isUndone === Boolean(message.editSummary?.undone)) return message;
      changed = true;
      return { ...message, editSummary: { ...message.editSummary!, undone: isUndone } };
    });
    const latest = messages.at(-1)?.editSummary?.checkpoint;
    const knownLatest = latest?.projectId === project.project.id && (applied.has(latest.actionId) || undone.has(latest.actionId));
    const updateLatest = knownLatest && state.status !== "running" && state.status !== "awaiting_confirm";
    const committed = updateLatest ? applied.has(latest.actionId) : state.lastTurnCommitted;
    const undoSize = updateLatest ? latest.undoSize : state.lastTurnUndoSize;
    const actionId = updateLatest ? latest.actionId : state.lastTurnActionId;
    if (changed || committed !== state.lastTurnCommitted || undoSize !== state.lastTurnUndoSize || actionId !== state.lastTurnActionId) {
      set({ messages: changed ? messages : state.messages, lastTurnCommitted: committed, lastTurnUndoSize: undoSize, lastTurnActionId: actionId });
      if (changed) saveConversationSnapshot(get());
    }
  },

  clearError: () => set({ error: null }),

  setProjectContext: (projectId: string | null) => {
    const state = get();
    if (state.projectId === projectId) return;
    if (state.projectId !== null && (state.messages.length > 0 || state.conversation.length > 0)) {
      saveConversationSnapshot(state);
    }
    state.pendingConfirm?.resolve("reject");
    state.abortController?.abort();
    activeSeq++;
    set({
      messages: [],
      conversation: [],
      status: "idle",
      preparing: undefined,
      pendingConfirm: null,
      error: null,
      abortController: null,
      lastTurnCommitted: false,
      lastTurnUndoSize: null, lastTurnActionId: null,
      usage: { inputTokens: 0, outputTokens: 0 },
      projectId,
      currentConversationId: null,
      conversationStartedAt: null,
    });
  },

  newChat: () => {
    const state = get();
    if (state.status === "running" || state.status === "awaiting_confirm") return;
    saveConversationSnapshot(state);
    activeSeq++;
    set({
      messages: [],
      conversation: [],
      status: "idle",
      preparing: undefined,
      pendingConfirm: null,
      error: null,
      abortController: null,
      lastTurnCommitted: false,
      lastTurnUndoSize: null, lastTurnActionId: null,
      usage: { inputTokens: 0, outputTokens: 0 },
      currentConversationId: null,
      conversationStartedAt: null,
    });
  },

  openConversation: (conversationId: string) => {
    const state = get();
    if (state.status === "running" || state.status === "awaiting_confirm") return;
    const saved = useChatHistoryStore
      .getState()
      .conversations.find((item) => item.id === conversationId);
    if (!saved || (state.projectId && saved.projectId !== state.projectId)) return;
    if (state.currentConversationId !== conversationId) {
      saveConversationSnapshot(state);
    }
    activeSeq++;
    set({
      messages: saved.messages,
      conversation: conversationFromMessages(saved.messages),
      status: "idle",
      preparing: undefined,
      pendingConfirm: null,
      error: saved.error ?? null,
      abortController: null,
      lastTurnCommitted: false,
      lastTurnUndoSize: null, lastTurnActionId: null,
      usage: saved.usage,
      projectId: saved.projectId,
      currentConversationId: saved.id,
      conversationStartedAt: saved.createdAt,
    });
    get().syncHistory();
  },

  deleteConversation: (conversationId: string) => {
    useChatHistoryStore.getState().deleteConversation(conversationId);
    if (get().currentConversationId !== conversationId) return;
    get().stop();
    activeSeq++;
    set({
      messages: [],
      conversation: [],
      status: "idle",
      preparing: undefined,
      pendingConfirm: null,
      error: null,
      abortController: null,
      lastTurnCommitted: false,
      lastTurnUndoSize: null, lastTurnActionId: null,
      usage: { inputTokens: 0, outputTokens: 0 },
      currentConversationId: null,
      conversationStartedAt: null,
    });
  },

  reset: () => {
    get().pendingConfirm?.resolve("reject");
    get().abortController?.abort();
    // Supersede any in-flight turn so its completion can't write back.
    activeSeq++;
    set({
      messages: [],
      conversation: [],
      status: "idle",
      preparing: undefined,
      pendingConfirm: null,
      error: null,
      abortController: null,
      lastTurnCommitted: false,
      lastTurnUndoSize: null, lastTurnActionId: null,
      usage: { inputTokens: 0, outputTokens: 0 },
      projectId: null,
      currentConversationId: null,
      conversationStartedAt: null,
    });
  },
}));
