// The landing page's composer, on the app's own renderer (a copy of src/markdown.js).
import { markdownToText, renderEmailHtml } from './markdown.js';

const root = document.querySelector('.composer');
const source = root.querySelector('textarea');
const frame = root.querySelector('iframe');
const plain = root.querySelector('.plain');
const views = root.querySelector('.views');

function show(view) {
  root.dataset.view = view;
  for (const b of views.children) b.setAttribute('aria-pressed', String(b.dataset.view === view));
}
function render() {
  frame.srcdoc = renderEmailHtml(source.value);
  plain.textContent = markdownToText(source.value);
}

// Side by side there's no need for a Markdown tab; on a small screen it's one pane at a time.
const narrow = matchMedia('(max-width: 760px)');
const fit = () => {
  if (narrow.matches) show('write');
  else if (root.dataset.view === 'write') show('html');
};
narrow.addEventListener('change', fit);
views.addEventListener('click', (e) => e.target.dataset.view && show(e.target.dataset.view));

let timer;
source.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(render, 120);
});

root.classList.add('live');
views.hidden = false;
show(root.dataset.view);
fit();
// Browsers may restore edited text after a reload.
if (source.value !== source.defaultValue) render();
