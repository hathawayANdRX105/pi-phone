// The system's back as the page answers it (PP-663, web/back.js `systemBack`): Android's own WebView.goBack moved
// history without closing what the page showed, and the page mistook its own traversal for the person's.
//
// back.js is a singleton: it registers its listeners as it loads, and keeps its layers between calls. The fake page is
// therefore made once, and both scenarios are read off it in order.
import assert from "node:assert/strict";
import { test } from "node:test";

type HistEntry = { pocket?: { layers: number; back?: number } };

type BackModule = {
    addLayer: (close: () => void) => unknown;
    removeLayer: (layer: unknown) => void;
    canGoBack: () => boolean;
    systemBack: () => string;
};

/** A page with history of its own, and back.js loaded onto it: what Android's back asks. */
async function fakePage(): Promise<{ back: BackModule; index: () => number }> {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const state = { entries: [{ pocket: { layers: 0, back: 0 } }] as HistEntry[], index: 0 };

    const fire = (delta: number) => {
        state.index = Math.max(0, Math.min(state.entries.length - 1, state.index + delta));

        const event = { state: state.entries[state.index], hasUAVisualTransition: false };

        for (const listener of listeners.get("popstate") ?? []) {
            listener(event);
        }
    };

    const globals = globalThis as unknown as Record<string, unknown>;

    globals.addEventListener = (type: string, fn: (event: unknown) => void) => {
        const set = listeners.get(type) ?? new Set();

        set.add(fn);
        listeners.set(type, set);
    };
    globals.removeEventListener = (type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn);
    };
    globals.document = {
        baseURI: "http://127.0.0.1:8789/",
        documentElement: { dataset: {} },
        querySelector: () => null,
    };
    globals.location = { pathname: "/", search: "", hash: "", href: "http://127.0.0.1:8789/" };
    globals.history = {
        get state() {
            return state.entries[state.index];
        },
        pushState(entry: HistEntry) {
            state.entries.splice(state.index + 1);
            state.entries.push(entry);
            state.index = state.entries.length - 1;
        },
        replaceState(entry: HistEntry) {
            state.entries[state.index] = entry;
        },
        back: () => fire(-1),
        go: (delta: number) => fire(delta),
        get length() {
            return state.entries.length;
        },
    };

    const back = (await import(new URL("../web/back.js", import.meta.url).href)) as BackModule;

    return { back, index: () => state.index };
}

const page = fakePage();

test("back is the page's, and answers what it did (PP-663)", async () => {
    const { back, index } = await page;

    // Nothing open: the page has nowhere to go, and says so without moving history, so the shell takes the window back.
    assert.equal(back.canGoBack(), false);
    assert.equal(back.systemBack(), "none");
    assert.equal(index(), 0);

    // A sheet open: back closes it, answers back, and history goes down by the entry it stood for.
    let closed = 0;

    back.addLayer(() => {
        closed++;
    });

    // Its entry is written a moment later (`SETTLE_MS`).
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(index(), 1, "the sheet's entry is on history");

    const at = index();

    assert.equal(back.systemBack(), "back");
    assert.equal(closed, 1, "the sheet closed once");
    assert.equal(index(), at - 1, "history went down by the sheet's entry");
    assert.equal(back.canGoBack(), false, "nothing is left to go back to");
});
