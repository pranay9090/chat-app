import { useState, useEffect } from 'react';
import { X, Send } from 'lucide-react';
import { formatFileSize, getFileLabel, uploadAttachment } from '../utils/fileHelpers';
import './AttachmentPreviewModal.css';

// Preview selected photo/file, optionally add a caption, upload, and send
function AttachmentPreviewModal({ file, onSend, onClose, onNotify }) {
  const [caption, setCaption] = useState('');
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [previewUrl, setPreviewUrl] = useState('');

  const isImage = Boolean(file?.type?.startsWith('image/'));

  useEffect(() => {
    if (!file || !file.type?.startsWith('image/')) return;
    let active = true;
    // make a temporary link for the chosen image
    const url = URL.createObjectURL(file);
    Promise.resolve().then(() => {
      if (active) setPreviewUrl(url);
    });
    return () => {
      active = false;
      URL.revokeObjectURL(url);
      setPreviewUrl('');
    };
  }, [file]);

  // Close modal on Escape when not actively uploading
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !uploading) {
        onClose?.();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [uploading, onClose]);

  if (!file) return null;

  const { label, color } = getFileLabel(file.name);

  // Upload to Cloudinary and hand resulting metadata + caption to onSend
  const handleSend = async (e) => {
    e?.preventDefault();
    if (uploading) return;

    try {
      setUploading(true);
      setProgress(0);
      const attachment = await uploadAttachment(file, (pct) => setProgress(pct));
      await onSend(attachment, caption.trim());
      onClose?.();
    } catch (error) {
      onNotify?.(error.response?.data?.message || 'Failed to upload file');
      setUploading(false);
    }
  };

  return (
    <div
      className="attachment-preview-overlay"
      onClick={() => {
        if (!uploading) onClose?.();
      }}
    >
      <div
        className="attachment-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Send attachment"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="attachment-preview-header">
          <h3 className="attachment-preview-title">
            {isImage ? 'Send Photo' : 'Send File'}
          </h3>
          <button
            type="button"
            className="attachment-preview-close"
            onClick={onClose}
            disabled={uploading}
            aria-label="Close preview"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <div className="attachment-preview-body">
          {isImage ? (
            previewUrl ? (
              <img
                src={previewUrl}
                alt={file.name}
                className="attachment-preview-image"
              />
            ) : null
          ) : (
            <div className="attachment-preview-file-card">
              <div
                className="attachment-ext-badge"
                style={{ backgroundColor: color }}
              >
                {label}
              </div>
              <div className="attachment-file-meta">
                <span className="attachment-file-name">{file.name}</span>
                <span className="attachment-file-size">
                  {formatFileSize(file.size)}
                </span>
              </div>
            </div>
          )}

          {uploading && (
            <div className="attachment-upload-progress">
              <div className="attachment-progress-track">
                <div
                  className="attachment-progress-fill"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <span className="attachment-progress-text">
                Uploading {progress}%
              </span>
            </div>
          )}
        </div>

        <form className="attachment-preview-footer" onSubmit={handleSend}>
          <input
            type="text"
            className="attachment-caption-input"
            placeholder="Add a caption..."
            maxLength={500}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            disabled={uploading}
            autoFocus
          />
          <button
            type="submit"
            className="attachment-send-btn"
            disabled={uploading}
            aria-label="Send attachment"
          >
            <Send size={16} strokeWidth={1.75} />
            <span>Send</span>
          </button>
        </form>
      </div>
    </div>
  );
}

export default AttachmentPreviewModal;
