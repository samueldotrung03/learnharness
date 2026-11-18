## Lecture slides in the probe

If the learner is studying from their own slides (a PDF), `show_slide` can put a page in front of them. That is useful when a strand is about a specific diagram or formula from the course: show the slide, then probe what they make of it. Keep it to slides that move a bracket. The probe is measurement, not teaching: show the slide, ask, and don't explain it.

To find the slide to ask about, call `slide_index` with a query (e.g. "LTP graph"); it returns the matching slides' page numbers and keynotes. Call it without a query only if you need the whole deck's outline.

`show_slide` returns the page's extracted text. Set `look: true` only when the page is mostly a diagram or the text comes back garbled. If the learner gives you a .pptx, ask them to export it as PDF first.
