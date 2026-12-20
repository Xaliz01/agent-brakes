import type {
  BrakesConfig,
  GuardEvaluation,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import {
  evaluateExplorationPost,
  evaluateExplorationPre,
} from "./exploration.js";
import {
  evaluateRepeatedWritesPost,
  evaluateRepeatedWritesPre,
} from "./repeatedWrites.js";
import {
  evaluateShellFailuresPost,
  evaluateShellFailuresPre,
} from "./shellFailures.js";
import { evaluateLargeOutputAndNoise } from "./largeOutput.js";
import { evaluateUnboundedReadPre } from "./unboundedRead.js";
import { evaluateVerboseShellPre } from "./verboseShell.js";
import {
  evaluateRepeatedToolCallsPre,
  trackToolCall,
} from "./repeatedToolCalls.js";
import {
  evaluateSessionBudgetPost,
  evaluateSessionBudgetPre,
} from "./sessionBudget.js";
import { evaluateContextGrowth } from "./contextGrowth.js";
import {
  evaluateTerminalPollingPost,
  evaluateTerminalPollingPre,
} from "./terminalPolling.js";
import { consumeSelfDeny, rememberHookDeny } from "./selfDeny.js";

function mergeResponses(
  responses: HookResponse[],
): HookResponse {
  let permission: HookResponse["permission"];
  let user_message: string | undefined;
  let agent_message: string | undefined;
  const contexts: string[] = [];

  for (const r of responses) {
    if (!r || Object.keys(r).length === 0) continue;
    if (r.permission === "deny") {
      permission = "deny";
      if (r.user_message) user_message = r.user_message;
      if (r.agent_message) agent_message = r.agent_message;
    } else if (r.permission && !permission) {
      permission = r.permission;
    }
    if (r.user_message && !user_message) user_message = r.user_message;
    if (r.agent_message && !agent_message) agent_message = r.agent_message;
    if (r.additional_context) contexts.push(r.additional_context);
  }

  if (permission === "deny") {
    return {
      permission: "deny",
      user_message: user_message ?? "Blocked by agent-brakes",
      agent_message: agent_message ?? user_message ?? "Blocked by agent-brakes",
    };
  }

  if (contexts.length > 0) {
    return { additional_context: contexts.join(" ") };
  }

  if (user_message) {
    return { user_message };
  }

  return {};
}

export interface GuardResult extends GuardEvaluation {
  outputChars?: number;
}

export interface EvaluateGuardsOptions {
  /**
   * Observe-only: still update state, measure outputChars, and collect
   * triggers for waste telemetry, but never emit deny/warn responses and
   * never record self-denies.
   */
  observeOnly?: boolean;
}

export function evaluateGuards(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
  projectRoot: string,
  options: EvaluateGuardsOptions = {},
): GuardResult {
  const event = payload.hook_event_name ?? "";
  const responses: HookResponse[] = [];
  const triggers: GuardTrigger[] = [];
  let outputChars: number | undefined;

  const collect = (result: {
    response: HookResponse;
    triggers: GuardTrigger[];
    outputChars?: number;
  }) => {
    responses.push(result.response);
    triggers.push(...result.triggers);
    if (typeof result.outputChars === "number") {
      outputChars = result.outputChars;
    }
  };

  if (event === "preToolUse") {
    collect(evaluateSessionBudgetPre(payload, state, config));
    // If already denying, still evaluate others for telemetry but deny wins
    collect(evaluateExplorationPre(payload, state, config, projectRoot));
    collect(evaluateUnboundedReadPre(payload, state, config, projectRoot));
    collect(evaluateVerboseShellPre(payload, state, config));
    collect(evaluateRepeatedWritesPre(payload, state, config));
    collect(evaluateShellFailuresPre(payload, state, config));
    collect(evaluateRepeatedToolCallsPre(payload, state, config));
    collect(evaluateTerminalPollingPre(payload, state, config));
  } else if (event === "postToolUse") {
    collect(evaluateSessionBudgetPost(payload, state, config));
    collect(evaluateExplorationPost(payload, state, config));
    collect(evaluateRepeatedWritesPost(payload, state, config));
    collect(evaluateShellFailuresPost(payload, state, config, false));
    collect(trackToolCall(payload, state, config));
    collect(evaluateTerminalPollingPost(payload, state, config));
    collect(evaluateLargeOutputAndNoise(payload, state, config));
  } else if (event === "postToolUseFailure") {
    // Our own preToolUse denials often arrive here — never count them as
    // real tool failures (that was cascading into a Shell lockout).
    if (consumeSelfDeny(state, payload)) {
      // Swallow: no shell streak, no repeat-window pollution
    } else {
      collect(evaluateSessionBudgetPost(payload, state, config));
      collect(evaluateShellFailuresPost(payload, state, config, true));
      collect(trackToolCall(payload, state, config));
    }
  } else if (event === "afterShellExecution") {
    const status = typeof payload.status === "string" ? payload.status : "";
    const successStatuses = new Set(["ok", "success", "0", "completed", ""]);
    const isFailed =
      Boolean(payload.error_message) ||
      (status !== "" &&
        !successStatuses.has(status.toLowerCase()) &&
        (/fail|error|non-?zero/i.test(status) ||
          (/^\d+$/.test(status) && status !== "0")));
    collect(evaluateShellFailuresPost(payload, state, config, isFailed));
    collect(evaluateLargeOutputAndNoise(payload, state, config));
  } else if (event === "preCompact") {
    collect(evaluateContextGrowth(payload, state, config));
  } else if (event === "stop") {
    // Token telemetry only; still refresh context peak
    collect(evaluateContextGrowth(payload, state, config));
  }

  if (triggers.length > 0 && !options.observeOnly) {
    state.guardTriggers.push(...triggers);
  }

  if (options.observeOnly) {
    return {
      response: {},
      triggers,
      state,
      outputChars,
    };
  }

  const response = mergeResponses(responses);

  // Remember denies so a subsequent postToolUseFailure is ignored
  if (event === "preToolUse" && response.permission === "deny") {
    rememberHookDeny(state, payload);
  }

  return {
    response,
    triggers,
    state,
    outputChars,
  };
}
