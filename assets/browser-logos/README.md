# Browser logos

48×48 PNGs used by the Observer next to a slot's browser name (Chrome, Edge, Chromium, Brave).
Taken from each browser's own Windows install folder (`<version>\VisualElements\Logo.png`), transparent margins trimmed, resized to 48 px.

The Observer does not read these files at run time: the same images are embedded as data URIs in `src/watch/page.ts` (`LOGOS`), so they always show even if a browser is not installed. These copies are kept so the embedded images can be regenerated.

Logos are trademarks of their owners and are used only to label which browser a slot runs.
