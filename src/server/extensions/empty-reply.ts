/**
 * "Keep going after an empty tag" (Settings › Hooks, `emptyReply`): a model sometimes writes a tool call as words —
 * `<tool_search></tool_search>`, `<bash> </bash>` — with a tag name that is a tool's. Nothing ran, and the reply would
 * stand as the answer with the work half done. The hook reads the final answer's text: a tag of a tool's name with
 * nothing inside it gets one follow-up that says so and asks for the call or the answer, instead of ending the turn.
 *
 * Once a turn, as the UI reminder does: the follow-up is a user message with `EMPTY_REPLY_PREFIX`, and a turn whose
 * transcript holds one gets no other. The prefix is one of the app's own follow-ups, so it does not start a turn.
 */
import type { Context } from "@earendil-works/chord/context";
import { type Cursor, defineExtension, GenerationTask, type HookApi, hook } from "@earendil-works/pi-durable";
import type { PocketHost } from "../host.ts";
import { type ClientEntry, projectEntry } from "../projection.ts";
import { EMPTY_REPLY_PREFIX, startsTurn } from "../ui-reminder.ts";

export { EMPTY_REPLY_PREFIX };

/** How many entries back a turn is read: enough for a long tool round, not the whole session. */
const TURN_ENTRIES = 400;

/** The turn's entries, oldest first: back to the message (or follow-up) that started it. */
async function turnEntries(api: HookApi, context: Context): Promise<ClientEntry[]> {
    const found: ClientEntry[] = [];
    let cursor: Cursor | undefined;

    while (found.length < TURN_ENTRIES) {
        const page = await api.entries({ order: "descending" }, 200, cursor, context);

        for (const record of page.items) {
            const entry = projectEntry(record);

            if (entry === undefined) {
                continue;
            }

            found.push(entry);

            if (startsTurn(entry)) {
                return found.reverse();
            }
        }

        if (page.next === undefined) {
            break;
        }

        cursor = page.next;
    }

    return found.reverse();
}

/**
 * The name of the tool an answer ends on, written as an empty tag: `<name>` and `</name>` (whitespace between) at the
 * very end of `text`, where `name` is one of `tools`. Undefined otherwise — a tag quoted mid-sentence is talk, not an
 * attempted call (`<span></span>` in an example is not a call, and a tool's tag named in a sentence is not one either).
 */
export function emptyToolTag(text: string, tools: ReadonlySet<string>): string | undefined {
    const match = /<([a-zA-Z_][\w-]*)\s*>\s*<\/\1\s*>\s*$/.exec(text);
    const name = match?.[1];

    return name !== undefined && tools.has(name) ? name : undefined;
}

/** The follow-up Pi gets: what it wrote, and what to do instead. */
export function emptyReplyText(tag: string): string {
    return `${EMPTY_REPLY_PREFIX}Your last message wrote <${tag}></${tag}> as text: a tag written in a message is not a tool call, so nothing ran. Make the call with the tool itself, or write your answer in words.`;
}

export default function createEmptyReply(host: PocketHost) {
    return defineExtension({
        name: "pocket-empty-reply",
        hooks: [
            hook(GenerationTask, {
                onYield: async (answer, api, context) => {
                    if (!host.hookOn("emptyReply")) {
                        return undefined;
                    }

                    const text = answer.content
                        .filter((part): part is { type: "text"; text: string } => part.type === "text")
                        .map((part) => part.text)
                        .join("\n");

                    if (text.trim() === "") {
                        return undefined;
                    }

                    // HookApi omits agent; the generation's runtime supplies it, as `plan.ts` reads it in a tool hook.
                    const runtime = api as typeof api & Partial<{ agent: (context: Context) => Promise<{ tools?: { name: string }[]; callable?: { name: string }[] }> }>;
                    const agent = await runtime.agent?.(context);
                    const names = new Set([...(agent?.tools ?? []), ...(agent?.callable ?? [])].map((tool) => tool.name));
                    // Pi Durable's tool search is an extension's tool of its own: not in the agent's list here.
                    names.add("tool_search");
                    const tag = emptyToolTag(text, names);

                    if (tag === undefined) {
                        return undefined;
                    }

                    // Once a turn: the transcript holds the follow-up once sent (`turnEntries`), a restart included.
                    const entries = await turnEntries(api, context);

                    if (entries.some((entry) => entry.kind === "user" && entry.text.startsWith(EMPTY_REPLY_PREFIX))) {
                        return undefined;
                    }

                    return { kind: "continue" as const, continue: emptyReplyText(tag) };
                },
            }),
        ],
    });
}
