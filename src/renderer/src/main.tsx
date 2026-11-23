import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { addPaths, store } from './state/store';
import './styles.css';

// End-to-end tests can't synthesise real OS drag-and-drop; main sets #e2e only when ALCHEMIZER_E2E=1.
if (location.hash === '#e2e') Object.assign(window, { __ucTest: { addPaths, store } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
