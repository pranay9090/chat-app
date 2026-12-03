import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle } from 'lucide-react';
import './ConfirmModal.css';

// Reusable Obsidian confirmation and warning modal
function ConfirmModal({
  isOpen,
  title = 'Confirm',
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  hideCancel = false,
  variant = 'danger',
  onConfirm,
  onCancel,
}) {
  // Close modal on Escape key
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onCancel?.();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const isDanger = variant !== 'primary';

  // Render at document.body so parent stacking contexts (like .home-sidebar-panel) never trap the backdrop
  return createPortal(
    <div
      className="modal-backdrop modal-backdrop-elevated confirm-modal-backdrop"
      onClick={(e) => {
        e.stopPropagation();
        onCancel?.();
      }}
    >
      <div
        className={`modal-card modal-card-sm confirm-modal-card ${isDanger ? 'is-danger' : 'is-primary'}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header confirm-modal-header">
          <div className="confirm-modal-title-group">
            {isDanger && (
              <span className="confirm-modal-indicator" aria-hidden="true">
                <AlertTriangle size={14} strokeWidth={2} />
              </span>
            )}
            <h3 id="confirm-modal-title" className="modal-title confirm-modal-title">
              {title}
            </h3>
          </div>
          <button
            type="button"
            className="modal-close-btn confirm-modal-close"
            onClick={onCancel}
            aria-label="Close dialog"
          >
            <X size={17} strokeWidth={1.75} />
          </button>
        </div>

        <div className="modal-body confirm-modal-body">
          <p className="confirm-modal-message">{message}</p>
        </div>

        <div className="modal-footer confirm-modal-footer">
          {!hideCancel && (
            <button
              type="button"
              className="modal-btn-secondary confirm-modal-btn-cancel"
              onClick={onCancel}
            >
              {cancelText}
            </button>
          )}
          <button
            type="button"
            className={
              isDanger
                ? 'modal-btn-danger confirm-modal-btn-danger'
                : 'modal-btn-primary confirm-modal-btn-primary'
            }
            onClick={onConfirm}
            autoFocus
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default ConfirmModal;
