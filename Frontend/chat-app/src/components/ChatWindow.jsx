import { useState, useRef, useEffect, useLayoutEffect, useMemo, Fragment } from 'react';
import {
  ArrowLeft,
  Search,
  Info,
  MoreVertical,
  User,
  Ban,
  Bell,
  BellOff,
  Eraser,
  Trash2,
  X,
  Smile,
  Reply,
  Pencil,
  ChevronUp,
  ChevronDown,
  Send,
  Check,
  CheckCheck,
  MessageSquare,
  Copy,
  Clock,
  Hand,
  Heart,
  Coffee,
  Paperclip,
  Image as ImageIcon,
  FileText,
  Download,
  AlertCircle,
  Forward,
  Star,
  Mic,
  Lock,
  LogOut,
} from 'lucide-react';
import api from '../api/api';
import {
  hasLocalEncryptionKey,
  getRecipientPublicKey,
  getConversationMemberPublicKeys,
} from '../crypto/e2ee';
import Avatar from './Avatar';
import ConfirmModal from './ConfirmModal';
import AttachmentPreviewModal from './AttachmentPreviewModal';
import ImageLightbox from './ImageLightbox';
import VoiceRecorderBar from './VoiceRecorderBar';
import VoiceMessage from './VoiceMessage';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';
import { EMOJI_CATEGORIES } from '../utils/emojiList';
import { getDraft, setDraft } from '../utils/draftStore';
import { renderMessageText } from '../utils/linkify';
import {
  validateFile,
  formatFileSize,
  getFileLabel,
  getAttachmentPreview,
  uploadAttachment,
} from '../utils/fileHelpers';
import {
  getOtherMember,
  getChatName,
  getChatAvatarName,
  getChatAvatar,
  getSenderColor,
  formatMessageTime,
  formatLastSeen,
  formatSearchTime,
  getDateSeparatorLabel,
  isDifferentDay,
  searchDecryptedMessages,
  getMessageDeliveryState,
} from '../utils/chatHelpers';
import './ChatWindow.css';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢'];

// Check if two messages belong to the same sender run in a group chat
const isSameSenderRun = (a, b) => {
  if (!a || !b || a.isSystem || b.isSystem) return false;
  if (isDifferentDay(a.createdAt, b.createdAt)) return false;
  const senderA = (a.sender?._id || a.sender)?.toString();
  const senderB = (b.sender?._id || b.sender)?.toString();
  return Boolean(senderA && senderB && senderA === senderB);
};

// Group consecutive non-system messages from the same sender within 5 minutes
const isSameMessageGroup = (a, b) => {
  if (!a || !b || a.isSystem || b.isSystem) return false;
  if (isDifferentDay(a.createdAt, b.createdAt)) return false;
  const senderA = (a.sender?._id || a.sender)?.toString();
  const senderB = (b.sender?._id || b.sender)?.toString();
  if (!senderA || !senderB || senderA !== senderB) return false;
  return Math.abs(new Date(a.createdAt) - new Date(b.createdAt)) <= 5 * 60 * 1000;
};

// Highlight matching search text in bold
const renderSearchMatch = (text, query) => {
  if (!query || query.trim().length < 2) return text;
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'ig');
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <strong key={idx} className="search-match-bold">
        {part}
      </strong>
    ) : (
      part
    )
  );
};

// Wrap matching search substring inside plain text with <mark>
const renderHighlightedChunk = (chunk, query) => {
  if (!query || query.trim().length < 2 || !chunk) return chunk;
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'ig');
  const parts = chunk.split(regex);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className="chat-search-highlight">
        {part}
      </mark>
    ) : (
      part
    )
  );
};

// Safely read recently used emojis from localStorage
const loadRecentEmojis = () => {
  try {
    const raw = JSON.parse(localStorage.getItem('recentEmojis') || '[]');
    return Array.isArray(raw) ? raw.slice(0, 14) : [];
  } catch {
    return [];
  }
};

// ChatWindow component
function ChatWindow({
  selectedConversation,
  messages = [],
  messagesLoading = false,
  currentUser,
  onlineUserIds = [],
  lastSeenMap = {},
  onSendMessage,
  onRetryMessage,
  onDeleteTempMessage,
  onBack,
  onClearChat,
  onDeleteChat,
  onLeaveGroup,
  onOpenGroupInfo,
  onOpenUserProfile,
  hasMore = false,
  loadingOlder = false,
  onLoadOlder,
  highlightedMsgId = null,
  onScrollToMessage,
  socket,
  onNotify,
  blockedIds = [],
  onBlock,
  onUnblock,
  onToggleMute,
  typingUser,
  onForwardMessage,
  onToggleStar,
}) {
  const [inputText, setInputText] = useState(() =>
    selectedConversation?._id ? getDraft(selectedConversation._id) : ''
  );
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showDeleteChatConfirm, setShowDeleteChatConfirm] = useState(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [showBlockConfirm, setShowBlockConfirm] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const headerMenuRef = useRef(null);
  const [deleteMessageId, setDeleteMessageId] = useState(null);
  const [replyingTo, setReplyingTo] = useState(null);
  const [editingMessage, setEditingMessage] = useState(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [emojiSearch, setEmojiSearch] = useState('');
  const [activeEmojiCategory, setActiveEmojiCategory] = useState('smileys');
  const [recentEmojis, setRecentEmojis] = useState(() => loadRecentEmojis());
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const [activeToolbarId, setActiveToolbarId] = useState(null);
  const [openReactionId, setOpenReactionId] = useState(null);
  const [copiedMsgId, setCopiedMsgId] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const copyTimerRef = useRef(null);
  const [messageInfoTarget, setMessageInfoTarget] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchResultsOpen, setSearchResultsOpen] = useState(false);
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef(null);
  const photoInputRef = useRef(null);
  const docInputRef = useRef(null);
  const dragCounterRef = useRef(0);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [unreadSinceId, setUnreadSinceId] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [pendingVoice, setPendingVoice] = useState(null);
  const [voiceStatus, setVoiceStatus] = useState(null);
  const [voiceProgress, setVoiceProgress] = useState(0);
  const [e2eeStatus, setE2eeStatus] = useState({ convoId: null, active: false });
  const replyingToRef = useRef(replyingTo);

  useEffect(() => {
    replyingToRef.current = replyingTo;
  }, [replyingTo]);

  // Upload recorded audio file and dispatch message over socket
  const uploadAndSendVoice = async (voiceData) => {
    if (!voiceData) return;
    setPendingVoice(voiceData);
    setVoiceStatus('uploading');
    setVoiceProgress(0);
    try {
      const uploaded = await uploadAttachment(voiceData.file, (pct) => {
        setVoiceProgress(pct);
      });
      const attachment = {
        ...uploaded,
        kind: 'audio',
        duration: voiceData.duration,
        waveform: voiceData.waveform,
      };
      onSendMessage('', voiceData.replyTo || null, attachment);
      setPendingVoice(null);
      setVoiceStatus(null);
      setVoiceProgress(0);
      setReplyingTo(null);
    } catch {
      setVoiceStatus('failed');
    }
  };

  // Convert recorded blob into a File and start upload
  const handleVoiceRecorded = (recorded, replyTarget = replyingToRef.current) => {
    if (!recorded) {
      alert('Voice message is too short');
      return;
    }
    const baseType = (recorded.mimeType || 'audio/webm').split(';')[0];
    const ext = baseType.includes('mp4')
      ? 'm4a'
      : baseType.includes('ogg')
        ? 'ogg'
        : 'webm';
    const file = new File([recorded.blob], `voice-${Date.now()}.${ext}`, {
      type: baseType,
    });
    uploadAndSendVoice({
      file,
      duration: recorded.duration,
      waveform: recorded.waveform,
      replyTo: replyTarget || null,
    });
  };

  const {
    isRecording,
    seconds: recordSeconds,
    levels: recordLevels,
    start: startRecording,
    stop: stopRecording,
    cancel: cancelRecording,
  } = useVoiceRecorder((autoResult) => {
    handleVoiceRecorded(autoResult, replyingToRef.current);
  });

  // Cancel active recording if conversation changes
  useEffect(() => {
    return () => {
      cancelRecording();
    };
  }, [selectedConversation?._id, cancelRecording]);

  // All non-deleted image messages in this chat for lightbox navigation
  const chatImages = useMemo(
    () => messages.filter((m) => !m.isDeleted && m.attachment?.kind === 'image'),
    [messages]
  );

  // Close attachment menu on outside click or Escape
  useEffect(() => {
    if (!attachMenuOpen) return;
    const handleDocClick = () => setAttachMenuOpen(false);
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setAttachMenuOpen(false);
    };
    document.addEventListener('click', handleDocClick, { once: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleDocClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [attachMenuOpen]);

  // Count new incoming messages received while scrolled above bottom
  const newMessagesCount = useMemo(() => {
    if (isNearBottom || !unreadSinceId || messages.length === 0) return 0;
    const anchorIndex = messages.findIndex(
      (m) => (m._id || m.id)?.toString() === unreadSinceId
    );
    if (anchorIndex === -1) return 0;
    const myId = currentUser?._id?.toString();
    let count = 0;
    for (let i = anchorIndex + 1; i < messages.length; i += 1) {
      const msg = messages[i];
      const senderId = (msg.sender?._id || msg.sender)?.toString();
      if (!msg.isSystem && (!myId || senderId !== myId)) {
        count += 1;
      }
    }
    return count;
  }, [isNearBottom, unreadSinceId, messages, currentUser?._id]);
  const messagesAreaRef = useRef(null);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const savedScrollHeightRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const initialScrollDoneRef = useRef(false);
  const prevFirstMsgIdRef = useRef(null);
  const prevLastMsgIdRef = useRef(null);

  // typing status and timer refs
  const isTypingRef = useRef(false);
  const typingTimerRef = useRef(null);

  // Resize textarea to fit content up to 120px
  const resizeComposer = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };

  // Resize textarea on mount when restoring a saved multiline draft
  useLayoutEffect(() => {
    if (inputRef.current && inputRef.current.value) {
      resizeComposer();
    }
  }, [selectedConversation?._id]);

  // Keep current time updated for 15-minute edit window check
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(interval);
  }, []);

  // Open/focus in-chat search on Ctrl+F / Cmd+F event
  useEffect(() => {
    const handleOpenSearch = () => {
      if (!selectedConversation?._id) return;
      setSearchOpen(true);
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    };
    window.addEventListener('open-chat-search', handleOpenSearch);
    return () => window.removeEventListener('open-chat-search', handleOpenSearch);
  }, [selectedConversation?._id]);

  // Close open message toolbar, reaction popover, context menu, or message info on Escape
  useEffect(() => {
    if (!activeToolbarId && !openReactionId && !contextMenu && !messageInfoTarget) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setActiveToolbarId(null);
        setOpenReactionId(null);
        setContextMenu(null);
        setMessageInfoTarget(null);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [activeToolbarId, openReactionId, contextMenu, messageInfoTarget]);

  // Close message context menu on outside click or message area scroll
  useEffect(() => {
    if (!contextMenu) return;
    const closeMenu = () => setContextMenu(null);
    const areaEl = messagesAreaRef.current;
    document.addEventListener('click', closeMenu);
    areaEl?.addEventListener('scroll', closeMenu);
    return () => {
      document.removeEventListener('click', closeMenu);
      areaEl?.removeEventListener('scroll', closeMenu);
    };
  }, [contextMenu]);

  // Handle initial instant scroll, prepend scroll preservation, and new message scroll
  useLayoutEffect(() => {
    const el = messagesAreaRef.current;
    if (!el) return;

    if (messages.length === 0) {
      prevFirstMsgIdRef.current = null;
      prevLastMsgIdRef.current = null;
      return;
    }

    const firstMsgId = (messages[0]._id || messages[0].id)?.toString();
    const lastMsg = messages[messages.length - 1];
    const lastMsgId = (lastMsg._id || lastMsg.id)?.toString();

    // Preserve scroll position when older messages are prepended
    if (savedScrollHeightRef.current !== null) {
      if (firstMsgId !== prevFirstMsgIdRef.current) {
        el.scrollTop = el.scrollHeight - savedScrollHeightRef.current;
        savedScrollHeightRef.current = null;
        prevFirstMsgIdRef.current = firstMsgId;
        prevLastMsgIdRef.current = lastMsgId;
        return;
      }
      if (!loadingOlder) {
        savedScrollHeightRef.current = null;
      }
    }

    // Jump to bottom instantly when chat first loads
    if (!initialScrollDoneRef.current) {
      el.scrollTop = el.scrollHeight;
      initialScrollDoneRef.current = true;
      isNearBottomRef.current = true;
      prevFirstMsgIdRef.current = firstMsgId;
      prevLastMsgIdRef.current = lastMsgId;
      return;
    }

    // Handle a newly appended message at the end
    if (lastMsgId !== prevLastMsgIdRef.current) {
      const senderId = (lastMsg.sender?._id || lastMsg.sender)?.toString();
      const isMine = Boolean(currentUser?._id && senderId === currentUser._id.toString());

      if (isMine || isNearBottomRef.current) {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }

      prevFirstMsgIdRef.current = firstMsgId;
      prevLastMsgIdRef.current = lastMsgId;
    }
  }, [messages, loadingOlder, currentUser?._id]);

  // Track scroll position and load older messages near top
  const handleMessagesScroll = () => {
    const el = messagesAreaRef.current;
    if (!el) return;

    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    isNearBottomRef.current = nearBottom;
    setIsNearBottom(nearBottom);

    if (nearBottom) {
      if (unreadSinceId !== null) setUnreadSinceId(null);
    } else if (!unreadSinceId && messages.length > 0) {
      const last = messages[messages.length - 1];
      const lastId = (last._id || last.id)?.toString();
      if (lastId) setUnreadSinceId(lastId);
    }

    if (el.scrollTop < 80 && hasMore && !loadingOlder && savedScrollHeightRef.current === null) {
      savedScrollHeightRef.current = el.scrollHeight;
      onLoadOlder?.();
    }
  };

  // Smooth scroll to bottom and reset unread pill count
  const handleScrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setUnreadSinceId(null);
    isNearBottomRef.current = true;
    setIsNearBottom(true);
  };

  // stop typing if switching chats or unmounting
  useEffect(() => {
    return () => {
      if (isTypingRef.current && selectedConversation?._id) {
        socket?.emit('stopTyping', { conversationId: selectedConversation._id });
        isTypingRef.current = false;
      }
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    };
  }, [selectedConversation?._id, socket]);

  // Close search bar on Escape
  useEffect(() => {
    if (!searchOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setSearchQuery('');
        setSearchResults([]);
        setSearchResultsOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [searchOpen]);

  // Debounced search inside the current chat (searches decrypted 1-to-1 and group messages + server history)
  useEffect(() => {
    if (!searchOpen || !selectedConversation?._id) return;
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) return;

    let active = true;
    const convoId = selectedConversation._id;

    const timer = setTimeout(async () => {
      setSearching(true);
      const localMatches = searchDecryptedMessages(messages, trimmed);
      const localIds = new Set(
        localMatches.map((m) => (m._id || m.id)?.toString()).filter(Boolean)
      );

      let serverMatches = [];
      try {
        const res = await api.get(
          `/messages/${convoId}/search?q=${encodeURIComponent(trimmed)}`
        );
        if (!active) return;
        const raw = Array.isArray(res.data) ? res.data : [];
        serverMatches = raw.filter(
          (m) =>
            !m.isEncrypted &&
            typeof m.text === 'string' &&
            m.text.length > 0 &&
            !localIds.has((m._id || m.id)?.toString())
        );
      } catch (error) {
        console.error('Failed to search messages:', error);
      }

      if (!active) return;
      const combined = [...localMatches, ...serverMatches].sort(
        (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
      );
      setSearchResults(combined);
      setActiveSearchIndex(0);
      setSearchResultsOpen(true);
      setSearching(false);
    }, 300);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery, searchOpen, selectedConversation?._id, selectedConversation?.isGroup, messages]);

  // Close emoji picker on outside click or Escape
  useEffect(() => {
    if (!emojiPickerOpen) return;

    const handleDocClick = () => setEmojiPickerOpen(false);
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setEmojiPickerOpen(false);
    };

    document.addEventListener('click', handleDocClick, { once: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleDocClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [emojiPickerOpen]);

  // Cancel editing on Escape
  useEffect(() => {
    if (!editingMessage) return;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setEditingMessage(null);
        setInputText('');
        if (inputRef.current) inputRef.current.style.height = 'auto';
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [editingMessage]);

  // handle typing keystrokes, save draft, and resize composer
  const handleInputChange = (event) => {
    const value = event.target.value;
    setInputText(value);
    if (!editingMessage && selectedConversation?._id) {
      setDraft(selectedConversation._id, value);
    }
    resizeComposer();

    if (!selectedConversation?._id || !socket) return;

    const myName = currentUser?.name || 'Someone';

    // emit typing event on first keystroke
    if (!isTypingRef.current) {
      isTypingRef.current = true;
      socket.emit('typing', {
        conversationId: selectedConversation._id,
        name: myName,
      });
    }

    // restart 1.5s timer
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      isTypingRef.current = false;
      socket.emit('stopTyping', {
        conversationId: selectedConversation._id,
      });
    }, 1500);
  };

  // Save emoji to recent history in localStorage
  const recordRecentEmoji = (emoji) => {
    if (!emoji) return;
    setRecentEmojis((prev) => {
      const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, 14);
      try {
        localStorage.setItem('recentEmojis', JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  // Validate chosen file before opening preview modal
  const handleChosenFile = (file) => {
    if (!file) return;
    const validationError = validateFile(file);
    if (validationError) {
      onNotify?.(validationError);
      return;
    }
    setPendingFile(file);
  };

  // Send uploaded attachment with optional caption via existing sendMessage flow
  const handleSendAttachment = (attachment, caption) => {
    onSendMessage(caption, replyingTo || null, attachment);
    setReplyingTo(null);
  };

  // Handle clipboard image paste inside composer
  const handleComposerPaste = (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type?.startsWith('image/')) {
        const pastedFile = items[i].getAsFile();
        if (pastedFile) {
          event.preventDefault();
          handleChosenFile(pastedFile);
          return;
        }
      }
    }
  };

  // Open image lightbox at clicked chat message
  const openLightboxForMessage = (msgId) => {
    const idx = chatImages.findIndex((m) => (m._id || m.id)?.toString() === msgId);
    if (idx !== -1) {
      setLightboxIndex(idx);
    }
  };

  // Copy text to clipboard with hidden textarea fallback
  const copyTextToClipboard = async (text) => {
    if (!text) return;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // Fall back to execCommand when clipboard API fails
      }
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
    } finally {
      document.body.removeChild(textarea);
    }
  };

  // Copy message text from toolbar and show check mark for 1.5s
  const handleToolbarCopy = async (messageId, text) => {
    if (!text) return;
    await copyTextToClipboard(text);
    setCopiedMsgId(messageId);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedMsgId(null), 1500);
  };

  // Copy message text to clipboard with toast confirmation
  const handleCopyMessageText = async (text) => {
    if (!text) return;
    await copyTextToClipboard(text);
    onNotify?.('Message copied', 'success');
    setContextMenu(null);
    setActiveToolbarId(null);
  };

  // Clear copy feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Navigate between search results using Prev/Next arrows or Enter
  const handleStepSearch = (direction) => {
    if (searchResults.length === 0) return;
    const nextIdx =
      (activeSearchIndex + direction + searchResults.length) % searchResults.length;
    setActiveSearchIndex(nextIdx);
    const targetMsg = searchResults[nextIdx];
    if (targetMsg?._id) {
      onScrollToMessage?.(targetMsg._id);
    }
  };

  // Emit reaction toggle for a message
  const handleReact = (messageId, emoji) => {
    recordRecentEmoji(emoji);
    socket?.emit('reactToMessage', { messageId, emoji }, (res) => {
      if (res && !res.success) {
        onNotify?.(res.message || 'Failed to react');
      }
    });
    setOpenReactionId(null);
    setActiveToolbarId(null);
    setContextMenu(null);
  };

  // Open confirmation modal before deleting a message
  const handleDeleteMessage = (messageId) => {
    setDeleteMessageId(messageId);
    setActiveToolbarId(null);
    setOpenReactionId(null);
  };

  // Emit delete for a message after modal confirmation
  const confirmDeleteMessage = () => {
    if (!deleteMessageId) return;
    socket?.emit('deleteMessage', { messageId: deleteMessageId }, (res) => {
      if (res && !res.success) {
        onNotify?.(res.message || 'Failed to delete message');
      }
    });
    setDeleteMessageId(null);
  };

  // Jump to message using Home scrollToMessage helper
  const handleJumpToMessage = (targetId) => {
    onScrollToMessage?.(targetId);
  };

  // handle message submission (new message or edit)
  const handleSubmit = (event) => {
    event?.preventDefault();
    if (!inputText.trim()) return;

    // stop typing immediately when sending
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    if (isTypingRef.current && selectedConversation?._id) {
      isTypingRef.current = false;
      socket?.emit('stopTyping', { conversationId: selectedConversation._id });
    }

    if (editingMessage) {
      socket?.emit(
        'editMessage',
        { messageId: editingMessage._id, text: inputText.trim() },
        (response) => {
          if (response?.success) {
            setInputText('');
            setEditingMessage(null);
            if (inputRef.current) inputRef.current.style.height = 'auto';
          } else {
            onNotify?.(response?.message || 'Failed to edit message');
          }
        }
      );
      return;
    }

    onSendMessage(inputText.trim(), replyingTo || null);
    setInputText('');
    setDraft(selectedConversation?._id, '');
    setReplyingTo(null);
    if (inputRef.current) inputRef.current.style.height = 'auto';
  };

  // Submit on Enter, insert newline on Shift+Enter
  const handleComposerKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  };

  // Start recording and clear any active typing state
  const handleStartRecording = async () => {
    setEmojiPickerOpen(false);
    setAttachMenuOpen(false);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    if (isTypingRef.current && selectedConversation?._id) {
      isTypingRef.current = false;
      socket?.emit('stopTyping', { conversationId: selectedConversation._id });
    }
    await startRecording();
  };

  // Stop recording and send voice message
  const handleSendRecording = async () => {
    const result = await stopRecording();
    handleVoiceRecorded(result, replyingTo);
  };

  // Check whether E2EE is active for the selected 1-to-1 or group conversation
  useEffect(() => {
    const convoId = selectedConversation?._id;
    const isGroup = Boolean(selectedConversation?.isGroup);
    const myId = currentUser?._id;

    if (!convoId || !myId) {
      return;
    }

    let active = true;
    if (isGroup) {
      Promise.all([
        hasLocalEncryptionKey(myId),
        getConversationMemberPublicKeys(convoId).catch(() => []),
      ]).then(([hasLocal, memberKeys]) => {
        if (!active) return;
        const myIdStr = myId.toString();
        const hasKeyedMember = Array.isArray(memberKeys)
          ? memberKeys.some(
              (entry) =>
                Boolean(entry?.publicKey) &&
                entry?.userId?.toString() !== myIdStr
            )
          : false;
        setE2eeStatus({
          convoId,
          active: Boolean(hasLocal && hasKeyedMember),
        });
      });

      return () => {
        active = false;
      };
    }

    const peer = (selectedConversation?.members || []).find(
      (m) => (m?._id || m)?.toString() !== myId.toString()
    );
    const peerId = (peer?._id || peer)?.toString();
    if (!peerId) {
      return;
    }

    Promise.all([
      hasLocalEncryptionKey(myId),
      getRecipientPublicKey(peerId).catch(() => null),
    ]).then(([hasLocal, peerRecord]) => {
      if (!active) return;
      setE2eeStatus({
        convoId,
        active: Boolean(hasLocal && peerRecord?.publicKey),
      });
    });

    return () => {
      active = false;
    };
  }, [selectedConversation?._id, selectedConversation?.isGroup, selectedConversation?.members, currentUser?._id]);

  // Close 1-to-1 header kebab dropdown on outside click or Escape
  useEffect(() => {
    if (!headerMenuOpen) return;

    const handleClickOutside = (event) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(event.target)) {
        setHeaderMenuOpen(false);
      }
    };
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        setHeaderMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [headerMenuOpen]);

  // empty selection state
  if (!selectedConversation) {
    return (
      <main className="chatwindow-container chatwindow-empty">
        <div className="empty-chat-hero">
          <div className="empty-hero-badge">
            <img src="/logo.webp" alt="Chat App Logo" className="empty-hero-logo" />
          </div>
          <h2 className="empty-hero-title">Select a chat to start messaging</h2>
          <p className="empty-hero-subtitle">
            Choose an existing conversation from the sidebar or start a new chat or group from the top actions.
          </p>
        </div>
      </main>
    );
  }

  // chat display details
  const chatName = getChatName(selectedConversation, currentUser?._id);
  const avatarName = getChatAvatarName(selectedConversation, currentUser?._id);

  // online status for 1-to-1 chats
  const otherUser = getOtherMember(selectedConversation, currentUser?._id);
  const isOnline =
    !selectedConversation.isGroup && otherUser?._id
      ? onlineUserIds.some((id) => id?.toString() === otherUser._id.toString())
      : false;
  const isOtherBlocked = Boolean(
    !selectedConversation.isGroup &&
    otherUser?._id &&
    blockedIds.includes(otherUser._id.toString())
  );

  const e2eeActive = Boolean(
    e2eeStatus.convoId === selectedConversation._id &&
    e2eeStatus.active
  );

  const handleHeaderProfileClick = () => {
    if (selectedConversation.isGroup) {
      onOpenGroupInfo?.();
    } else if (otherUser?._id) {
      onOpenUserProfile?.(otherUser._id);
    }
  };

  return (
    <main
      className="chatwindow-container"
      onClick={() => {
        setActiveToolbarId(null);
        setOpenReactionId(null);
        setContextMenu(null);
      }}
      onDragEnter={(e) => {
        if (isOtherBlocked || !e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragCounterRef.current += 1;
        setIsDragging(true);
      }}
      onDragOver={(e) => {
        if (isOtherBlocked || !e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (isOtherBlocked || !e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragCounterRef.current = 0;
        setIsDragging(false);
        if (isOtherBlocked) return;
        const dropped = e.dataTransfer?.files?.[0];
        if (dropped) handleChosenFile(dropped);
      }}
    >
      {isDragging && (
        <div className="chat-drop-overlay">
          <div className="chat-drop-box">
            <Paperclip size={26} strokeWidth={1.75} />
            <span>Drop a file to send</span>
          </div>
        </div>
      )}
      {/* Top Header */}
      <header className="chatwindow-header">
        <div className="header-left">
          <button
            type="button"
            className="mobile-back-btn"
            onClick={onBack}
            aria-label="Back to chat list"
          >
            <ArrowLeft size={19} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            className="header-avatar-btn"
            onClick={handleHeaderProfileClick}
            aria-label="View profile"
          >
            <Avatar
              name={avatarName}
              src={getChatAvatar(selectedConversation, currentUser?._id)}
              seed={
                selectedConversation.isGroup
                  ? selectedConversation._id
                  : otherUser?._id
              }
              size={40}
              isOnline={isOnline}
              isGroup={selectedConversation.isGroup}
            />
          </button>

          <div className="header-user-info">
            <h3
              className="header-user-name header-group-name"
              onClick={handleHeaderProfileClick}
            >
              {chatName}
            </h3>
            <div className="header-status-indicator">
              {typingUser ? (
                <span className="header-typing-text">
                  {selectedConversation.isGroup
                    ? `${typingUser} is typing...`
                    : 'typing...'}
                </span>
              ) : selectedConversation.isGroup ? (
                <span className="group-members-count">
                  {selectedConversation.members?.length || 0} members
                </span>
              ) : isOnline ? (
                <>
                  <span className="online-dot" />
                  <span className="online-text">Online</span>
                </>
              ) : (
                <span className="offline-text">
                  {formatLastSeen(lastSeenMap[otherUser?._id] || otherUser?.lastSeen)}
                </span>
              )}
              {e2eeActive && (
                <span
                  className="header-e2ee-badge"
                  title={
                    selectedConversation.isGroup
                      ? 'Group text messages are end-to-end encrypted'
                      : '1-to-1 text messages are end-to-end encrypted'
                  }
                  aria-label="End-to-end encrypted"
                >
                  <Lock size={11} strokeWidth={2} />
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right header actions */}
        <div className="header-actions">
          <button
            type="button"
            className={`header-action-btn ${searchOpen ? 'is-active' : ''}`}
            onClick={() => {
              if (searchOpen) {
                setSearchOpen(false);
                setSearchQuery('');
                setSearchResults([]);
                setSearchResultsOpen(false);
              } else {
                setSearchOpen(true);
              }
            }}
            title="Search in chat (Ctrl+F)"
            aria-label="Search in chat"
          >
            <Search size={17} strokeWidth={1.75} />
          </button>

          <div className="header-menu-wrapper" ref={headerMenuRef}>
            <button
              type="button"
              className={`header-action-btn ${headerMenuOpen ? 'is-active' : ''}`}
              onClick={() => setHeaderMenuOpen((prev) => !prev)}
              title={selectedConversation.isGroup ? 'Group options' : 'Chat options'}
              aria-label={selectedConversation.isGroup ? 'Group options' : 'Chat options'}
              aria-expanded={headerMenuOpen}
              aria-haspopup="menu"
            >
              <MoreVertical size={17} strokeWidth={1.75} />
            </button>

            {headerMenuOpen && (
              <div className="header-dropdown-menu" role="menu">
                {selectedConversation.isGroup ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        onOpenGroupInfo?.();
                      }}
                    >
                      <Info size={15} strokeWidth={1.75} />
                      <span>Group info</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        onToggleMute?.(selectedConversation);
                      }}
                    >
                      {selectedConversation.isMuted ? (
                        <Bell size={15} strokeWidth={1.75} />
                      ) : (
                        <BellOff size={15} strokeWidth={1.75} />
                      )}
                      <span>{selectedConversation.isMuted ? 'Unmute chat' : 'Mute chat'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item is-destructive"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        setShowDeleteChatConfirm(true);
                      }}
                    >
                      <Trash2 size={15} strokeWidth={1.75} />
                      <span>Delete chat</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item is-destructive"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        setShowLeaveConfirm(true);
                      }}
                    >
                      <LogOut size={15} strokeWidth={1.75} />
                      <span>Leave group</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        handleHeaderProfileClick();
                      }}
                    >
                      <User size={15} strokeWidth={1.75} />
                      <span>Profile info</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        if (!otherUser?._id) return;
                        if (isOtherBlocked) {
                          onUnblock?.(otherUser._id);
                        } else {
                          setShowBlockConfirm(true);
                        }
                      }}
                    >
                      <Ban size={15} strokeWidth={1.75} />
                      <span>{isOtherBlocked ? 'Unblock' : 'Block'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        onToggleMute?.(selectedConversation);
                      }}
                    >
                      {selectedConversation.isMuted ? (
                        <Bell size={15} strokeWidth={1.75} />
                      ) : (
                        <BellOff size={15} strokeWidth={1.75} />
                      )}
                      <span>{selectedConversation.isMuted ? 'Unmute' : 'Mute'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item is-danger"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        setShowClearConfirm(true);
                      }}
                    >
                      <Eraser size={15} strokeWidth={1.75} />
                      <span>Clear chat</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="header-dropdown-item is-destructive"
                      onClick={() => {
                        setHeaderMenuOpen(false);
                        setShowDeleteChatConfirm(true);
                      }}
                    >
                      <Trash2 size={15} strokeWidth={1.75} />
                      <span>Delete chat</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* In-chat Search Bar & Results Panel */}
      {searchOpen && (
        <div className="chat-search-section">
          <div className="chat-search-bar">
            <Search size={15} strokeWidth={1.75} className="chat-search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              className="chat-search-input"
              placeholder="Search in this chat..."
              value={searchQuery}
              onFocus={() => {
                if (searchResults.length > 0) setSearchResultsOpen(true);
              }}
              onChange={(e) => {
                const val = e.target.value;
                setSearchQuery(val);
                if (val.trim().length < 2) {
                  setSearchResults([]);
                  setSearchResultsOpen(false);
                  setSearching(false);
                } else {
                  setSearching(true);
                  setSearchResultsOpen(true);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchResults.length > 0) {
                  e.preventDefault();
                  handleStepSearch(e.shiftKey ? -1 : 1);
                }
              }}
              autoFocus
            />

            {searchQuery.trim().length >= 2 && !searching && searchResults.length > 0 && (
              <div className="chat-search-nav">
                <span className="chat-search-count">
                  {activeSearchIndex + 1} of {searchResults.length}
                </span>
                <button
                  type="button"
                  className="chat-search-nav-btn"
                  onClick={() => handleStepSearch(-1)}
                  title="Previous match (Shift+Enter)"
                  aria-label="Previous match"
                >
                  <ChevronUp size={15} strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  className="chat-search-nav-btn"
                  onClick={() => handleStepSearch(1)}
                  title="Next match (Enter)"
                  aria-label="Next match"
                >
                  <ChevronDown size={15} strokeWidth={1.75} />
                </button>
              </div>
            )}

            <button
              type="button"
              className="chat-search-close-btn"
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery('');
                setSearchResults([]);
                setSearchResultsOpen(false);
              }}
              aria-label="Close search"
            >
              <X size={16} strokeWidth={1.75} />
            </button>
          </div>

          {searchOpen && searchResultsOpen && searchQuery.trim().length >= 2 && (
            <div className="chat-search-results">
              {searching ? (
                <div className="chat-search-status">Searching...</div>
              ) : searchResults.length === 0 ? (
                <div className="chat-search-status">No messages found</div>
              ) : (
                searchResults.map((resMsg, idx) => {
                  const resSenderId = (resMsg.sender?._id || resMsg.sender)?.toString();
                  const isMyRes =
                    currentUser?._id && resSenderId === currentUser._id.toString();
                  const resSenderName = isMyRes
                    ? 'You'
                    : resMsg.sender?.name || 'Member';

                  return (
                    <div
                      key={resMsg._id}
                      className={`search-result-row ${idx === activeSearchIndex ? 'is-active' : ''}`}
                      onClick={() => {
                        setActiveSearchIndex(idx);
                        setSearchResultsOpen(false);
                        onScrollToMessage?.(resMsg._id);
                      }}
                    >
                      <div className="search-result-top">
                        <span className="search-result-sender">{resSenderName}</span>
                        <span className="search-result-time">
                          {formatSearchTime(resMsg.createdAt)}
                        </span>
                      </div>
                      <p className="search-result-text">
                        {renderSearchMatch(resMsg.text, searchQuery)}
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* Messages Scrollable Area */}
      <div className="messages-area-wrapper">
        <section
          ref={messagesAreaRef}
          className="chatwindow-messages-area"
          onScroll={handleMessagesScroll}
        >
          {loadingOlder && (
            <div className="chat-older-skeletons" aria-label="Loading older messages">
              <div className="chat-skeleton-bubble is-received is-older skeleton-shimmer" />
              <div className="chat-skeleton-bubble is-sent is-older skeleton-shimmer" />
            </div>
          )}

          {messagesLoading ? (
            <div className="chat-skeleton-stream" aria-label="Loading messages">
              <div className="chat-skeleton-bubble is-received skeleton-shimmer" />
              <div className="chat-skeleton-bubble is-received is-short skeleton-shimmer" />
              <div className="chat-skeleton-bubble is-sent skeleton-shimmer" />
              <div className="chat-skeleton-bubble is-received is-wide skeleton-shimmer" />
              <div className="chat-skeleton-bubble is-sent is-short skeleton-shimmer" />
              <div className="chat-skeleton-bubble is-sent skeleton-shimmer" />
            </div>
          ) : messages.length === 0 && !typingUser ? (
            <div className="chat-empty-conversation">
              <div className="chat-empty-icon-wrap">
                <MessageSquare size={24} strokeWidth={1.75} />
              </div>
              <p className="chat-empty-text">No messages yet. Start the conversation below.</p>
            </div>
          ) : (
            <div className="messages-stream">
              {messages.map((message, index) => {
                const messageId = (message._id || message.id || index).toString();
                const previousMessage = index > 0 ? messages[index - 1] : null;
                const nextMessage =
                  index < messages.length - 1 ? messages[index + 1] : null;

                const showDateSeparator = isDifferentDay(
                  message.createdAt,
                  previousMessage?.createdAt
                );
                const dateLabel = getDateSeparatorLabel(message.createdAt);

                // System message row without bubble, ticks, toolbar, or reactions
                if (message.isSystem) {
                  return (
                    <Fragment key={message.tempId || messageId}>
                      {showDateSeparator && dateLabel && (
                        <div className="chat-date-separator">
                          <span className="date-separator-pill">{dateLabel}</span>
                        </div>
                      )}
                      <div id={`msg-${messageId}`} className="system-message-row">
                        <span className="system-message-pill">{message.text}</span>
                      </div>
                    </Fragment>
                  );
                }

                const groupedWithPrev =
                  !showDateSeparator && isSameMessageGroup(previousMessage, message);
                const groupedWithNext =
                  Boolean(nextMessage) &&
                  !isDifferentDay(nextMessage.createdAt, message.createdAt) &&
                  isSameMessageGroup(message, nextMessage);

                const isFirstInGroup = !groupedWithPrev;
                const isLastInGroup = !groupedWithNext;
                const groupPosClass =
                  isFirstInGroup && isLastInGroup
                    ? 'msg-group-single'
                    : isFirstInGroup
                      ? 'msg-group-first'
                      : isLastInGroup
                        ? 'msg-group-last'
                        : 'msg-group-middle';

                const senderId = message.sender?._id || message.sender;
                const senderIdStr = senderId?.toString();
                const isMe = senderIdStr === currentUser?._id?.toString();
                const senderName = message.sender?.name || 'Member';
                const isGroupOther = Boolean(selectedConversation.isGroup && !isMe);

                // Group consecutive messages from the same sender in group chats
                const inRunPrev =
                  isGroupOther &&
                  !showDateSeparator &&
                  isSameSenderRun(previousMessage, message);
                const inRunNext =
                  isGroupOther &&
                  Boolean(nextMessage) &&
                  !isDifferentDay(nextMessage.createdAt, message.createdAt) &&
                  isSameSenderRun(message, nextMessage);
                const isFirstInRun = !inRunPrev;
                const isLastInRun = !inRunNext;
                const runPosClass =
                  isFirstInRun && isLastInRun
                    ? 'group-run-single'
                    : isFirstInRun
                      ? 'group-run-first'
                      : isLastInRun
                        ? 'group-run-last'
                        : 'group-run-middle';

                const memberObj = isGroupOther
                  ? (selectedConversation.members || []).find(
                    (m) => (m?._id || m)?.toString() === senderIdStr
                  )
                  : null;
                const hasCopyableText = Boolean(
                  message.text && message.text.trim() && !message.decryptionFailed
                );
                const highlightChunk =
                  searchOpen && searchQuery.trim().length >= 2
                    ? (chunk) => renderHighlightedChunk(chunk, searchQuery)
                    : undefined;
                const canEdit =
                  isMe &&
                  !message.isDeleted &&
                  !message.attachment &&
                  !message.isEncrypted &&
                  now - new Date(message.createdAt).getTime() < 15 * 60 * 1000;

                // check delivery and read status across active members
                const { isReadByAll, isDeliveredToAll } = getMessageDeliveryState(
                  message,
                  selectedConversation
                );

                // Group reactions by emoji
                const groupedReactions = {};
                if (!message.isDeleted && Array.isArray(message.reactions)) {
                  message.reactions.forEach((r) => {
                    if (!r?.emoji) return;
                    if (!groupedReactions[r.emoji]) {
                      groupedReactions[r.emoji] = { count: 0, hasMine: false };
                    }
                    groupedReactions[r.emoji].count += 1;
                    const reactorId = (r.user?._id || r.user)?.toString();
                    if (currentUser?._id && reactorId === currentUser._id.toString()) {
                      groupedReactions[r.emoji].hasMine = true;
                    }
                  });
                }
                const reactionEntries = Object.entries(groupedReactions);

                // Quoted reply details
                const replyObj = message.replyTo;
                const replyId = replyObj?._id || replyObj;
                const replySenderId = (replyObj?.sender?._id || replyObj?.sender)?.toString();
                const replySenderName =
                  currentUser?._id && replySenderId === currentUser._id.toString()
                    ? 'You'
                    : replyObj?.sender?.name || 'Member';

                const isToolbarActive = activeToolbarId === messageId;
                const isReactionOpen = openReactionId === messageId;
                const isHighlighted = highlightedMsgId === messageId;
                const isTempPending =
                  message.status === 'sending' || message.status === 'failed';
                const isSending = isMe && message.status === 'sending';
                const isFailed = isMe && message.status === 'failed';

                return (
                  <Fragment key={message.tempId || messageId}>
                    {showDateSeparator && dateLabel && (
                      <div className="chat-date-separator">
                        <span className="date-separator-pill">{dateLabel}</span>
                      </div>
                    )}

                    <div
                      id={`msg-${messageId}`}
                      className={`message-wrapper ${isMe ? 'message-sent' : 'message-received'} ${isGroupOther ? `has-group-avatar ${runPosClass}` : groupPosClass} ${isToolbarActive || isReactionOpen ? 'toolbar-active' : ''} ${isHighlighted ? 'message-highlighted' : ''}`}
                    >
                      {isGroupOther && isFirstInRun && (
                        <span
                          className="message-sender-name"
                          style={{ color: getSenderColor(senderIdStr) }}
                        >
                          {senderName}
                        </span>
                      )}

                      <div className="message-bubble-row">
                        {isGroupOther && (
                          <div className="message-avatar-col">
                            {isLastInRun ? (
                              memberObj ? (
                                <button
                                  type="button"
                                  className="message-avatar-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenUserProfile?.(senderIdStr);
                                  }}
                                  aria-label={`View ${memberObj.name || senderName} profile`}
                                >
                                  <Avatar
                                    name={memberObj.name || senderName}
                                    src={memberObj.avatar}
                                    seed={senderIdStr || senderName}
                                    size={32}
                                  />
                                </button>
                              ) : (
                                <Avatar
                                  name={senderName}
                                  seed={senderIdStr || senderName}
                                  size={32}
                                />
                              )
                            ) : (
                              <span className="message-avatar-spacer" aria-hidden="true" />
                            )}
                          </div>
                        )}
                        <div
                          className={`message-bubble ${!message.isDeleted && message.attachment?.kind === 'image' ? 'has-image' : ''} ${isSending ? 'is-sending' : ''}`}
                          onClick={(e) => {
                            if (message.isDeleted || isTempPending) return;
                            e.stopPropagation();
                            setContextMenu(null);
                            setActiveToolbarId((prev) =>
                              prev === messageId ? null : messageId
                            );
                            setOpenReactionId(null);
                          }}
                          onContextMenu={(e) => {
                            if (message.isDeleted || isTempPending) return;
                            e.preventDefault();
                            e.stopPropagation();
                            const x = Math.min(e.clientX, window.innerWidth - 216);
                            const y = Math.min(e.clientY, window.innerHeight - 280);
                            setActiveToolbarId(null);
                            setOpenReactionId(null);
                            setContextMenu({ message, x, y, canEdit, isMe });
                          }}
                        >
                          {!message.isDeleted && message.forwarded && (
                            <div className="message-forwarded-label">
                              <Forward size={12} strokeWidth={1.75} />
                              <span>Forwarded</span>
                            </div>
                          )}

                          {!message.isDeleted && replyObj && (
                            <div
                              className="quoted-message-block"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleJumpToMessage(replyId);
                              }}
                            >
                              <div className="quoted-text-col">
                                <span className="quoted-sender-name">{replySenderName}</span>
                                <span
                                  className={`quoted-message-text ${replyObj.isDeleted ? 'quoted-deleted' : ''}`}
                                >
                                  {replyObj.isDeleted
                                    ? 'This message was deleted'
                                    : getAttachmentPreview(replyObj)}
                                </span>
                              </div>
                              {!replyObj.isDeleted && replyObj.attachment?.kind === 'image' && (
                                <img
                                  src={replyObj.attachment.url}
                                  alt=""
                                  className="quoted-thumb"
                                />
                              )}
                            </div>
                          )}

                          {message.isDeleted ? (
                            <p className="message-deleted-text">This message was deleted</p>
                          ) : message.attachment?.kind === 'image' ? (
                            <>
                              <div
                                className="message-image-wrap"
                                style={
                                  message.attachment.width && message.attachment.height
                                    ? {
                                      aspectRatio: `${message.attachment.width} / ${message.attachment.height}`,
                                    }
                                    : undefined
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openLightboxForMessage(messageId);
                                }}
                              >
                                <img
                                  src={message.attachment.url}
                                  alt={message.attachment.name || 'Photo'}
                                  loading="lazy"
                                  className="message-image"
                                  onLoad={() => {
                                    if (isNearBottomRef.current) {
                                      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
                                    }
                                  }}
                                />
                              </div>
                              {message.text?.trim() && (
                                <p className="message-text message-image-caption">
                                  {renderMessageText(message.text, highlightChunk)}
                                </p>
                              )}
                            </>
                          ) : message.attachment?.kind === 'file' ? (() => {
                            const { label, color } = getFileLabel(message.attachment.name);
                            return (
                              <>
                                <a
                                  href={message.attachment.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  download={message.attachment.name || true}
                                  className="message-file-card"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <span
                                    className="message-file-badge"
                                    style={{ backgroundColor: color }}
                                  >
                                    {label}
                                  </span>
                                  <div className="message-file-info">
                                    <span className="message-file-name">
                                      {message.attachment.name}
                                    </span>
                                    <span className="message-file-meta">
                                      {formatFileSize(message.attachment.size)} · {label}
                                    </span>
                                  </div>
                                  <Download
                                    size={16}
                                    strokeWidth={1.75}
                                    className="message-file-download"
                                  />
                                </a>
                                {message.text?.trim() && (
                                  <p className="message-text message-file-caption">
                                    {renderMessageText(message.text, highlightChunk)}
                                  </p>
                                )}
                              </>
                            );
                          })() : message.attachment?.kind === 'audio' ? (
                            <VoiceMessage attachment={message.attachment} isMine={isMe} />
                          ) : (
                            <p className="message-text">
                              {renderMessageText(message.text, highlightChunk)}
                            </p>
                          )}
                        </div>

                        {!message.isDeleted && !isTempPending && (
                          <div
                            className={`message-toolbar ${isReactionOpen ? 'is-open' : ''}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="toolbar-icon-btn"
                              title="React"
                              aria-label="React"
                              onClick={() =>
                                setOpenReactionId((prev) =>
                                  prev === messageId ? null : messageId
                                )
                              }
                            >
                              <Smile size={15} strokeWidth={1.75} />
                            </button>

                            <button
                              type="button"
                              className="toolbar-icon-btn"
                              title="Reply"
                              aria-label="Reply"
                              onClick={() => {
                                setReplyingTo(message);
                                setEditingMessage(null);
                                setOpenReactionId(null);
                                setActiveToolbarId(null);
                                inputRef.current?.focus();
                              }}
                            >
                              <Reply size={15} strokeWidth={1.75} />
                            </button>

                            <button
                              type="button"
                              className="toolbar-icon-btn"
                              title={
                                message.decryptionFailed
                                  ? 'Cannot forward undecryptable message'
                                  : 'Forward'
                              }
                              aria-label="Forward"
                              disabled={Boolean(message.decryptionFailed)}
                              onClick={() => {
                                onForwardMessage?.(message);
                                setOpenReactionId(null);
                                setActiveToolbarId(null);
                              }}
                            >
                              <Forward size={15} strokeWidth={1.75} />
                            </button>

                            <button
                              type="button"
                              className={`toolbar-icon-btn ${message.isStarred ? 'is-starred' : ''}`}
                              title={message.isStarred ? 'Unstar' : 'Star'}
                              aria-label={message.isStarred ? 'Unstar' : 'Star'}
                              onClick={() => {
                                onToggleStar?.(message._id);
                                setOpenReactionId(null);
                                setActiveToolbarId(null);
                              }}
                            >
                              <Star
                                size={15}
                                strokeWidth={1.75}
                                fill={message.isStarred ? 'currentColor' : 'none'}
                              />
                            </button>

                            {hasCopyableText && (
                              <button
                                type="button"
                                className="toolbar-icon-btn"
                                title={copiedMsgId === messageId ? 'Copied' : 'Copy'}
                                aria-label={copiedMsgId === messageId ? 'Copied' : 'Copy'}
                                onClick={() => handleToolbarCopy(messageId, message.text)}
                              >
                                {copiedMsgId === messageId ? (
                                  <Check size={15} strokeWidth={1.75} />
                                ) : (
                                  <Copy size={15} strokeWidth={1.75} />
                                )}
                              </button>
                            )}

                            {canEdit && (
                              <button
                                type="button"
                                className="toolbar-icon-btn"
                                title="Edit"
                                aria-label="Edit"
                                onClick={() => {
                                  setEditingMessage(message);
                                  setReplyingTo(null);
                                  setInputText(message.text || '');
                                  setOpenReactionId(null);
                                  setActiveToolbarId(null);
                                  requestAnimationFrame(() => {
                                    resizeComposer();
                                    inputRef.current?.focus();
                                  });
                                }}
                              >
                                <Pencil size={15} strokeWidth={1.75} />
                              </button>
                            )}

                            {selectedConversation.isGroup && isMe && (
                              <button
                                type="button"
                                className="toolbar-icon-btn"
                                title="Message info"
                                aria-label="Message info"
                                onClick={() => {
                                  setMessageInfoTarget(message);
                                  setActiveToolbarId(null);
                                  setOpenReactionId(null);
                                }}
                              >
                                <Info size={15} strokeWidth={1.75} />
                              </button>
                            )}

                            {isMe && (
                              <button
                                type="button"
                                className="toolbar-icon-btn toolbar-delete-btn"
                                title="Delete message"
                                aria-label="Delete message"
                                onClick={() => handleDeleteMessage(message._id)}
                              >
                                <Trash2 size={15} strokeWidth={1.75} />
                              </button>
                            )}

                            {isReactionOpen && (
                              <div className="quick-reactions-row">
                                {QUICK_REACTIONS.map((emoji) => (
                                  <button
                                    key={emoji}
                                    type="button"
                                    className="quick-reaction-btn"
                                    onClick={() => handleReact(message._id, emoji)}
                                  >
                                    {emoji}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {isFailed && (
                        <div className="message-failed-bar">
                          <span className="failed-status-text">
                            <AlertCircle size={13} strokeWidth={1.75} />
                            <span>
                              {message.errorText ? `Not sent: ${message.errorText}` : 'Not sent'}
                            </span>
                          </span>
                          <button
                            type="button"
                            className="failed-retry-btn"
                            onClick={() => onRetryMessage?.(message)}
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            className="failed-delete-btn"
                            onClick={() => onDeleteTempMessage?.(message.tempId)}
                          >
                            Delete
                          </button>
                        </div>
                      )}

                      {!message.isDeleted && reactionEntries.length > 0 && (
                        <div className="message-reactions-row">
                          {reactionEntries.map(([emoji, info]) => (
                            <button
                              key={emoji}
                              type="button"
                              className={`reaction-pill ${info.hasMine ? 'reaction-mine' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleReact(message._id, emoji);
                              }}
                            >
                              {emoji} {info.count}
                            </button>
                          ))}
                        </div>
                      )}

                      {((isGroupOther ? isLastInRun : isLastInGroup) ||
                        (!message.isDeleted && !isTempPending && message.isStarred)) && (
                          <span className="message-timestamp">
                            {formatMessageTime(message.createdAt)}
                            {!message.isDeleted && !isTempPending && message.isStarred && (
                              <span className="message-star-tag" title="Starred" aria-label="Starred">
                                <Star size={11} strokeWidth={1.75} fill="currentColor" />
                              </span>
                            )}
                            {!message.isDeleted && message.edited && (
                              <span className="message-edited-tag">edited</span>
                            )}
                            {isMe && !message.isDeleted && !isFailed && (
                              isSending ? (
                                <span
                                  className="delivery-tick"
                                  aria-label="Sending"
                                  title="Sending"
                                >
                                  <Clock size={12} strokeWidth={1.75} />
                                </span>
                              ) : (
                                <span
                                  className={`delivery-tick ${isReadByAll ? 'read-all' : isDeliveredToAll ? 'delivered-all' : ''}`}
                                  aria-label={isReadByAll ? 'Read' : isDeliveredToAll ? 'Delivered' : 'Sent'}
                                  title={isReadByAll ? 'Read' : isDeliveredToAll ? 'Delivered' : 'Sent'}
                                >
                                  {isReadByAll || isDeliveredToAll ? (
                                    <CheckCheck size={14} strokeWidth={1.75} />
                                  ) : (
                                    <Check size={14} strokeWidth={1.75} />
                                  )}
                                </span>
                              )
                            )}
                          </span>
                        )}
                    </div>
                  </Fragment>
                );
              })}

              {/* Live animated typing bubble */}
              {typingUser && (() => {
                const typingMember = selectedConversation.isGroup
                  ? (selectedConversation.members || []).find(
                    (m) => m?.name === typingUser
                  )
                  : null;
                const typingColor = getSenderColor(
                  (typingMember?._id || typingUser)?.toString()
                );
                return (
                  <div
                    className={`message-wrapper message-received ${selectedConversation.isGroup ? 'has-group-avatar group-run-single' : 'msg-group-single'} typing-indicator-row`}
                  >
                    {selectedConversation.isGroup && (
                      <span
                        className="message-sender-name"
                        style={{ color: typingColor }}
                      >
                        {typingUser}
                      </span>
                    )}
                    <div className="message-bubble-row">
                      {selectedConversation.isGroup && (
                        <div className="message-avatar-col">
                          <span className="message-avatar-spacer" aria-hidden="true" />
                        </div>
                      )}
                      <div
                        className="message-bubble typing-bubble"
                        aria-label={`${typingUser} is typing`}
                      >
                        <span className="typing-dot" />
                        <span className="typing-dot" />
                        <span className="typing-dot" />
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div ref={messagesEndRef} />
            </div>
          )}
        </section>

        {/* New messages pill when scrolled up */}
        {newMessagesCount > 0 && !isNearBottom && (
          <button
            type="button"
            className="new-messages-pill"
            onClick={handleScrollToBottom}
          >
            <span>
              {newMessagesCount === 1
                ? '1 new message'
                : `${newMessagesCount} new messages`}
            </span>
            <ChevronDown size={14} strokeWidth={1.75} />
          </button>
        )}

        {/* Round scroll-to-bottom button */}
        {!isNearBottom && (
          <button
            type="button"
            className="scroll-to-bottom-btn"
            onClick={handleScrollToBottom}
            title="Scroll to bottom"
            aria-label="Scroll to bottom"
          >
            <ChevronDown size={18} strokeWidth={1.75} />
          </button>
        )}
      </div>

      {/* Blocked Bar or Floating Composer */}
      {isOtherBlocked ? (
        <div className="chatwindow-blocked-bar">
          <span className="chatwindow-blocked-text">
            You blocked {otherUser?.name || 'this user'}.
          </span>
          <button
            type="button"
            className="chatwindow-unblock-btn"
            onClick={() => onUnblock?.(otherUser._id)}
          >
            Unblock
          </button>
        </div>
      ) : (
        <footer className="chatwindow-input-bar">
          <div className="composer-shell">
            {(editingMessage || replyingTo) && (
              <div className="reply-edit-bar">
                <div className="reply-edit-content">
                  <span className="reply-edit-label">
                    {editingMessage
                      ? 'Editing message'
                      : (replyingTo.sender?._id || replyingTo.sender)?.toString() ===
                        currentUser?._id?.toString()
                        ? 'Replying to You'
                        : `Replying to ${replyingTo.sender?.name || 'Member'}`}
                  </span>
                  <span className="reply-edit-text">
                    {editingMessage
                      ? editingMessage.text
                      : replyingTo.isDeleted
                        ? 'This message was deleted'
                        : getAttachmentPreview(replyingTo)}
                  </span>
                </div>
                {!editingMessage &&
                  !replyingTo.isDeleted &&
                  replyingTo.attachment?.kind === 'image' && (
                    <img
                      src={replyingTo.attachment.url}
                      alt=""
                      className="reply-bar-thumb"
                    />
                  )}
                <button
                  type="button"
                  className="reply-edit-cancel-btn"
                  onClick={() => {
                    if (editingMessage) {
                      setEditingMessage(null);
                      setInputText('');
                      if (inputRef.current) inputRef.current.style.height = 'auto';
                    } else {
                      setReplyingTo(null);
                    }
                  }}
                  aria-label="Cancel"
                >
                  <X size={16} strokeWidth={1.75} />
                </button>
              </div>
            )}

            <form className="message-input-form" onSubmit={handleSubmit}>
              {isRecording || voiceStatus === 'uploading' || voiceStatus === 'failed' ? (
                <VoiceRecorderBar
                  status={isRecording ? 'recording' : voiceStatus}
                  seconds={recordSeconds}
                  levels={recordLevels}
                  uploadProgress={voiceProgress}
                  onCancel={cancelRecording}
                  onSend={handleSendRecording}
                  onRetry={() => uploadAndSendVoice(pendingVoice)}
                  onDiscard={() => {
                    setPendingVoice(null);
                    setVoiceStatus(null);
                    setVoiceProgress(0);
                  }}
                />
              ) : (
                <div className="message-input-wrapper">
                  {emojiPickerOpen && (() => {
                    const emojiQuery = emojiSearch.trim().toLowerCase();
                    const filteredCategoryEmojis = emojiQuery
                      ? EMOJI_CATEGORIES.flatMap((cat) =>
                        cat.items
                          .filter((item) => item.keywords.includes(emojiQuery))
                          .map((item) => item.emoji)
                      )
                      : activeEmojiCategory === 'recent'
                        ? recentEmojis
                        : EMOJI_CATEGORIES.find((c) => c.id === activeEmojiCategory)?.items.map(
                          (item) => item.emoji
                        ) || [];

                    const categoryTabs = [
                      ...(recentEmojis.length > 0
                        ? [{ id: 'recent', label: 'Recent', Icon: Clock }]
                        : []),
                      { id: 'smileys', label: 'Smileys', Icon: Smile },
                      { id: 'gestures', label: 'Gestures', Icon: Hand },
                      { id: 'hearts', label: 'Hearts', Icon: Heart },
                      { id: 'fun', label: 'Fun', Icon: Coffee },
                    ];

                    return (
                      <div
                        className="emoji-picker-popup"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="emoji-picker-search-wrap">
                          <Search size={13} strokeWidth={1.75} className="emoji-search-icon" />
                          <input
                            type="text"
                            className="emoji-picker-search"
                            placeholder="Search emoji..."
                            value={emojiSearch}
                            onChange={(e) => setEmojiSearch(e.target.value)}
                          />
                        </div>

                        {!emojiQuery && (
                          <div className="emoji-category-tabs" role="tablist" aria-label="Emoji categories">
                            {categoryTabs.map(({ id, label, Icon }) => (
                              <button
                                key={id}
                                type="button"
                                role="tab"
                                aria-selected={activeEmojiCategory === id}
                                className={`emoji-category-tab ${activeEmojiCategory === id ? 'is-active' : ''}`}
                                onClick={() => setActiveEmojiCategory(id)}
                                title={label}
                                aria-label={label}
                              >
                                <Icon size={14} strokeWidth={1.75} />
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="emoji-picker-grid">
                          {filteredCategoryEmojis.length === 0 ? (
                            <div className="emoji-picker-empty">No emojis found</div>
                          ) : (
                            filteredCategoryEmojis.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                className="emoji-picker-item"
                                onClick={() => {
                                  recordRecentEmoji(emoji);
                                  setInputText((prev) => {
                                    const next = prev + emoji;
                                    if (!editingMessage && selectedConversation?._id) {
                                      setDraft(selectedConversation._id, next);
                                    }
                                    return next;
                                  });
                                  requestAnimationFrame(() => {
                                    resizeComposer();
                                    inputRef.current?.focus();
                                  });
                                }}
                              >
                                {emoji}
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  <button
                    type="button"
                    className={`emoji-picker-btn ${emojiPickerOpen ? 'is-active' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setAttachMenuOpen(false);
                      setEmojiPickerOpen((prev) => !prev);
                    }}
                    title="Emoji"
                    aria-label="Emoji picker"
                  >
                    <Smile size={19} strokeWidth={1.75} />
                  </button>

                  <button
                    type="button"
                    className={`attach-picker-btn ${attachMenuOpen ? 'is-active' : ''}`}
                    disabled={Boolean(editingMessage)}
                    onClick={(e) => {
                      e.stopPropagation();
                      setEmojiPickerOpen(false);
                      setAttachMenuOpen((prev) => !prev);
                    }}
                    title="Attach photo or document"
                    aria-label="Attach file"
                  >
                    <Paperclip size={18} strokeWidth={1.75} />
                  </button>

                  {attachMenuOpen && (
                    <div
                      className="attach-menu-popup"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="attach-menu-item"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          photoInputRef.current?.click();
                        }}
                      >
                        <ImageIcon size={15} strokeWidth={1.75} />
                        <span>Photo</span>
                      </button>
                      <button
                        type="button"
                        className="attach-menu-item"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          docInputRef.current?.click();
                        }}
                      >
                        <FileText size={15} strokeWidth={1.75} />
                        <span>Document</span>
                      </button>
                    </div>
                  )}

                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    hidden
                    onChange={(e) => {
                      const chosen = e.target.files?.[0];
                      e.target.value = '';
                      handleChosenFile(chosen);
                    }}
                  />
                  <input
                    ref={docInputRef}
                    type="file"
                    accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip"
                    hidden
                    onChange={(e) => {
                      const chosen = e.target.files?.[0];
                      e.target.value = '';
                      handleChosenFile(chosen);
                    }}
                  />

                  <textarea
                    ref={inputRef}
                    rows={1}
                    maxLength={4000}
                    className="message-text-input"
                    placeholder="Type a message..."
                    value={inputText}
                    onChange={handleInputChange}
                    onKeyDown={handleComposerKeyDown}
                    onPaste={handleComposerPaste}
                  />

                  {!inputText.trim() && !editingMessage && typeof MediaRecorder !== 'undefined' ? (
                    <button
                      type="button"
                      className="message-send-btn"
                      onClick={handleStartRecording}
                      title="Record voice message"
                      aria-label="Record voice message"
                    >
                      <Mic size={17} strokeWidth={1.75} />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="message-send-btn"
                      disabled={!inputText.trim()}
                      aria-label="Send message"
                    >
                      <Send size={17} strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              )}
            </form>
          </div>
        </footer>
      )}

      {/* Clear Chat Confirmation Modal (1-to-1 chats only) */}
      {!selectedConversation.isGroup && (
        <ConfirmModal
          isOpen={showClearConfirm}
          title="Clear chat"
          message="Are you sure you want to clear this chat? Your messages will be removed only from your side."
          confirmText="Clear"
          variant="danger"
          onCancel={() => setShowClearConfirm(false)}
          onConfirm={() => {
            if (selectedConversation.isGroup) return;
            setShowClearConfirm(false);
            onClearChat?.(selectedConversation._id);
          }}
        />
      )}

      {/* Delete Chat Confirmation Modal */}
      <ConfirmModal
        isOpen={showDeleteChatConfirm}
        title="Delete chat"
        message={
          selectedConversation.isGroup
            ? 'Delete this chat from your list? Messages will be removed only from your side, and you will remain in the group.'
            : 'Delete this chat from your list? Messages will be removed only from your side.'
        }
        confirmText="Delete"
        variant="danger"
        onCancel={() => setShowDeleteChatConfirm(false)}
        onConfirm={() => {
          setShowDeleteChatConfirm(false);
          onDeleteChat?.(selectedConversation._id);
        }}
      />

      {/* Leave Group Confirmation Modal */}
      <ConfirmModal
        isOpen={showLeaveConfirm}
        title="Leave group"
        message="Leave this group? You will no longer receive messages from it."
        confirmText="Leave"
        variant="danger"
        onCancel={() => setShowLeaveConfirm(false)}
        onConfirm={() => {
          setShowLeaveConfirm(false);
          onLeaveGroup?.(selectedConversation._id);
        }}
      />

      {/* Block User Confirmation Modal */}
      <ConfirmModal
        isOpen={showBlockConfirm}
        title="Block user"
        message={`Block ${otherUser?.name || 'this user'}? They won't be able to send you messages.`}
        confirmText="Block"
        variant="danger"
        onCancel={() => setShowBlockConfirm(false)}
        onConfirm={() => {
          setShowBlockConfirm(false);
          if (otherUser?._id) {
            onBlock?.(otherUser._id);
          }
        }}
      />

      {/* Delete Message Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(deleteMessageId)}
        title="Delete message"
        message="Delete this message for everyone?"
        confirmText="Delete"
        variant="danger"
        onCancel={() => setDeleteMessageId(null)}
        onConfirm={confirmDeleteMessage}
      />

      {/* Right-Click Message Context Menu */}
      {contextMenu && (
        <div
          className="message-context-menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="context-reactions-bar">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="quick-reaction-btn"
                onClick={() => handleReact(contextMenu.message._id, emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>

          {Boolean(contextMenu.message.text && contextMenu.message.text.trim()) &&
            !contextMenu.message.decryptionFailed && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => handleCopyMessageText(contextMenu.message.text)}
            >
              <Copy size={14} strokeWidth={1.75} />
              <span>Copy text</span>
            </button>
          )}

          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              setReplyingTo(contextMenu.message);
              setEditingMessage(null);
              setContextMenu(null);
              inputRef.current?.focus();
            }}
          >
            <Reply size={14} strokeWidth={1.75} />
            <span>Reply</span>
          </button>

          <button
            type="button"
            className="context-menu-item"
            disabled={Boolean(contextMenu.message.decryptionFailed)}
            title={
              contextMenu.message.decryptionFailed
                ? 'Cannot forward undecryptable message'
                : 'Forward'
            }
            onClick={() => {
              onForwardMessage?.(contextMenu.message);
              setContextMenu(null);
            }}
          >
            <Forward size={14} strokeWidth={1.75} />
            <span>Forward</span>
          </button>

          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onToggleStar?.(contextMenu.message._id);
              setContextMenu(null);
            }}
          >
            <Star
              size={14}
              strokeWidth={1.75}
              fill={contextMenu.message.isStarred ? 'currentColor' : 'none'}
            />
            <span>{contextMenu.message.isStarred ? 'Unstar' : 'Star'}</span>
          </button>

          {selectedConversation.isGroup && contextMenu.isMe && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                setMessageInfoTarget(contextMenu.message);
                setContextMenu(null);
              }}
            >
              <Info size={14} strokeWidth={1.75} />
              <span>Message info</span>
            </button>
          )}

          {contextMenu.canEdit && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                setEditingMessage(contextMenu.message);
                setReplyingTo(null);
                setInputText(contextMenu.message.text || '');
                setContextMenu(null);
                requestAnimationFrame(() => {
                  resizeComposer();
                  inputRef.current?.focus();
                });
              }}
            >
              <Pencil size={14} strokeWidth={1.75} />
              <span>Edit</span>
            </button>
          )}

          {contextMenu.isMe && (
            <button
              type="button"
              className="context-menu-item danger"
              onClick={() => {
                const id = contextMenu.message._id;
                setContextMenu(null);
                handleDeleteMessage(id);
              }}
            >
              <Trash2 size={14} strokeWidth={1.75} />
              <span>Delete</span>
            </button>
          )}
        </div>
      )}

      {/* Group Message Read & Delivery Info Modal */}
      {messageInfoTarget && selectedConversation.isGroup && (() => {
        const myIdStr = currentUser?._id?.toString();
        const otherMembers = (selectedConversation.members || []).filter(
          (m) => (m?._id || m)?.toString() !== myIdStr
        );
        const readSet = new Set(
          (messageInfoTarget.readBy || []).map((id) => (id?._id || id)?.toString())
        );
        const deliveredSet = new Set(
          (messageInfoTarget.deliveredTo || []).map((id) => (id?._id || id)?.toString())
        );

        const readMembers = otherMembers.filter((m) =>
          readSet.has((m?._id || m)?.toString())
        );
        const deliveredOnlyMembers = otherMembers.filter((m) => {
          const id = (m?._id || m)?.toString();
          return !readSet.has(id) && deliveredSet.has(id);
        });
        const pendingCount = Math.max(
          otherMembers.length - readMembers.length - deliveredOnlyMembers.length,
          0
        );

        return (
          <div className="modal-backdrop" onClick={() => setMessageInfoTarget(null)}>
            <div
              className="modal-card modal-card-sm"
              role="dialog"
              aria-modal="true"
              aria-label="Message Info"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h3 className="modal-title">Message Info</h3>
                <button
                  type="button"
                  className="modal-close-btn"
                  onClick={() => setMessageInfoTarget(null)}
                  aria-label="Close dialog"
                >
                  <X size={18} strokeWidth={1.75} />
                </button>
              </div>

              <div className="modal-body msg-info-body">
                <div className="msg-info-preview">
                  <p className="msg-info-preview-text">
                    {getAttachmentPreview(messageInfoTarget)}
                  </p>
                  <span className="msg-info-preview-time">
                    {formatMessageTime(messageInfoTarget.createdAt)}
                  </span>
                </div>

                <div className="msg-info-section">
                  <div className="msg-info-section-title">
                    <CheckCheck size={14} strokeWidth={1.75} className="msg-info-read-icon" />
                    <span>Read by ({readMembers.length})</span>
                  </div>
                  {readMembers.length === 0 ? (
                    <p className="msg-info-empty">No one has read this yet</p>
                  ) : (
                    readMembers.map((m) => {
                      const mid = (m?._id || m)?.toString();
                      return (
                        <div key={mid} className="msg-info-member">
                          <Avatar name={m.name} src={m.avatar} seed={mid || m.name} size={30} />
                          <span className="msg-info-member-name">{m.name || 'Member'}</span>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="msg-info-section">
                  <div className="msg-info-section-title">
                    <CheckCheck size={14} strokeWidth={1.75} className="msg-info-delivered-icon" />
                    <span>Delivered to ({deliveredOnlyMembers.length})</span>
                  </div>
                  {deliveredOnlyMembers.length === 0 ? (
                    <p className="msg-info-empty">
                      {pendingCount === 0
                        ? 'All members have already read this'
                        : 'No pending deliveries read yet'}
                    </p>
                  ) : (
                    deliveredOnlyMembers.map((m) => {
                      const mid = (m?._id || m)?.toString();
                      return (
                        <div key={mid} className="msg-info-member">
                          <Avatar name={m.name} src={m.avatar} seed={mid || m.name} size={30} />
                          <span className="msg-info-member-name">{m.name || 'Member'}</span>
                        </div>
                      );
                    })
                  )}
                </div>

                {pendingCount > 0 && (
                  <p className="msg-info-pending-note">
                    Waiting delivery to {pendingCount}{' '}
                    {pendingCount === 1 ? 'member' : 'members'}
                  </p>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Attachment Preview & Upload Modal */}
      {pendingFile && (
        <AttachmentPreviewModal
          file={pendingFile}
          onSend={handleSendAttachment}
          onClose={() => setPendingFile(null)}
          onNotify={onNotify}
        />
      )}

      {/* Fullscreen Image Lightbox */}
      {lightboxIndex !== null && (
        <ImageLightbox
          images={chatImages}
          initialIndex={lightboxIndex}
          currentUserId={currentUser?._id}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </main>
  );
}

export default ChatWindow;
