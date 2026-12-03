import { useState, useMemo, useEffect } from 'react';
import { X, Search, Check, Forward } from 'lucide-react';
import Avatar from './Avatar';
import { getSocket } from '../socket';
import { buildForwardPayloads } from '../crypto/e2ee';
import {
  getOtherMember,
  getChatName,
  getChatAvatarName,
  getChatAvatar,
} from '../utils/chatHelpers';
import { getAttachmentPreview } from '../utils/fileHelpers';
import '../styles/modals.css';
import './ForwardModal.css';

// modal to forward one message to 1-5 chats
function ForwardModal({ message, conversations, myId, onlineUserIds, onClose, onDone }) {
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  // close on Escape key
  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape' && !sending) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, sending]);

  const isUndecryptable = Boolean(
    message?.decryptionFailed ||
    (message?.isEncrypted &&
      !message?.attachment &&
      !(typeof message?.text === 'string' && message.text.trim()))
  );

  const previewText = useMemo(() => {
    return getAttachmentPreview(message) || 'Message';
  }, [message]);

  const filteredConversations = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    return (conversations || []).filter((convo) => {
      if (!trimmed) return true;
      return getChatName(convo, myId).toLowerCase().includes(trimmed);
    });
  }, [conversations, myId, query]);

  const toggleSelect = (convoId) => {
    if (sending || isUndecryptable) return;
    setError('');
    setSelectedIds((prev) => {
      if (prev.includes(convoId)) {
        return prev.filter((id) => id !== convoId);
      }
      if (prev.length >= 5) {
        setError('You can forward to up to 5 chats at once');
        return prev;
      }
      return [...prev, convoId];
    });
  };

  const handleSubmit = async () => {
    if (selectedIds.length === 0 || sending) return;
    if (isUndecryptable) {
      setError('Encrypted message could not be decrypted and cannot be forwarded');
      return;
    }

    const socket = getSocket();
    if (!socket) {
      setError('Not connected to server');
      return;
    }

    setSending(true);
    setError('');

    let targets;
    let forwardedText = '';
    try {
      const selectedConversations = selectedIds
        .map((id) =>
          (conversations || []).find((c) => (c._id || c.id)?.toString() === id?.toString())
        )
        .filter(Boolean);
      const built = await buildForwardPayloads(myId, message, selectedConversations);
      targets = built.targets;
      forwardedText = built.forwardedText;
    } catch (encError) {
      setSending(false);
      setError(encError?.message || 'Failed to encrypt message for forwarding');
      return;
    }

    socket.emit(
      'forwardMessage',
      {
        messageId: message._id || message.id,
        targets,
      },
      (response) => {
        setSending(false);
        if (!response?.success) {
          setError(response?.message || 'Failed to forward message');
          return;
        }
        onDone(response.results || [], forwardedText);
      }
    );
  };

  return (
    <div
      className="modal-backdrop modal-backdrop-elevated forward-modal-backdrop"
      onClick={() => {
        if (!sending) onClose();
      }}
    >
      <div className="modal-card forward-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">Forward message</h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            disabled={sending}
            aria-label="Close"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <div className="modal-body forward-modal-body">
          <div className="forward-preview-box">{previewText}</div>

          <div className="forward-search-wrap">
            <Search size={15} strokeWidth={1.75} className="forward-search-icon" />
            <input
              type="text"
              className="modal-input forward-search-input"
              placeholder="Search chats..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>

          {(isUndecryptable || error) && (
            <div className="forward-error" role="alert">
              {isUndecryptable
                ? 'Encrypted message could not be decrypted and cannot be forwarded'
                : error}
            </div>
          )}

          <div className="forward-chat-list">
            {filteredConversations.length === 0 ? (
              <div className="forward-empty">No matching chats</div>
            ) : (
              filteredConversations.map((convo) => {
                const convoId = convo._id || convo.id;
                const isSelected = selectedIds.includes(convoId);
                const otherMember = !convo.isGroup ? getOtherMember(convo, myId) : null;
                const isOnline = otherMember
                  ? onlineUserIds.includes((otherMember._id || otherMember).toString())
                  : false;
                const subtitle = convo.isGroup
                  ? `Group · ${convo.members?.length || 0} members`
                  : isOnline
                    ? 'Online'
                    : 'Offline';

                return (
                  <button
                    key={convoId}
                    type="button"
                    className={`forward-chat-row ${isSelected ? 'selected' : ''}`}
                    onClick={() => toggleSelect(convoId)}
                  >
                    <Avatar
                      name={getChatAvatarName(convo, myId)}
                      src={getChatAvatar(convo, myId)}
                      seed={convoId}
                      size={36}
                      isOnline={isOnline}
                      isGroup={convo.isGroup}
                    />
                    <div className="forward-chat-info">
                      <span className="forward-chat-name">{getChatName(convo, myId)}</span>
                      <span className="forward-chat-sub">
                        {subtitle}
                        {convo.isArchived ? ' · Archived' : ''}
                      </span>
                    </div>
                    <span className={`obsidian-checkbox ${isSelected ? 'checked' : ''}`}>
                      {isSelected && <Check size={12} strokeWidth={2.5} />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="modal-footer forward-modal-footer">
          <span className="forward-count-label">
            {selectedIds.length} / 5 selected
          </span>
          <div className="forward-footer-actions">
            <button
              type="button"
              className="modal-btn-secondary"
              onClick={onClose}
              disabled={sending}
            >
              Cancel
            </button>
            <button
              type="button"
              className="modal-btn-primary forward-send-btn"
              onClick={handleSubmit}
              disabled={selectedIds.length === 0 || sending || isUndecryptable}
            >
              <Forward size={15} strokeWidth={1.75} />
              <span>{sending ? 'Sending...' : 'Forward'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ForwardModal;
