import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// Placeholder entry so `vite build` has something to bundle. Task 7 replaces
// it with the real App.
const root = document.getElementById('root');
if (root === null) {
  throw new Error('Exquisite Corpse: missing #root element in index.html');
}
createRoot(root).render(
  <StrictMode>
    <main>
      <h1>Exquisite Corpse</h1>
    </main>
  </StrictMode>,
);
