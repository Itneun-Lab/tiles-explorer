// Converts large Markdown (and the fenced code the text viewer sends) off the page's main thread.
// marked + highlight.js took ~5 s for a 4 MB file there, freezing the whole window meanwhile.
import { renderMarkdownHtml } from "./markdownRender";

self.onmessage = (event: MessageEvent<string>) => {
  self.postMessage(renderMarkdownHtml(event.data));
};
