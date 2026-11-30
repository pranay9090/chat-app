import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './styles/modals.css';
import App from './App.jsx';
import { getStoredTheme, applyTheme } from './utils/themeHelpers';

// Apply stored or system theme immediately before initial render
applyTheme(getStoredTheme());

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);
