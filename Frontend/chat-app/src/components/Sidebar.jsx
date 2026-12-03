import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Search,
  X,
  SquarePen,
  UserPlus,
  Pin,
  BellOff,
  MoreHorizontal,
  ChevronDown,
  LogOut,
  Bell,
  MessageCircle,
  Sun,
  Moon,
  Star,
  Archive,
  Trash2,
} from 'lucide-react';
import Avatar from './Avatar';
import ConfirmModal from './ConfirmModal';
import { resolveTheme } from '../utils/themeHelpers';
import {
  getOtherMember,
  getChatName,
  getChatAvatarName,
  getChatAvatar,
  formatSidebarTime,
} from '../utils/chatHelpers';
import { getAttachmentPreview } from '../utils/fileHelpers';
import './Sidebar.css';

// Sidebar component showing header, search, conversation list, and user footer
function Sidebar({
  conversations,
  conversationsLoading = false,
  selectedConversation,
  onSelectConversation,
  onOpenNewChat,
  onOpenNewGroup,
  currentUser,
  onlineUserIds,
  onLogout,
  soundOn,
  onToggleSound,
  onTogglePin,
  onToggleArchive,
  onDeleteChat,
  onOpenStarred,
  onOpenMyProfile,
  socketStatus = 'connecting',
  theme = 'dark',
  onChangeTheme,
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [activeFilter, setActiveFilter] = useState('All');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState(null);
  const [deleteConfirmConvo, setDeleteConfirmConvo] = useState(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const dropdownRef = useRef(null);
  const searchInputRef = useRef(null);
  const chatListRef = useRef(null);

  const myId = currentUser?._id;
  const openRowMenuId = rowMenu?.convoId || null;

  // Focus search bar on Ctrl+K / Cmd+K shortcut event
  useEffect(() => {
    const handleFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener('focus-sidebar-search', handleFocusSearch);
    return () => window.removeEventListener('focus-sidebar-search', handleFocusSearch);
  }, []);

  // close profile logout dropdown when clicking outside
  useEffect(() => {
    if (!dropdownOpen) return;

    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [dropdownOpen]);

  // close row action menu on outside click, list scroll, or Escape key
  useEffect(() => {
    if (!rowMenu) return;

    const handleClose = () => setRowMenu(null);
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        setRowMenu(null);
      }
    };

    const listEl = chatListRef.current;
    document.addEventListener('click', handleClose);
    document.addEventListener('keydown', handleEscape);
    listEl?.addEventListener('scroll', handleClose);
    return () => {
      document.removeEventListener('click', handleClose);
      document.removeEventListener('keydown', handleEscape);
      listEl?.removeEventListener('scroll', handleClose);
    };
  }, [rowMenu]);

  // Count non-archived conversations with unread messages and archived conversations
  const unreadChatCount = useMemo(
    () =>
      conversations.filter((convo) => !convo.isArchived && (convo.unreadCount || 0) > 0).length,
    [conversations]
  );

  const archivedChatCount = useMemo(
    () => conversations.filter((convo) => Boolean(convo.isArchived)).length,
    [conversations]
  );

  // Filter by active pill and search term, keeping pinned chats first
  const sortedConversations = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();

    const filtered = conversations.filter((convo) => {
      const isArchived = Boolean(convo.isArchived);

      if (activeFilter === 'Archived') {
        if (!isArchived) return false;
      } else if (activeFilter === 'Unread') {
        if (isArchived || (convo.unreadCount || 0) <= 0) return false;
      } else if (activeFilter === 'Groups') {
        if (isArchived || !convo.isGroup) return false;
      } else if (!query && isArchived) {
        return false;
      }

      if (query) {
        return getChatName(convo, myId).toLowerCase().includes(query);
      }
      return true;
    });

    const pinned = filtered.filter((convo) => convo.isPinned);
    const unpinned = filtered.filter((convo) => !convo.isPinned);
    return [...pinned, ...unpinned];
  }, [conversations, myId, searchTerm, activeFilter]);

  // format last message preview text
  const getPreviewText = (convo) => {
    const last = convo.lastMessage;
    if (!last) return 'No messages yet';
    if (last.isSystem) return last.text || '';

    const senderId = (last.sender?._id || last.sender)?.toString();
    const isMine = Boolean(myId && senderId === myId.toString());
    const body = last.isDeleted ? 'This message was deleted' : getAttachmentPreview(last);

    if (isMine) return `You: ${body}`;
    if (convo.isGroup && last.sender?.name) {
      return `${last.sender.name}: ${body}`;
    }
    return body;
  };

  const statusLabel =
    socketStatus === 'online'
      ? 'Online'
      : socketStatus === 'offline'
        ? 'Offline'
        : 'Connecting...';

  return (
    <aside className="sidebar-container">
      {/* Top Bar */}
      <div className="sidebar-top-bar">
        <div className="sidebar-brand">
          <div className="sidebar-logo-wrap">
            <img src="/logo.webp" alt="Chat App" className="sidebar-logo" />
          </div>
          <h1 className="sidebar-title">
            Ech<span className="sidebar-title-accent">ō</span> Chat
          </h1>
        </div>

        <div className="sidebar-top-actions">
          <button
            type="button"
            className="sidebar-icon-btn"
            onClick={onOpenStarred}
            title="Starred messages"
            aria-label="Starred messages"
          >
            <Star size={18} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="sidebar-icon-btn"
            onClick={onOpenNewChat}
            title="New Chat"
            aria-label="New Chat"
          >
            <SquarePen size={18} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="sidebar-icon-btn"
            onClick={onOpenNewGroup}
            title="New Group"
            aria-label="New Group"
          >
            <UserPlus size={18} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Search Bar */}
      <div className="sidebar-search-wrapper">
        <div className="sidebar-search-box">
          <Search size={15} strokeWidth={1.75} className="sidebar-search-icon" />
          <input
            ref={searchInputRef}
            type="text"
            className="sidebar-search-input"
            placeholder="Search chats... (Ctrl+K)"
            title="Search conversations (Ctrl+K)"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            aria-label="Search conversations"
          />
          {searchTerm && (
            <button
              type="button"
              className="sidebar-search-clear"
              onClick={() => setSearchTerm('')}
              aria-label="Clear search"
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      {/* Filter Pills */}
      <div className="sidebar-filter-row" role="tablist" aria-label="Chat filters">
        <button
          type="button"
          role="tab"
          aria-selected={activeFilter === 'All'}
          className={`sidebar-filter-pill ${activeFilter === 'All' ? 'is-active' : ''}`}
          onClick={() => setActiveFilter('All')}
        >
          All
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeFilter === 'Unread'}
          className={`sidebar-filter-pill ${activeFilter === 'Unread' ? 'is-active' : ''}`}
          onClick={() => setActiveFilter('Unread')}
        >
          <span>Unread</span>
          {unreadChatCount > 0 && (
            <span className="sidebar-filter-count">{unreadChatCount}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeFilter === 'Groups'}
          className={`sidebar-filter-pill ${activeFilter === 'Groups' ? 'is-active' : ''}`}
          onClick={() => setActiveFilter('Groups')}
        >
          Groups
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeFilter === 'Archived'}
          className={`sidebar-filter-pill ${activeFilter === 'Archived' ? 'is-active' : ''}`}
          onClick={() => setActiveFilter('Archived')}
        >
          <span>Archived</span>
          {archivedChatCount > 0 && (
            <span className="sidebar-filter-count">{archivedChatCount}</span>
          )}
        </button>
      </div>

      {/* Conversation List */}
      <div className="sidebar-chat-list" ref={chatListRef}>
        {conversationsLoading && conversations.length === 0 ? (
          <div className="sidebar-skeleton-list" aria-label="Loading conversations">
            {[0, 1, 2, 3, 4, 5].map((idx) => (
              <div key={idx} className="sidebar-skeleton-item">
                <span className="sidebar-skeleton-avatar skeleton-shimmer" />
                <div className="sidebar-skeleton-lines">
                  <span className="sidebar-skeleton-line sidebar-skeleton-name skeleton-shimmer" />
                  <span className="sidebar-skeleton-line sidebar-skeleton-preview skeleton-shimmer" />
                </div>
              </div>
            ))}
          </div>
        ) : sortedConversations.length === 0 ? (
          <div className="sidebar-empty-state">
            <MessageCircle size={26} strokeWidth={1.75} className="sidebar-empty-icon" />
            <p className="sidebar-empty-text">
              {activeFilter === 'Archived'
                ? 'No archived chats'
                : activeFilter === 'Unread'
                  ? 'No unread chats'
                  : activeFilter === 'Groups'
                    ? 'You are not in any groups yet'
                    : searchTerm.trim()
                      ? 'No chats found'
                      : 'No messages yet'}
            </p>
            {activeFilter !== 'All' && (
              <button
                type="button"
                className="sidebar-filter-reset-btn"
                onClick={() => setActiveFilter('All')}
              >
                Show all chats
              </button>
            )}
          </div>
        ) : (
          sortedConversations.map((convo) => {
            const convoId = (convo._id || convo.id)?.toString();
            const isSelected =
              selectedConversation &&
              (selectedConversation._id || selectedConversation.id)?.toString() === convoId;

            const otherUser = !convo.isGroup ? getOtherMember(convo, myId) : null;
            const isOtherOnline = Boolean(
              otherUser &&
              onlineUserIds?.some((id) => id?.toString() === otherUser._id?.toString())
            );
            const chatName = getChatName(convo, myId);
            const avatarName = getChatAvatarName(convo, myId);
            const avatarSrc = getChatAvatar(convo, myId);
            const avatarSeed = convo.isGroup ? convoId : otherUser?._id || chatName;
            const timeLabel = formatSidebarTime(
              convo.lastMessage?.createdAt || convo.updatedAt
            );
            const previewText = getPreviewText(convo);
            const isMenuOpen = openRowMenuId === convoId;

            return (
              <div
                key={convoId}
                className={`sidebar-chat-item ${isSelected ? 'selected' : ''} ${isMenuOpen ? 'menu-open' : ''}`}
                onClick={() => onSelectConversation(convo)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const x = Math.min(e.clientX, window.innerWidth - 172);
                  const y = Math.min(e.clientY, window.innerHeight - 144);
                  setRowMenu({ convoId, mode: 'context', x, y });
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectConversation(convo);
                  }
                }}
              >
                <Avatar
                  name={avatarName}
                  src={avatarSrc}
                  seed={avatarSeed}
                  size={42}
                  isOnline={isOtherOnline}
                  isGroup={convo.isGroup}
                />

                <div className="sidebar-chat-info">
                  <div className="sidebar-chat-top-row">
                    <span className="sidebar-chat-name">{chatName}</span>

                    <div className="sidebar-chat-meta">
                      {convo.isArchived && activeFilter !== 'Archived' && (
                        <span className="sidebar-archived-tag">Archived</span>
                      )}
                      {convo.isPinned && (
                        <Pin
                          size={12}
                          strokeWidth={1.75}
                          className="sidebar-pin-icon"
                          aria-label="Pinned"
                        />
                      )}
                      {timeLabel && (
                        <span className="sidebar-chat-time">{timeLabel}</span>
                      )}
                      <button
                        type="button"
                        className="sidebar-row-menu-btn"
                        aria-label="Chat options"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRowMenu((prev) =>
                            prev?.convoId === convoId && prev?.mode === 'button'
                              ? null
                              : { convoId, mode: 'button', x: 0, y: 0 }
                          );
                        }}
                      >
                        <MoreHorizontal size={16} strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>

                  <div className="sidebar-chat-bottom-row">
                    <span className="sidebar-chat-preview">
                      {convo.isMuted && (
                        <BellOff
                          size={12}
                          strokeWidth={1.75}
                          className="sidebar-mute-icon"
                          aria-label="Muted"
                        />
                      )}
                      <span
                        className={`sidebar-chat-preview-text ${convo.lastMessage?.isDeleted ? 'is-deleted' : ''}`}
                      >
                        {previewText}
                      </span>
                    </span>

                    {convo.unreadCount > 0 && (
                      <span
                        className={`sidebar-unread-badge ${convo.isMuted ? 'badge-muted' : ''}`}
                      >
                        {convo.unreadCount > 99 ? '99+' : convo.unreadCount}
                      </span>
                    )}
                  </div>
                </div>

                {isMenuOpen && (
                  <div
                    className={`sidebar-row-dropdown ${rowMenu.mode === 'context' ? 'is-context' : ''}`}
                    style={
                      rowMenu.mode === 'context'
                        ? { left: `${rowMenu.x}px`, top: `${rowMenu.y}px` }
                        : undefined
                    }
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="sidebar-row-dropdown-item"
                      onClick={() => {
                        setRowMenu(null);
                        onTogglePin?.(convo);
                      }}
                    >
                      <Pin size={14} strokeWidth={1.75} />
                      <span>{convo.isPinned ? 'Unpin chat' : 'Pin chat'}</span>
                    </button>
                    <button
                      type="button"
                      className="sidebar-row-dropdown-item"
                      onClick={() => {
                        setRowMenu(null);
                        onToggleArchive?.(convo);
                      }}
                    >
                      <Archive size={14} strokeWidth={1.75} />
                      <span>{convo.isArchived ? 'Unarchive chat' : 'Archive chat'}</span>
                    </button>
                      
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer User Bar */}
      <div className="sidebar-footer" ref={dropdownRef}>
        <button
          type="button"
          className="sidebar-footer-avatar-btn"
          onClick={onOpenMyProfile}
          title="Edit my profile"
          aria-label="Edit my profile"
        >
          <Avatar
            name={currentUser?.name}
            src={currentUser?.avatar}
            seed={currentUser?._id}
            size={36}
          />
        </button>

        <button
          type="button"
          className="sidebar-footer-profile"
          onClick={() => setDropdownOpen((prev) => !prev)}
          aria-expanded={dropdownOpen}
        >
          <div className="sidebar-footer-user-text">
            <span className="sidebar-footer-name">
              {currentUser?.name || 'My Account'}
            </span>
            <span className="sidebar-footer-status">
              <span className={`sidebar-status-dot status-${socketStatus}`} />
              <span>{statusLabel}</span>
            </span>
          </div>
          <ChevronDown
            size={15}
            strokeWidth={1.75}
            className={`sidebar-footer-chevron ${dropdownOpen ? 'rotated' : ''}`}
          />
        </button>

        {onChangeTheme && (
          <button
            type="button"
            className="sidebar-sound-btn"
            onClick={() =>
              onChangeTheme(resolveTheme(theme) === 'light' ? 'dark' : 'light')
            }
            title={
              resolveTheme(theme) === 'light'
                ? 'Switch to dark theme'
                : 'Switch to light theme'
            }
            aria-label="Toggle theme"
          >
            {resolveTheme(theme) === 'light' ? (
              <Moon size={17} strokeWidth={1.75} />
            ) : (
              <Sun size={17} strokeWidth={1.75} />
            )}
          </button>
        )}

        <button
          type="button"
          className={`sidebar-sound-btn ${soundOn ? 'sound-on' : ''}`}
          onClick={onToggleSound}
          title={soundOn ? 'Mute notification sounds' : 'Unmute notification sounds'}
          aria-label={soundOn ? 'Mute notification sounds' : 'Unmute notification sounds'}
        >
          {soundOn ? (
            <Bell size={17} strokeWidth={1.75} />
          ) : (
            <BellOff size={17} strokeWidth={1.75} />
          )}
        </button>

        {dropdownOpen && (
          <div className="sidebar-footer-dropdown">
            <button
              type="button"
              className="sidebar-footer-dropdown-item danger"
              onClick={() => {
                setDropdownOpen(false);
                setLogoutConfirmOpen(true);
              }}
            >
              <LogOut size={15} strokeWidth={1.75} />
              <span>Log out</span>
            </button>
          </div>
        )}
      </div>

      {/* Delete chat confirmation modal */}
      <ConfirmModal
        isOpen={Boolean(deleteConfirmConvo)}
        title="Delete chat"
        message={
          deleteConfirmConvo?.isGroup
            ? 'Delete this chat from your list? Messages will be removed only from your side, and you will remain in the group.'
            : 'Delete this chat from your list? Messages will be removed only from your side.'
        }
        confirmText="Delete"
        variant="danger"
        onConfirm={() => {
          const targetId = deleteConfirmConvo?._id;
          setDeleteConfirmConvo(null);
          if (targetId) onDeleteChat?.(targetId);
        }}
        onCancel={() => setDeleteConfirmConvo(null)}
      />

      {/* Logout confirmation modal */}
      <ConfirmModal
        isOpen={logoutConfirmOpen}
        title="Log out?"
        message="You will be signed out of your account on this device."
        confirmText="Log out"
        variant="danger"
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          onLogout();
        }}
        onCancel={() => setLogoutConfirmOpen(false)}
      />
    </aside>
  );
}

export default Sidebar;
