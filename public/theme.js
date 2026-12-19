// Applies the theme picked in the sidebar. A separate file, loaded before the page is drawn, so that the
// other theme doesn't flash first. Without a pick, app.css follows the system.
const picked = localStorage.getItem('theme');
if (picked === 'light' || picked === 'dark') document.documentElement.dataset.theme = picked;
