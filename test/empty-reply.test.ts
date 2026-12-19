// The hook "Keep going after an empty tool tag" (src/server/extensions/empty-reply.ts): an answer that writes a
// tool's name as an empty tag in its text (such as `<tool_search></tool_search>`) ran nothing; it gets one follow-up
// saying so and asking for the call itself or a written answer, instead of the turn ending there — once a turn, only
// for a tag that names a tool, and not when the hook is off.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { EMPTY_REPLY_PREFIX, emptyReplyText, emptyToolTag } from "../src/server/extensions/empty-reply.ts";

const TAGGED = "Let me check.\n\n<bash>\n</bash>\n\n<tool_search>\n</tool_search>";

const route: FauxResponseStep = (request) => {
    const asked = lastText(request as never).text;

    if (asked.endsWith("write a tag")) {
        return fauxAssistantMessage([fauxText(TAGGED)]);
    }

    if (asked.endsWith("write a span")) {
        return fauxAssistantMessage([fauxText("An example: <span></span> in HTML.")]);
    }

    return fauxAssistantMessage([fauxText(`done: ${asked.slice(0, 40)}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

after(async () => {
    await app?.close();
    cleanUp();
});

async function ask(text: string): Promise<{ texts: string[]; followUps: string[] }> {
    const id = await newSession(app);
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    const texts = await modelTexts(app, id);

    return {
        texts,
        followUps: texts.filter((each) => each.startsWith(`"${EMPTY_REPLY_PREFIX}`) || each.startsWith(`[{"type":"text","text":"${EMPTY_REPLY_PREFIX}`)),
    };
}

test("emptyToolTag finds a tool's name written as an empty tag at the end of the answer, and no other", () => {
    const tools = new Set(["bash", "tool_search"]);

    assert.equal(emptyToolTag(TAGGED, tools), "tool_search");
    assert.equal(emptyToolTag("see <tool_search>  </tool_search>", tools), "tool_search");
    assert.equal(emptyToolTag("An example: <span></span> in HTML.", tools), undefined);
    assert.equal(emptyToolTag("plain words", tools), undefined);
    // A tag quoted mid-sentence is talk, not an attempted call: the settings text names <tool_search></tool_search>.
    assert.equal(emptyToolTag("When Pi's answer writes <tool_search></tool_search>, nothing runs.", tools), undefined);
});

test("an answer that writes a tool's empty tag gets one follow-up, and Pi goes on", async () => {
    const { texts, followUps } = await ask("write a tag");

    assert.equal(followUps.length, 1, texts.join("\n"));
    assert.ok(followUps[0]!.includes(EMPTY_REPLY_PREFIX), followUps[0]!);
    assert.ok(followUps[0]!.includes("<tool_search></tool_search>"), followUps[0]!);
    assert.match(texts.at(-1)!, /done: \[via hook emptyReply\]/);
});

test("an answer with no tool tag, or with a tag that is not a tool's, ends the turn as before", async () => {
    const plain = await ask("plain answer");

    assert.deepEqual(plain.followUps, []);
    assert.match(plain.texts.at(-1)!, /done: plain answer/);

    const span = await ask("write a span");

    assert.deepEqual(span.followUps, []);
    assert.match(span.texts.at(-1)!, /An example: <span><\/span> in HTML\./);
});

test("with the hook off, nothing is sent", async () => {
    app.setHook(owner(app), "emptyReply", false);

    try {
        const off = await ask("write a tag");

        assert.deepEqual(off.followUps, []);
        assert.match(off.texts.at(-1)!, /Let me check\./);
    } finally {
        app.setHook(owner(app), "emptyReply", true);
    }
});

test("emptyReplyText names the tag and what to do", () => {
    assert.match(emptyReplyText("tool_search"), /^\[via hook emptyReply\] /);
    assert.match(emptyReplyText("tool_search"), /<tool_search><\/tool_search>/);
    assert.match(emptyReplyText("tool_search"), /Make the call with the tool itself, or write your answer in words\./);
});
