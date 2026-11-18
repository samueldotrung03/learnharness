"use client";

import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { slideImageUrl, type CurrentSlide } from "@/src/core";

/** The window event a slide card fires to focus a slide in the panel
 *  (chat.tsx listens, opens the panel, and passes the focus down). */
export const SLIDE_FOCUS_EVENT = "lh:slide-focus";

/** One slide position: which PDF, its size, which page. */
export interface SlideFocusDetail {
	path: string;
	fileName: string;
	pageCount: number;
	page: number;
}

/**
 * THE SLIDE PANEL: the lesson's current slide, kept in view beside the
 * transcript while the teaching scrolls on. It follows the latest
 * show_slide call (`current`); the learner can step to neighbouring
 * slides with the arrows (`focus`) — those are plain image fetches from
 * the slide route, no model call — and jump back to the lesson's slide.
 *
 * Wide screens only (lg+): on narrow windows the inline slide cards carry
 * the slides alone. chat.tsx owns open/close and the focus state.
 */
export function SlidePanel({
	chatId,
	current,
	focus,
	onFocus,
	onClose,
}: {
	chatId: string;
	current: CurrentSlide;
	/** The slide the learner browsed to, or null = follow the lesson. */
	focus: SlideFocusDetail | null;
	onFocus: (next: SlideFocusDetail | null) => void;
	onClose: () => void;
}) {
	const shown: SlideFocusDetail = focus ?? {
		path: current.path,
		fileName: current.fileName,
		pageCount: current.pageCount,
		page: current.page,
	};
	const onLessonSlide = shown.path === current.path && shown.page === current.page;
	const step = (delta: number) => {
		const page = Math.min(shown.pageCount, Math.max(1, shown.page + delta));
		if (page === shown.page) return;
		const next = { ...shown, page };
		onFocus(next.path === current.path && next.page === current.page ? null : next);
	};
	return (
		<aside
			aria-label="Lecture slides"
			data-testid="slide-panel"
			className="hidden h-full w-[min(42vw,640px)] shrink-0 flex-col border-l border-border bg-background lg:flex"
		>
			<div className="flex items-center gap-2 border-b border-border px-3 py-2">
				<div className="min-w-0 flex-1 truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Slides · {shown.fileName}
				</div>
				<button
					type="button"
					aria-label="Close slide panel"
					title="Close slide panel"
					onClick={onClose}
					data-testid="slide-panel-close"
					className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>
			<div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-3">
				{/* Same-origin API image, cached server-side (see slide-card.tsx). */}
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img
					key={`${shown.path}#${shown.page}`}
					src={slideImageUrl(chatId, shown.path, shown.page)}
					alt={`Slide ${shown.page} of ${shown.fileName}`}
					className="block h-auto max-h-full w-full rounded-lg border border-border bg-white object-contain"
					data-testid="slide-panel-image"
				/>
			</div>
			{current.note && onLessonSlide && (
				<p className="px-3 pb-2 text-sm text-muted-foreground" data-testid="slide-panel-note">{current.note}</p>
			)}
			<div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
				<button
					type="button"
					aria-label="Previous slide"
					onClick={() => step(-1)}
					disabled={shown.page <= 1}
					data-testid="slide-prev"
					className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
				>
					<ChevronLeftIcon className="size-4" />
				</button>
				<div className="flex items-center gap-2 text-xs text-muted-foreground">
					<span data-testid="slide-position">
						Slide {shown.page} of {shown.pageCount}
					</span>
					{!onLessonSlide && (
						<button
							type="button"
							onClick={() => onFocus(null)}
							data-testid="slide-back-to-lesson"
							className="rounded-full border border-border/80 px-2 py-0.5 font-medium uppercase tracking-wide hover:border-border hover:text-foreground"
						>
							Back to lesson slide
						</button>
					)}
				</div>
				<button
					type="button"
					aria-label="Next slide"
					onClick={() => step(1)}
					disabled={shown.page >= shown.pageCount}
					data-testid="slide-next"
					className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
				>
					<ChevronRightIcon className="size-4" />
				</button>
			</div>
		</aside>
	);
}
