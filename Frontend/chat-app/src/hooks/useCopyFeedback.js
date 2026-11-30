import { useState, useRef, useEffect } from 'react';

// Clipboard copy helper with timed check-mark reset
export const useCopyFeedback = (durationMs = 1500) => {
  const [copiedField, setCopiedField] = useState('');
  const timerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = (field, value) => {
    if (!value) return;
    navigator.clipboard?.writeText(value);
    setCopiedField(field);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedField(''), durationMs);
  };

  return { copiedField, handleCopy };
};
