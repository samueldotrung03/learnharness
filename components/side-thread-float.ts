/** Native Side Question placement beside the exact transcript/composer anchor. */
import { computeMenuPlacement } from "./menu-shell";
import { clampDragged, fitFloatingHeight, FLOATING_WINDOW_EDGE as EDGE, FLOATING_WINDOW_MIN_HEIGHT as MIN_HEIGHT, FLOATING_WINDOW_WIDTH as WIDTH, type FloatingPlacement, type FloatingViewport } from "./floating-window-geometry";

type Rect = { left: number; right: number; top: number; bottom: number };
const GAP = 8;
const CAP_VH = 0.6;
/** Below this the side editor is unusable, so the box may cross the chat's edge. */
const NARROWEST = 280;

type Area = { left: number; right: number };

/** The normal width, or what fits between the edges of a narrower chat. */
export function sideThreadWidth(area?: Area): number {
	if (!area || area.right <= area.left) return WIDTH;
	return Math.min(WIDTH, Math.max(NARROWEST, area.right - area.left - 2 * EDGE));
}

function clearTrafficLights(placement: FloatingPlacement, contentHeight: number, viewport: FloatingViewport): FloatingPlacement {
	if (!viewport.trafficLights) return placement;
	const { style } = placement;
	const maxHeight = fitFloatingHeight(placement.maxHeight, style.width, viewport);
	const height = Math.min(Math.max(0, contentHeight), maxHeight);
	const top = style.top ?? viewport.height - (style.bottom ?? 0) - height;
	const at = clampDragged({ x: style.left, y: top }, { width: style.width, height }, viewport);
	if (at.x === style.left && at.y === top) return { style, maxHeight };
	return { style: { left: at.x, top: at.y, width: style.width }, maxHeight: Math.min(maxHeight, viewport.height - at.y - EDGE) };
}

export function placeSideThread({ kind, rect, viewport, contentHeight, area }: {
	kind: "composer" | "dock" | "rect";
	rect: Rect;
	viewport: FloatingViewport;
	contentHeight: number;
	/** The chat's edges; they apply only to an anchor inside the chat. */
	area?: Area;
}): FloatingPlacement {
	if (kind === "composer" || kind === "dock") {
		const cap = CAP_VH * viewport.height;
		const above = rect.top - GAP - EDGE;
		// An expanded dock can take nearly the whole session height. Overlap
		// it only as much as needed to leave usable room for the side editor.
		const minimum = Math.min(MIN_HEIGHT, cap, Math.max(0, viewport.height - 2 * EDGE));
		const maxHeight = Math.min(cap, kind === "dock" ? Math.max(above, minimum) : above);
		const bottom = viewport.height - rect.top + GAP;
		return clearTrafficLights({
			style: { left: rect.left, width: rect.right - rect.left, bottom: kind === "dock" ? Math.min(bottom, viewport.height - EDGE - maxHeight) : bottom },
			maxHeight,
		}, contentHeight, viewport);
	}
	const middle = (rect.left + rect.right) / 2;
	const chat = area && middle >= area.left && middle <= area.right ? area : undefined;
	const width = Math.min(sideThreadWidth(chat), viewport.width - 2 * EDGE);
	const placed = computeMenuPlacement(rect, viewport, contentHeight, "down", "right");
	const right = (placed.style.right as number | undefined) ?? 0;
	const rightEdge = Math.min(viewport.width, chat?.right ?? viewport.width) - EDGE;
	const left = Math.max(EDGE, Math.min(Math.max(viewport.width - right - width, (chat?.left ?? 0) + EDGE), rightEdge - width));
	return clearTrafficLights({
		style: {
			left,
			width,
			...(placed.side === "down" ? { top: placed.style.top as number } : { bottom: placed.style.bottom as number }),
		},
		maxHeight: placed.maxHeight,
	}, contentHeight, viewport);
}
