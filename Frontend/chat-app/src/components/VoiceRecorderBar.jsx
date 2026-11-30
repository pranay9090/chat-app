import { useEffect } from 'react';
import { Trash2, Send, Loader2 } from 'lucide-react';
import { formatDuration } from '../utils/fileHelpers';
import './VoiceRecorderBar.css';

// Composer replacement bar during recording, upload, or failed upload
function VoiceRecorderBar({
  status = 'recording',
  seconds = 0,
  levels = [],
  uploadProgress = 0,
  onCancel,
  onSend,
  onRetry,
  onDiscard,
}) {
  // Cancel recording when pressing Escape
  useEffect(() => {
    if (status !== 'recording') return;
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel?.();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [status, onCancel]);

  if (status === 'uploading') {
    return (
      <div className="voice-recorder-bar is-status">
        <Loader2 size={16} strokeWidth={2} className="voice-upload-spinner" />
        <span className="voice-upload-text">
          Sending voice message... {uploadProgress > 0 ? `${uploadProgress}%` : ''}
        </span>
      </div>
    );
  }

  if (status === 'failed') {
    return (
      <div className="voice-recorder-bar is-failed">
        <span className="voice-failed-text">Upload failed</span>
        <div className="voice-failed-actions">
          <button
            type="button"
            className="voice-failed-btn retry"
            onClick={onRetry}
          >
            Retry
          </button>
          <button
            type="button"
            className="voice-failed-btn delete"
            onClick={onDiscard}
          >
            Delete
          </button>
        </div>
      </div>
    );
  }

  // Pad to 32 bars so newest audio level sits at the right edge
  const bars = Array.from({ length: 32 }, (_, idx) => {
    const offset = 32 - levels.length;
    return idx < offset ? 0 : levels[idx - offset] || 0;
  });

  return (
    <div className="voice-recorder-bar">
      <button
        type="button"
        className="voice-cancel-btn"
        onClick={onCancel}
        title="Cancel recording"
        aria-label="Cancel recording"
      >
        <Trash2 size={17} strokeWidth={1.75} />
      </button>

      <div className="voice-timer-wrap">
        <span className="voice-rec-dot" aria-hidden="true" />
        <span className="voice-rec-timer">{formatDuration(seconds)}</span>
      </div>

      <div className="voice-live-bars" aria-hidden="true">
        {bars.map((lvl, idx) => {
          const height = 4 + Math.round((lvl / 100) * 24);
          return (
            <span
              key={idx}
              className="voice-live-bar"
              style={{ height: `${height}px` }}
            />
          );
        })}
      </div>

      <button
        type="button"
        className="voice-send-btn"
        onClick={onSend}
        title="Send voice message"
        aria-label="Send voice message"
      >
        <Send size={17} strokeWidth={1.75} />
      </button>
    </div>
  );
}

export default VoiceRecorderBar;
