import type { Agent } from "@atproto/api";

/** A restored session's agent, with the account's DID. */
export type AuthedAgent = Agent & { did: string };

/** Whether `agent` is a signed-in agent with its DID (narrows the type). */
export function hasDid(agent: Agent | null | undefined): agent is AuthedAgent {
  return !!agent?.did;
}
