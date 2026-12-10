// Copy buttons on code blocks. Without JavaScript they stay hidden.
for (const button of document.querySelectorAll('.copy')) {
  const code = button.parentElement.querySelector('code');
  let timer;
  button.hidden = !navigator.clipboard;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Press Ctrl+C';
      getSelection().selectAllChildren(code);
    }
    clearTimeout(timer);
    timer = setTimeout(() => (button.textContent = 'Copy'), 1800);
  });
}
