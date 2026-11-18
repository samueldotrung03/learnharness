"use client";

import { useContext } from "react";
import { PanelRightIcon } from "lucide-react";
import { ChatActionsContext } from "@/components/chat";
import { SLIDE_FOCUS_EVENT, type SlideFocusDetail } from "@/components/slide-panel";
import { isSlideShowDetails, slideImageUrl, type ArtifactPartProps } from "@/src/core";

/**
 * The inline slide card (show_slide): the learner's own lecture slide,
 * as the real image, in the flow of the lesson. Caption row below it —
 * "Slide 14 · lecture3.pdf" plus the agent's optional note — and a button
 * that opens the same slide in the side panel, where he can browse its
 * neighbours. Errored calls render nothing (the agent saw the error and
 * corrects itself); the panel follows the latest successful call.
 */

export function SlideCard({ part }: ArtifactPartProps) {
	const actions = useContext(ChatActionsContext);
	if (part.state !== "output-available" || !isSlideShowDetails(part.output)) return null;
	const slide = part.output;
	const chatId = actions?.chatId;
	if (!chatId) return null;
	const focus = (page: number) => {
		const detail: SlideFocusDetail = { path: slide.path, fileName: slide.fileName, pageCount: slide.pageCount, page };
		window.dispatchEvent(new CustomEvent(SLIDE_FOCUS_EVENT, { detail }));
	};
	return (
		<div className="my-4 flex flex-col gap-4" data-testid="slide-card">
			{slide.pages.map((page) => (
				<figure key={page} className="m-0">
					{/* A same-origin API image (rendered on demand, cached server-side):
					    next/image's optimizer adds nothing here. */}
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img
						src={slideImageUrl(chatId, slide.path, page)}
						alt={`Slide ${page} of ${slide.fileName}`}
						loading="lazy"
						className="block h-auto w-full rounded-lg border border-border bg-white"
						data-testid="slide-image"
					/>
					<figcaption className="mt-2 flex items-start justify-between gap-2">
						<div className="min-w-0">
							<div className="truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">
								Slide {page} · {slide.fileName}
							</div>
							{slide.note && <p className="mt-1 text-sm text-muted-foreground">{slide.note}</p>}
						</div>
						<button
							type="button"
							aria-label={`Open slide ${page} in the slide panel`}
							title="Open in slide panel"
							onClick={() => focus(page)}
							data-testid="slide-open-panel"
							className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<PanelRightIcon className="size-3.5" />
						</button>
					</figcaption>
				</figure>
			))}
		</div>
	);
}
