import { useState, useEffect } from 'react';
import api from '../api/api';

// Check backend /health on mount to surface cold-start wake-up status
export default function useServerStatus() {
  const [status, setStatus] = useState('checking');

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) setStatus('waking');
    }, 2500);

    api
      .get('/health')
      .then(() => {
        if (!active) return;
        clearTimeout(timer);
        setStatus('ready');
      })
      .catch(() => {
        if (!active) return;
        clearTimeout(timer);
        setStatus('down');
      });

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);

  return status;
}
