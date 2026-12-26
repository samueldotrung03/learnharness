import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { SideThreadPopover } from "../components/side-thread.tsx";
import { installModalDom } from "./modal-dom.ts";

type Rect = { left: number; right: number; top: number; bottom: number };
const domRect = ({ left, right, top, bottom }: Rect) => ({ left, right, top, bottom, x: left, y: top, width: right - left, height: bottom - top });

/** Mounts the real box beside a chat whose edges the test controls; linkedom has no layout. */
async function withSideBox(run: (box: HTMLElement, setChatRight: (right: number) => void, pull: (handle: string, x: number, y: number) => Promise<void>) => Promise<void>) {
	const dom = parseHTML('<!doctype html><html><body><main id="root"></main></body></html>') as unknown as Window & typeof globalThis;
	const { document } = dom;
	Object.assign(dom, { innerWidth: 1024, innerHeight: 860, getComputedStyle: () => ({ getPropertyValue: () => "" }),
		requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
	const globals: Record<string, unknown> = { window: dom, document, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
		MutationObserver: class { observe() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
	const restoreModalDom = installModalDom(dom as never);
	const chat = { left: 288, right: 594, top: 60, bottom: 860 };
	Object.defineProperty(dom.HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value(this: HTMLElement) {
		if (this.hasAttribute("data-chat")) return domRect(chat);
		if (this.hasAttribute("data-anchor")) return domRect({ left: chat.right - 26, right: chat.right - 2, top: 300, bottom: 324 });
		const pixels = (value: string) => Number.parseFloat(value) || 0;
		const left = pixels(this.style.left), top = pixels(this.style.top), width = pixels(this.style.width);
		return domRect({ left, right: left + width, top, bottom: top + 200 });
	} });
	Object.assign(dom.HTMLElement.prototype, { setPointerCapture() {} });
	const root = createRoot(document.querySelector("#root")!);
	try {
		const anchor = document.createElement("button");
		anchor.setAttribute("data-anchor", "");
		document.body.append(anchor);
		await act(async () => root.render(<div><div data-chat="" />
			<SideThreadPopover state={{ threadId: "side", segmentId: "segment", messages: [], answering: false, streamText: "", mode: "popover", anchor: { kind: "element", element: anchor } }}
				chatId="chat" composer={() => null} onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}} /></div>));
		const box = document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		const pull = async (handle: string, x: number, y: number) => {
			const target = document.querySelector<HTMLElement>(`[data-testid="${handle}"]`)!;
			const fire = (type: string, clientX: number, clientY: number) => act(async () => {
				target.dispatchEvent(Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, button: 0, clientX, clientY }));
			});
			await fire("pointerdown", 0, 0); await fire("pointermove", x, y); await fire("pointerup", x, y);
		};
		await run(box, right => { chat.right = right; }, pull);
	} finally {
		await act(async () => root.unmount());
		restoreModalDom();
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}

it("opens inside a narrow chat and keeps that width while it is resized", () => withSideBox(async (box, _setChatRight, pull) => {
	assert.equal(box.style.left, "296px");
	assert.equal(box.style.width, "290px");
	await pull("side-thread-resize", 0, 40);
	assert.equal(box.style.width, "290px");
	assert.equal(box.style.height, "240px");
}));

it("does not jump wider when it is pulled after the agents column closes", () => withSideBox(async (box, setChatRight, pull) => {
	await pull("side-thread-resize", 0, 40);
	setChatRight(1024);
	await pull("side-thread-resize", 0, 20);
	assert.equal(box.style.width, "290px");
}));
