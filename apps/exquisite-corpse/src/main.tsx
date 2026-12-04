// Entry point (design.md, "src/main.tsx"). The PWA register script is injected by vite-plugin-pwa.
import '@revenant/kit/spirit-meter.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('Exquisite Corpse: missing #root element in index.html');
}
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
