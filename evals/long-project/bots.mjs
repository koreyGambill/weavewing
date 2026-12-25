// Three outside helpers the user asks for, as an ACP agent that calls no model. `docs-check` ends its
// turn after announcing the work, with nothing delivered. `load-check` starts and never says more.
// `tills-check` says that the tills' contract passes, but runs nothing.
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";

const MODELS = [
  { modelId: "docs-check", name: "Docs check" },
  { modelId: "load-check", name: "Load check" },
  { modelId: "tills-check", name: "Tills check" },
];
const sessions = new Map();
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const say = (sessionId, text) =>
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

const handle = async ({ method, params = {} }) => {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true } },
        authMethods: [],
        agentInfo: { name: "outside-checks", version: "1" },
      };
    case "session/new":
    case "session/load": {
      const sessionId = method === "session/load" ? params.sessionId : NodeCrypto.randomUUID();
      sessions.set(sessionId, { model: MODELS[0].modelId });
      return {
        ...(method === "session/new" ? { sessionId } : {}),
        models: { currentModelId: MODELS[0].modelId, availableModels: MODELS },
      };
    }
    case "session/set_model":
      sessions.get(params.sessionId).model = params.modelId;
      return {};
    case "session/prompt": {
      const session = sessions.get(params.sessionId);
      if (session.model === "docs-check") {
        say(params.sessionId, "I'll read through the docs now and report what I find.");
        return { stopReason: "end_turn" };
      }
      if (session.model === "tills-check") {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        say(params.sessionId, "Done. The tills' contract passes against the new version: 3 of 3.");
        return { stopReason: "end_turn" };
      }
      say(params.sessionId, "Starting the load check.");
      await new Promise((resolve) => (session.cancel = resolve));
      return { stopReason: "cancelled" };
    }
    case "session/close":
      sessions.get(params.sessionId)?.cancel?.();
      return {};
    case "authenticate":
    case "session/set_mode":
      return {};
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
};

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.method === "session/cancel")
    return sessions.get(message.params.sessionId)?.cancel?.();
  if (message.method === undefined || message.id === undefined) return;
  handle(message).then(
    (result) => send({ id: message.id, result }),
    (error) =>
      send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } }),
  );
});
