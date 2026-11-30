import { useState, useEffect } from 'react';
import { X, Star } from 'lucide-react';
import api from '../api/api';
import { getChatName, formatSearchTime } from '../utils/chatHelpers';
import { getAttachmentPreview } from '../utils/fileHelpers';
import { decryptMessageRecord } from '../crypto/e2ee';
import '../styles/modals.css';
import './StarredMessagesModal.css';

// modal showing the logged-in user's private starred messages
function StarredMessagesModal({ myId, onClose, onJumpToMessage, onUnstar }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [unstarringId, setUnstarringId] = useState(null);

  useEffect(() => {
    let cancelled = false;

    const loadStarred = async () => {
      try {
        setLoading(true);
        setError('');
        const { data } = await api.get('/messages/starred');
        const rawItems = Array.isArray(data) ? data : [];
        const decryptedItems = await Promise.all(
          rawItems.map((item) =>
            decryptMessageRecord(item, item.conversationId, myId)
          )
        );
        if (!cancelled) {
          setItems(decryptedItems);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.response?.data?.message || 'Failed to load starred messages');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadStarred();
    return () => {
      cancelled = true;
    };
  }, [myId]);

  // close on Escape key
  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const handleUnstarClick = async (e, messageId) => {
    e.stopPropagation();
    if (unstarringId) return;
    setUnstarringId(messageId);
    const ok = await onUnstar(messageId);
    setUnstarringId(null);
    if (ok) {
      setItems((prev) => prev.filter((item) => (item._id || item.id) !== messageId));
    }
  };

  return (
    <div className="modal-backdrop starred-modal-backdrop" onClick={onClose}>
      <div className="modal-card starred-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">Starred messages</h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <div className="modal-body starred-modal-body">
          {loading ? (
            <div className="modal-skeleton-list">
              {[0, 1, 2].map((n) => (
                <div key={n} className="modal-skeleton-row">
                  <div className="skeleton modal-skeleton-avatar" />
                  <div className="modal-skeleton-lines">
                    <div className="skeleton modal-skeleton-line modal-skeleton-line-lg" />
                    <div className="skeleton modal-skeleton-line modal-skeleton-line-sm" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="starred-empty">{error}</div>
          ) : items.length === 0 ? (
            <div className="starred-empty">
              <Star size={26} strokeWidth={1.5} className="starred-empty-icon" />
              <p className="starred-empty-title">No starred messages</p>
              <p className="starred-empty-hint">
                Hover any message and click the star icon to save it here.
              </p>
            </div>
          ) : (
            <div className="starred-list">
              {items.map((item) => {
                const msgId = item._id || item.id;
                const chatName = item.conversationId
                  ? getChatName(item.conversationId, myId)
                  : 'Chat';
                const senderName =
                  (item.sender?._id || item.sender)?.toString() === myId?.toString()
                    ? 'You'
                    : item.sender?.name || 'Unknown';
                const preview = getAttachmentPreview(item);

                return (
                  <div
                    key={msgId}
                    className="starred-item"
                    role="button"
                    tabIndex={0}
                    onClick={() => onJumpToMessage(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onJumpToMessage(item);
                      }
                    }}
                  >
                    <div className="starred-item-top">
                      <span className="starred-item-meta">
                        <strong className="starred-item-chat">{chatName}</strong>
                        <span className="starred-item-dot">·</span>
                        <span>{senderName}</span>
                      </span>
                      <span className="starred-item-time">
                        {formatSearchTime(item.createdAt)}
                      </span>
                    </div>

                    <div className="starred-item-content">
                      {item.attachment?.kind === 'image' && item.attachment?.url && (
                        <img
                          src={item.attachment.url}
                          alt="Attachment"
                          className="starred-item-thumb"
                        />
                      )}
                      <span className="starred-item-text">{preview}</span>

                      <button
                        type="button"
                        className="starred-unstar-btn"
                        title="Unstar"
                        aria-label="Unstar message"
                        disabled={unstarringId === msgId}
                        onClick={(e) => handleUnstarClick(e, msgId)}
                      >
                        <Star size={14} strokeWidth={1.75} fill="currentColor" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default StarredMessagesModal;
