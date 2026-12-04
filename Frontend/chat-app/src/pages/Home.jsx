import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import api from '../api/api';
import { connectSocket, disconnectSocket } from '../socket';
import Sidebar from '../components/Sidebar';
import ChatWindow from '../components/ChatWindow';
import NewChatModal from '../components/NewChatModal';
import NewGroupModal from '../components/NewGroupModal';
import GroupInfoModal from '../components/GroupInfoModal';
import AddMembersModal from '../components/AddMembersModal';
import MyProfileModal from '../components/MyProfileModal';
import UserProfileModal from '../components/UserProfileModal';
import ForwardModal from '../components/ForwardModal';
import StarredMessagesModal from '../components/StarredMessagesModal';
import Toast from '../components/Toast';
import ConnectionBanner from '../components/ConnectionBanner';
import { clearDrafts, setDraft } from '../utils/draftStore';
import { readStoredUser, hydrateSessionUser } from '../utils/authHelpers';
import { getStoredTheme, applyTheme } from '../utils/themeHelpers';
import { getAttachmentPreview } from '../utils/fileHelpers';
import {
  getPushPreference,
  registerPushSubscription,
  unsubscribePush,
  isValidChatId,
  PENDING_CHAT_STORAGE_KEY,
} from '../utils/pushNotifications';
import {
  ensureUserKeys,
  encryptTextForConversation,
  decryptMessageRecord,
  decryptConversationRecord,
  decryptConversationList,
  clearE2eeMemoryCaches,
  invalidateConversationKeyCache,
} from '../crypto/e2ee';
import {
  unlockSessionWithPassword,
  clearKeyBackupMemory,
} from '../crypto/keyBackup';
import notificationSound from '../assets/text_message.mp3';
import './Home.css';

// Decrypt a list of messages (and their replyTo targets) for a conversation
const decryptMessagesList = async (list, conversation, myUserId) => {
  if (!Array.isArray(list) || list.length === 0) return [];
  return Promise.all(list.map((msg) => decryptMessageRecord(msg, conversation, myUserId)));
};

// Home page component
function Home() {
  const navigate = useNavigate();
  const location = useLocation();

  // keep logged-in user profile in state so profile edits re-render UI
  const [currentUser, setCurrentUser] = useState(() => readStoredUser());
  const currentUserRef = useRef(currentUser);
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const [keyState, setKeyState] = useState({
    status: 'checking',
    backup: null,
    serverPublicKey: null,
    error: '',
  });
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const isMountedRef = useRef(true);
  const verifyTimerRef = useRef(null);
  const verifyRunIdRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (verifyTimerRef.current) {
        clearTimeout(verifyTimerRef.current);
        verifyTimerRef.current = null;
      }
    };
  }, []);

  const verifyUserKeys = useCallback(async () => {
    const userId = currentUserRef.current?._id;
    if (!userId) return;

    const runId = ++verifyRunIdRef.current;
    if (verifyTimerRef.current) {
      clearTimeout(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }

    const startedAt = Date.now();
    setKeyState((prev) => ({ ...prev, status: 'checking', error: '' }));

    let nextState;
    try {
      const result = await ensureUserKeys(userId);
      if (result.status === 'needs_backup') {
        nextState = {
          status: 'needs_backup',
          backup: result.backup,
          serverPublicKey: result.serverPublicKey,
          error: '',
        };
      } else if (result.status === 'needs_setup') {
        nextState = {
          status: 'needs_setup',
          backup: null,
          serverPublicKey: null,
          error: '',
        };
      } else {
        nextState = {
          status: 'ready',
          backup: null,
          serverPublicKey: null,
          error: '',
        };
      }
    } catch (keyError) {
      nextState = {
        status: 'error',
        backup: null,
        serverPublicKey: null,
        error:
          keyError?.response?.data?.message ||
          keyError?.message ||
          'Failed to verify encryption keys.',
      };
    }

    if (!isMountedRef.current || verifyRunIdRef.current !== runId) return;

    const elapsed = Date.now() - startedAt;
    const remaining = Math.max(0, 900 - elapsed);

    if (remaining > 0) {
      verifyTimerRef.current = setTimeout(() => {
        verifyTimerRef.current = null;
        if (!isMountedRef.current || verifyRunIdRef.current !== runId) return;
        setKeyState(nextState);
      }, remaining);
    } else {
      setKeyState(nextState);
    }
  }, []);

  // Hydrate missing/corrupted stored user via /api/auth/me, then verify E2EE keys
  useEffect(() => {
    let active = true;

    if (currentUser?._id) {
      verifyUserKeys();
      return () => {
        active = false;
      };
    }

    hydrateSessionUser().then((result) => {
      if (!active) return;
      if (result.status === 'ok' && result.user) {
        setCurrentUser(result.user);
        return;
      }
      disconnectSocket();
      navigate('/login', { replace: true });
    });

    return () => {
      active = false;
    };
  }, [currentUser?._id, verifyUserKeys, navigate]);

  // state: conversations list and active conversation
  const [conversations, setConversations] = useState([]);
  const [conversationsLoading, setConversationsLoading] = useState(true);
  const [selectedConversation, setSelectedConversation] = useState(null);
  const selectedConversationRef = useRef(selectedConversation);
  const socketRef = useRef(null);

  useEffect(() => {
    selectedConversationRef.current = selectedConversation;
  }, [selectedConversation]);

  // state: messages in active conversation and pagination
  const [messages, setMessages] = useState([]);
  const [loadedConversationId, setLoadedConversationId] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [highlightedMsgId, setHighlightedMsgId] = useState(null);

  // state: online user ids and last seen map
  const [onlineUserIds, setOnlineUserIds] = useState([]);
  const [lastSeenMap, setLastSeenMap] = useState({});

  // state: typing indicator
  const [typingInfo, setTypingInfo] = useState(null);

  // typing timeout and highlight refs
  const typingTimerRef = useRef(null);
  const highlightTimerRef = useRef(null);
  const messagesRef = useRef(messages);
  const hasMoreRef = useRef(hasMore);
  const loadingOlderRef = useRef(false);

  // modals visibility, toast, and socket connection state
  const [isNewChatOpen, setIsNewChatOpen] = useState(false);
  const [isNewGroupOpen, setIsNewGroupOpen] = useState(false);
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [addMembersOpen, setAddMembersOpen] = useState(false);
  const [myProfileOpen, setMyProfileOpen] = useState(false);
  const [profileUserId, setProfileUserId] = useState(null);
  const [forwardingMessage, setForwardingMessage] = useState(null);
  const [starredOpen, setStarredOpen] = useState(false);
  const pendingScrollRef = useRef(null);
  const scrollToMessageRef = useRef(null);
  const [blockedIds, setBlockedIds] = useState([]);
  const [socket, setSocket] = useState(null);
  const [socketStatus, setSocketStatus] = useState('connecting');
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const hasConnectedRef = useRef(false);
  const restoredTimerRef = useRef(null);
  const [theme, setTheme] = useState(() => getStoredTheme());
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);

  // Apply and persist theme preference
  const handleChangeTheme = useCallback((nextTheme) => {
    applyTheme(nextTheme);
    setTheme(nextTheme);
  }, []);

  // Re-apply system theme automatically when OS preference changes
  useEffect(() => {
    if (theme !== 'system' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const handleMediaChange = () => applyTheme('system');
    media.addEventListener('change', handleMediaChange);
    return () => media.removeEventListener('change', handleMediaChange);
  }, [theme]);

  // Global keyboard shortcuts: Ctrl+K for sidebar search, Ctrl+F for in-chat search
  useEffect(() => {
    const handleShortcut = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('focus-sidebar-search'));
      } else if (key === 'f' && selectedConversationRef.current?._id) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('open-chat-search'));
      }
    };
    document.addEventListener('keydown', handleShortcut);
    return () => document.removeEventListener('keydown', handleShortcut);
  }, []);

  // show auto-dismissing toast banner
  const showToast = useCallback((message, type = 'error') => {
    if (!message) return;
    setToast({ message, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 3500);
  }, []);

  // audio instance for message notifications
  const audioRef = useRef(new Audio(notificationSound));

  // state: notification sound enabled
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('soundOn') !== 'false');
  const soundOnRef = useRef(soundOn);

  // keep soundOn ref synced with state
  useEffect(() => {
    soundOnRef.current = soundOn;
  }, [soundOn]);

  // toggle sound preference
  const handleToggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      localStorage.setItem('soundOn', next.toString());
      soundOnRef.current = next;
      return next;
    });
  };

  // keep conversations, messages, and hasMore refs synced
  const conversationsRef = useRef(conversations);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  // request notification permission once on first user click
  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'default') return;

    const handleFirstClick = () => {
      Notification.requestPermission();
    };

    document.addEventListener('click', handleFirstClick, { once: true });
    return () => {
      document.removeEventListener('click', handleFirstClick);
    };
  }, []);

  // Silently refresh push subscription for the logged-in user when preference is ON
  useEffect(() => {
    if (!currentUser?._id) return;
    if (!getPushPreference(currentUser._id)) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

    registerPushSubscription().catch(() => {});
  }, [currentUser?._id]);

  // Track refs needed by service worker messaging and deep links
  const keyStatusRef = useRef(keyState.status);
  const conversationsLoadingRef = useRef(conversationsLoading);
  const pendingChatIdRef = useRef(null);
  const handleSelectConversationRef = useRef(null);

  useEffect(() => {
    keyStatusRef.current = keyState.status;
  }, [keyState.status]);

  useEffect(() => {
    conversationsLoadingRef.current = conversationsLoading;
  }, [conversationsLoading]);

  // Listen for service worker active-chat queries and notification deep-link clicks
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    const handleSwMessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'GET_ACTIVE_CHAT') {
        const reply = {
          conversationId: selectedConversationRef.current?._id?.toString() || null,
          visible: document.visibilityState === 'visible',
          focused: document.hasFocus(),
        };
        if (event.ports && event.ports[0]) {
          event.ports[0].postMessage(reply);
        }
        return;
      }

      if (msg.type === 'OPEN_CHAT' && isValidChatId(msg.conversationId)) {
        const targetId = msg.conversationId.trim();
        if (keyStatusRef.current === 'ready' && !conversationsLoadingRef.current) {
          const matched = conversationsRef.current.find(
            (c) => (c._id || c.id)?.toString() === targetId
          );
          if (matched) {
            handleSelectConversationRef.current?.(matched);
            return;
          }
          api
            .get('/conversations')
            .then((res) => {
              const list = Array.isArray(res.data) ? res.data : [];
              return decryptConversationList(list, currentUserRef.current?._id);
            })
            .then((decrypted) => {
              setConversations(decrypted);
              const found = decrypted.find((c) => (c._id || c.id)?.toString() === targetId);
              if (found) {
                handleSelectConversationRef.current?.(found);
              }
            })
            .catch(() => {});
        } else {
          pendingChatIdRef.current = targetId;
        }
      }
    };

    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, []);

  // Apply ?chat=<id> or post-login/SW deep link after E2EE keys and conversations are ready
  useEffect(() => {
    if (keyState.status !== 'ready' || conversationsLoading) return;

    const params = new URLSearchParams(location.search);
    const hasChatParam = params.has('chat');
    const urlChatId = params.get('chat');

    let storedChatId = null;
    try {
      storedChatId = sessionStorage.getItem(PENDING_CHAT_STORAGE_KEY);
      if (storedChatId) {
        sessionStorage.removeItem(PENDING_CHAT_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }

    const candidateId = [urlChatId, pendingChatIdRef.current, storedChatId].find(isValidChatId);
    pendingChatIdRef.current = null;

    if (candidateId) {
      const targetId = candidateId.trim();
      const matched = conversationsRef.current.find(
        (c) => (c._id || c.id)?.toString() === targetId
      );
      if (matched) {
        handleSelectConversationRef.current?.(matched);
      } else {
        api
          .get('/conversations')
          .then((res) => {
            const list = Array.isArray(res.data) ? res.data : [];
            return decryptConversationList(list, currentUserRef.current?._id);
          })
          .then((decrypted) => {
            setConversations(decrypted);
            const found = decrypted.find((c) => (c._id || c.id)?.toString() === targetId);
            if (found) {
              handleSelectConversationRef.current?.(found);
            }
          })
          .catch(() => {});
      }
    }

    if (hasChatParam) {
      params.delete('chat');
      const nextSearch = params.toString();
      navigate(nextSearch ? `/home?${nextSearch}` : '/home', { replace: true });
    }
  }, [keyState.status, conversationsLoading, location.search, navigate]);

  // update document title with unread count from active unmuted chats only
  useEffect(() => {
    const totalUnread = conversations.reduce(
      (sum, convo) => sum + (convo.isMuted || convo.isArchived ? 0 : convo.unreadCount || 0),
      0
    );
    document.title = totalUnread > 0 ? `(${totalUnread}) Chat App` : 'Chat App';
  }, [conversations]);

  // fetch user conversations on load once encryption key is ready
  useEffect(() => {
    if (keyState.status !== 'ready') return;

    const fetchConversations = async () => {
      try {
        const response = await api.get('/conversations');
        const list = Array.isArray(response.data) ? response.data : [];
        const seen = new Set();
        const uniqueList = list.filter((c) => {
          const id = (c._id || c.id)?.toString();
          if (!id || seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        const decryptedList = await decryptConversationList(
          uniqueList,
          currentUserRef.current?._id
        );
        setConversations(decryptedList);
      } catch (error) {
        console.error('Failed to load conversations:', error);
      } finally {
        setConversationsLoading(false);
      }
    };

    fetchConversations();

    // Load blocked user ids on startup
    api
      .get('/users/blocked')
      .then((res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        setBlockedIds(list.map((u) => (u._id || u)?.toString()).filter(Boolean));
      })
      .catch(() => { });
  }, [keyState.status]);

  // connect socket and listen for real-time events once encryption key is ready
  useEffect(() => {
    if (keyState.status !== 'ready') return;

    const token = localStorage.getItem('token');
    if (!token) return;

    const activeSocket = connectSocket(token);
    socketRef.current = activeSocket;

    // Sync conversations and open chat messages after a socket reconnect
    const syncAfterReconnect = async () => {
      try {
        const convoRes = await api.get('/conversations');
        const list = Array.isArray(convoRes.data) ? convoRes.data : [];
        const seen = new Set();
        const uniqueList = list.filter((c) => {
          const id = (c._id || c.id)?.toString();
          if (!id || seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        const decryptedList = await decryptConversationList(
          uniqueList,
          currentUserRef.current?._id
        );
        setConversations(decryptedList);

        const blockedRes = await api.get('/users/blocked');
        const blockedList = Array.isArray(blockedRes.data) ? blockedRes.data : [];
        setBlockedIds(blockedList.map((u) => (u._id || u)?.toString()).filter(Boolean));

        const activeId = selectedConversationRef.current?._id?.toString();
        if (activeId) {
          const matched = decryptedList.find((c) => (c._id || c.id)?.toString() === activeId);
          if (matched) setSelectedConversation(matched);

          const msgRes = await api.get(`/messages/${activeId}`);
          if (selectedConversationRef.current?._id?.toString() !== activeId) return;
          const rawFetched = Array.isArray(msgRes.data) ? msgRes.data : [];
          const convoForDecrypt = matched || selectedConversationRef.current;
          const fetched = await decryptMessagesList(
            rawFetched,
            convoForDecrypt,
            currentUserRef.current?._id
          );
          if (selectedConversationRef.current?._id?.toString() !== activeId) return;

          setMessages((prev) => {
            const fetchedClientIds = new Set(fetched.map((m) => m.clientId).filter(Boolean));
            const byId = new Map();
            prev.forEach((m) => {
              if (m.tempId && fetchedClientIds.has(m.clientId)) return;
              const id = (m._id || m.id)?.toString();
              if (id) byId.set(id, m);
            });
            fetched.forEach((m) => {
              const id = (m._id || m.id)?.toString();
              if (!id) return;
              const existing = byId.get(id);
              byId.set(id, existing?.tempId ? { ...m, tempId: existing.tempId } : m);
            });
            return Array.from(byId.values()).sort(
              (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
            );
          });

          activeSocket.emit('markAsRead', { conversationId: activeId });
          setConversations((prev) =>
            prev.map((c) =>
              (c._id || c.id)?.toString() === activeId ? { ...c, unreadCount: 0 } : c
            )
          );
          setSelectedConversation((prev) =>
            prev && (prev._id || prev.id)?.toString() === activeId
              ? { ...prev, unreadCount: 0 }
              : prev
          );
        }
      } catch {
        // Ignore reconnect sync errors
      }
    };

    Promise.resolve().then(() => {
      setSocket(activeSocket);
      if (activeSocket.connected) {
        hasConnectedRef.current = true;
        setSocketStatus('online');
        setConnectionStatus('connected');
      }
    });

    // socket connection lifecycle status
    activeSocket.on('connect', () => {
      setSocketStatus('online');
      if (hasConnectedRef.current) {
        setConnectionStatus('restored');
        if (restoredTimerRef.current) clearTimeout(restoredTimerRef.current);
        restoredTimerRef.current = setTimeout(() => {
          setConnectionStatus('connected');
        }, 1500);
        syncAfterReconnect();
      } else {
        hasConnectedRef.current = true;
        setConnectionStatus('connected');
      }
    });

    activeSocket.on('disconnect', (reason) => {
      setSocketStatus('offline');
      if (reason === 'io client disconnect') return;
      if (restoredTimerRef.current) clearTimeout(restoredTimerRef.current);
      setConnectionStatus('reconnecting');
    });

    activeSocket.on('connect_error', (error) => {
      if (error?.message === 'Invalid token') {
        disconnectSocket();
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        navigate('/login');
        return;
      }
      setSocketStatus('offline');
      if (hasConnectedRef.current) {
        setConnectionStatus('reconnecting');
      }
    });

    // Wake socket when browser regains network or returns to foreground
    const handleOnline = () => {
      if (!activeSocket.connected) activeSocket.connect();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !activeSocket.connected) {
        activeSocket.connect();
      }
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // online users update
    activeSocket.on('onlineUsers', (userIds) => {
      setOnlineUserIds(userIds);
    });

    // new conversation event (e.g. newly created groups)
    activeSocket.on('newConversation', async (newConversation) => {
      const preparedConversation = await decryptConversationRecord(
        newConversation,
        currentUserRef.current?._id
      );

      setConversations((prevConversations) => {
        const alreadyExists = prevConversations.some(
          (c) => c._id === preparedConversation._id
        );
        if (alreadyExists) return prevConversations;

        const groupWithUnread = {
          ...preparedConversation,
          unreadCount: 0,
        };

        return [groupWithUnread, ...prevConversations];
      });
    });

    // incoming live messages (1-to-1 and groups)
    activeSocket.on('newMessage', async (incomingMessage, ack) => {
      // acknowledge delivery to server
      if (typeof ack === 'function') {
        ack({ received: true });
      }

      // System messages: append if open, update lastMessage & move to top, no unread/sound/markAsRead
      if (incomingMessage.isSystem) {
        const activeConvo = selectedConversationRef.current;
        const isCurrentChat = activeConvo && incomingMessage.conversationId === activeConvo._id;
        if (isCurrentChat) {
          setMessages((prevMessages) => {
            const alreadyExists = prevMessages.some(
              (msg) => (msg._id || msg.id) === (incomingMessage._id || incomingMessage.id)
            );
            if (alreadyExists) return prevMessages;
            return [...prevMessages, incomingMessage];
          });
        }

        setConversations((prevConversations) => {
          const targetId = incomingMessage.conversationId;
          const targetConvo = prevConversations.find((c) => c._id === targetId);
          if (!targetConvo) {
            api
              .get('/conversations')
              .then((res) => {
                const list = Array.isArray(res.data) ? res.data : [];
                return decryptConversationList(list, currentUserRef.current?._id);
              })
              .then((decrypted) => {
                setConversations(decrypted);
              })
              .catch((err) => console.error('Failed to reload conversations:', err));
            return prevConversations;
          }

          const updatedConvo = {
            ...targetConvo,
            lastMessage: incomingMessage,
            updatedAt: incomingMessage.createdAt || new Date().toISOString(),
          };
          const remaining = prevConversations.filter((c) => c._id !== targetId);
          return [updatedConvo, ...remaining];
        });
        return;
      }

      const knownConvo =
        conversationsRef.current.find((c) => c._id === incomingMessage.conversationId) ||
        (selectedConversationRef.current?._id === incomingMessage.conversationId
          ? selectedConversationRef.current
          : null);

      const decryptedIncoming = await decryptMessageRecord(
        incomingMessage,
        knownConvo,
        currentUserRef.current?._id
      );

      const activeConvo = selectedConversationRef.current;
      const isCurrentChat = activeConvo && decryptedIncoming.conversationId === activeConvo._id;

      const incomingWithStar = {
        ...decryptedIncoming,
        isStarred: Boolean(decryptedIncoming.isStarred),
      };

      // if message belongs to currently open chat
      if (isCurrentChat) {
        setMessages((prevMessages) => {
          const alreadyExists = prevMessages.some(
            (msg) => (msg._id || msg.id) === (incomingWithStar._id || incomingWithStar.id)
          );
          if (alreadyExists) return prevMessages;
          return [...prevMessages, incomingWithStar];
        });

        // mark as read via socket
        activeSocket.emit('markAsRead', { conversationId: incomingWithStar.conversationId });
      }

      const myIdStr = currentUserRef.current?._id?.toString();
      const msgSenderStr = (incomingWithStar.sender?._id || incomingWithStar.sender)?.toString();
      const isFromOther = Boolean(msgSenderStr && msgSenderStr !== myIdStr);

      // update sidebar conversation list, unread count, and unarchive on unmuted incoming messages
      setConversations((prevConversations) => {
        const targetId = incomingWithStar.conversationId;
        const targetConvo = prevConversations.find((c) => c._id === targetId);

        if (targetConvo) {
          const updatedUnreadCount = isCurrentChat
            ? 0
            : (targetConvo.unreadCount || 0) + 1;
          const shouldUnarchive = isFromOther && !targetConvo.isMuted;

          const updatedConvo = {
            ...targetConvo,
            lastMessage: incomingWithStar,
            unreadCount: updatedUnreadCount,
            isArchived: shouldUnarchive ? false : Boolean(targetConvo.isArchived),
            updatedAt: incomingWithStar.createdAt || new Date().toISOString(),
          };

          const remaining = prevConversations.filter((c) => c._id !== targetId);
          return [updatedConvo, ...remaining];
        } else {
          api
            .get('/conversations')
            .then((res) => {
              const list = Array.isArray(res.data) ? res.data : [];
              return decryptConversationList(list, currentUserRef.current?._id);
            })
            .then((decrypted) => {
              setConversations(decrypted);
            })
            .catch((err) => console.error('Failed to reload conversations:', err));

          return prevConversations;
        }
      });

      // sender check: do not play sound or show notification for messages I sent myself or muted chats
      const myId = currentUserRef.current?._id;
      const senderId = (incomingWithStar.sender?._id || incomingWithStar.sender)?.toString();
      const isMyMessage = Boolean(myId && senderId === myId.toString());
      const targetConvo = conversationsRef.current.find(
        (c) => c._id === incomingWithStar.conversationId
      );
      const isMutedChat = Boolean(targetConvo?.isMuted);

      if (!isMyMessage && !isMutedChat) {
        // play notification sound if chat is not open or tab is hidden, and sound is on
        if ((!isCurrentChat || document.hidden) && soundOnRef.current) {
          audioRef.current.currentTime = 0;
          audioRef.current.play().catch(() => { });
        }

        // browser notification when tab is hidden
        if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          const senderName = incomingWithStar.sender?.name || 'Someone';
          const isGroup = targetConvo?.isGroup;
          const title = isGroup ? targetConvo.name || 'Group' : senderName;
          const messagePreview = getAttachmentPreview(incomingWithStar) || 'Sent a message';
          const body = isGroup ? `${senderName}: ${messagePreview}` : messagePreview;
          const tag = targetConvo?._id ? `chat-${targetConvo._id}` : 'chat-general';
          const notification = new Notification(title, { body, tag });
          notification.onclick = () => {
            window.focus();
            if (targetConvo) {
              const targetId = targetConvo._id;
              setSelectedConversation({ ...targetConvo, unreadCount: 0 });
              setConversations((prev) =>
                prev.map((c) => (c._id === targetId ? { ...c, unreadCount: 0 } : c))
              );
              activeSocket.emit('markAsRead', { conversationId: targetId });
            }
            notification.close();
          };
        }
      }
    });

    // typing indicator from others
    activeSocket.on('typing', ({ conversationId, name }) => {
      setTypingInfo({ conversationId, name });

      // restart 3 second timer that clears typing indicator
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      typingTimerRef.current = setTimeout(() => {
        setTypingInfo(null);
      }, 3000);
    });

    // stop typing from others
    activeSocket.on('stopTyping', () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      setTypingInfo(null);
    });

    // message delivery confirmation
    activeSocket.on('messageDelivered', ({ messageId, userId }) => {
      setMessages((prevMessages) =>
        prevMessages.map((msg) => {
          const currentId = msg._id || msg.id;
          if (currentId?.toString() === messageId?.toString()) {
            const existingDelivered = msg.deliveredTo || [];
            const alreadyIn = existingDelivered.some(
              (id) => (id?._id || id)?.toString() === userId.toString()
            );
            if (alreadyIn) return msg;
            return {
              ...msg,
              deliveredTo: [...existingDelivered, userId],
            };
          }
          return msg;
        })
      );
    });

    // message read confirmation
    activeSocket.on('messagesRead', ({ conversationId, userId }) => {
      if (!conversationId || !userId) return;
      if (selectedConversationRef.current?._id?.toString() !== conversationId.toString()) {
        return;
      }
      const readerId = userId.toString();
      setMessages((prevMessages) =>
        prevMessages.map((msg) => {
          const existingRead = msg.readBy || [];
          const alreadyIn = existingRead.some(
            (id) => (id?._id || id)?.toString() === readerId
          );
          if (alreadyIn) return msg;
          return {
            ...msg,
            readBy: [...existingRead, readerId],
          };
        })
      );
    });

    // update conversation on group rename, member changes, or admin promotion
    activeSocket.on('conversationUpdated', async (updatedConvo) => {
      const updatedId = (updatedConvo._id || updatedConvo.id)?.toString();
      if (updatedId) {
        invalidateConversationKeyCache(updatedId);
      }
      const decryptedConvo = await decryptConversationRecord(
        updatedConvo,
        currentUserRef.current?._id
      );

      setConversations((prev) =>
        prev.map((c) =>
          (c._id || c.id)?.toString() === updatedId
            ? {
              ...decryptedConvo,
              unreadCount: c.unreadCount || 0,
              isPinned: c.isPinned ?? false,
              isMuted: c.isMuted ?? false,
              isArchived: c.isArchived ?? false,
            }
            : c
        )
      );

      setSelectedConversation((prev) =>
        prev && (prev._id || prev.id)?.toString() === updatedId
          ? {
            ...decryptedConvo,
            unreadCount: prev.unreadCount || 0,
            isPinned: prev.isPinned ?? false,
            isMuted: prev.isMuted ?? false,
            isArchived: prev.isArchived ?? false,
          }
          : prev
      );
    });

    // track user last seen timestamp when their last tab disconnects
    activeSocket.on('userLastSeen', ({ userId, lastSeen }) => {
      if (!userId) return;
      setLastSeenMap((prev) => ({ ...prev, [userId.toString()]: lastSeen }));
    });

    // update user name and avatar in conversations, loaded messages, active chat, and own profile
    activeSocket.on('userUpdated', ({ userId, name, avatar }) => {
      const targetId = userId?.toString();
      if (!targetId) return;

      const updateConversationUsers = (convo) => {
        const lastSenderId = (convo.lastMessage?.sender?._id || convo.lastMessage?.sender)?.toString();
        const updatedLastMessage =
          lastSenderId === targetId && typeof convo.lastMessage?.sender === 'object'
            ? {
              ...convo.lastMessage,
              sender: { ...convo.lastMessage.sender, name },
            }
            : convo.lastMessage;

        return {
          ...convo,
          lastMessage: updatedLastMessage,
          members: (convo.members || []).map((m) =>
            (m?._id || m)?.toString() === targetId ? { ...m, name, avatar } : m
          ),
        };
      };

      setConversations((prev) => prev.map(updateConversationUsers));
      setSelectedConversation((prev) => (prev ? updateConversationUsers(prev) : prev));
      setMessages((prev) =>
        prev.map((m) => {
          const senderId = (m.sender?._id || m.sender)?.toString();
          const replySenderId = (m.replyTo?.sender?._id || m.replyTo?.sender)?.toString();
          const nextSender =
            senderId === targetId && typeof m.sender === 'object'
              ? { ...m.sender, name }
              : m.sender;
          const nextReply =
            m.replyTo && replySenderId === targetId && typeof m.replyTo.sender === 'object'
              ? { ...m.replyTo, sender: { ...m.replyTo.sender, name } }
              : m.replyTo;
          if (nextSender === m.sender && nextReply === m.replyTo) return m;
          return { ...m, sender: nextSender, replyTo: nextReply };
        })
      );

      if (currentUserRef.current?._id?.toString() === targetId) {
        const updatedMe = { ...currentUserRef.current, name, avatar };
        setCurrentUser(updatedMe);
        localStorage.setItem('user', JSON.stringify(updatedMe));
      }
    });

    // remove group when current user is removed by an admin
    activeSocket.on('removedFromGroup', ({ conversationId }) => {
      const targetId = conversationId?.toString();
      if (targetId) {
        invalidateConversationKeyCache(targetId);
      }
      setConversations((prev) =>
        prev.filter((c) => (c._id || c.id)?.toString() !== targetId)
      );

      if (selectedConversationRef.current?._id?.toString() === targetId) {
        setSelectedConversation(null);
        setMessages([]);
        setGroupInfoOpen(false);
        setAddMembersOpen(false);
      }

      showToast('You were removed from the group');
    });

    // update edited message in active chat and sidebar preview
    activeSocket.on('messageEdited', ({ messageId, text }) => {
      const targetId = messageId?.toString();
      setMessages((prev) =>
        prev.map((m) =>
          (m._id || m.id)?.toString() === targetId
            ? { ...m, text, edited: true }
            : m
        )
      );
      setConversations((prev) =>
        prev.map((c) => {
          const lastId = (c.lastMessage?._id || c.lastMessage)?.toString();
          if (lastId && lastId === targetId) {
            return { ...c, lastMessage: { ...c.lastMessage, text, edited: true } };
          }
          return c;
        })
      );
    });

    // mark deleted message in active chat and sidebar preview
    activeSocket.on('messageDeleted', ({ messageId }) => {
      const targetId = messageId?.toString();
      setMessages((prev) =>
        prev.map((m) => {
          if ((m._id || m.id)?.toString() === targetId) {
            return { ...m, isDeleted: true, text: '', reactions: [], isStarred: false, attachment: null };
          }
          if (m.replyTo && (m.replyTo._id || m.replyTo)?.toString() === targetId) {
            return { ...m, replyTo: { ...m.replyTo, isDeleted: true, text: '', attachment: null } };
          }
          return m;
        })
      );
      setConversations((prev) =>
        prev.map((c) => {
          const lastId = (c.lastMessage?._id || c.lastMessage)?.toString();
          if (lastId && lastId === targetId) {
            return {
              ...c,
              lastMessage: {
                ...c.lastMessage,
                isDeleted: true,
                text: '',
                reactions: [],
                attachment: null,
              },
            };
          }
          return c;
        })
      );
    });

    // update reactions on a message
    activeSocket.on('messageReacted', ({ messageId, reactions }) => {
      const targetId = messageId?.toString();
      setMessages((prev) =>
        prev.map((m) =>
          (m._id || m.id)?.toString() === targetId
            ? { ...m, reactions: reactions || [] }
            : m
        )
      );
    });

    // update private star state on a message
    activeSocket.on('messageStarred', ({ messageId, isStarred }) => {
      const targetId = messageId?.toString();
      setMessages((prev) =>
        prev.map((m) =>
          (m._id || m.id)?.toString() === targetId
            ? { ...m, isStarred: Boolean(isStarred) }
            : m
        )
      );
    });

    // remove socket listeners on unmount
    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (restoredTimerRef.current) clearTimeout(restoredTimerRef.current);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      activeSocket.off('connect');
      activeSocket.off('disconnect');
      activeSocket.off('connect_error');
      activeSocket.off('onlineUsers');
      activeSocket.off('newConversation');
      activeSocket.off('newMessage');
      activeSocket.off('typing');
      activeSocket.off('stopTyping');
      activeSocket.off('messageDelivered');
      activeSocket.off('messagesRead');
      activeSocket.off('conversationUpdated');
      activeSocket.off('userLastSeen');
      activeSocket.off('userUpdated');
      activeSocket.off('removedFromGroup');
      activeSocket.off('messageEdited');
      activeSocket.off('messageDeleted');
      activeSocket.off('messageReacted');
      activeSocket.off('messageStarred');
    };
  }, [keyState.status, showToast, navigate]);

  // fetch latest 30 messages and mark as read via socket when conversation is selected
  useEffect(() => {
    if (!selectedConversation?._id) {
      return;
    }

    const conversationId = selectedConversation._id;
    let active = true;

    // fetch latest 30 messages over HTTP
    const fetchMessages = async () => {
      try {
        const response = await api.get(`/messages/${conversationId}`);
        if (!active || selectedConversationRef.current?._id !== conversationId) return;
        const rawList = Array.isArray(response.data) ? response.data : [];
        const list = await decryptMessagesList(
          rawList,
          selectedConversationRef.current,
          currentUserRef.current?._id
        );
        if (!active || selectedConversationRef.current?._id !== conversationId) return;
        messagesRef.current = list;
        hasMoreRef.current = list.length === 30;
        loadingOlderRef.current = false;
        setMessages(list);
        setLoadedConversationId(conversationId);
        setHasMore(list.length === 30);
        setLoadingOlder(false);

        const pending = pendingScrollRef.current;
        if (pending && pending.conversationId?.toString() === conversationId?.toString()) {
          pendingScrollRef.current = null;
          requestAnimationFrame(() => {
            setTimeout(() => scrollToMessageRef.current?.(pending.messageId), 40);
          });
        }
      } catch (error) {
        console.error('Failed to load messages:', error);
        if (active && selectedConversationRef.current?._id === conversationId) {
          setLoadedConversationId(conversationId);
        }
      }
    };

    fetchMessages();

    // mark messages as read via socket
    socketRef.current?.emit('markAsRead', { conversationId });

    return () => {
      active = false;
    };
  }, [selectedConversation?._id]);

  // Load 30 older messages before the oldest currently loaded message
  const loadOlderMessages = async () => {
    const activeId = selectedConversationRef.current?._id;
    const currentMsgs = messagesRef.current;
    if (
      loadingOlderRef.current ||
      !hasMoreRef.current ||
      !activeId ||
      currentMsgs.length === 0
    ) {
      return false;
    }

    const before = currentMsgs[0].createdAt;
    loadingOlderRef.current = true;
    setLoadingOlder(true);

    try {
      const response = await api.get(
        `/messages/${activeId}?before=${encodeURIComponent(before)}`
      );
      if (selectedConversationRef.current?._id !== activeId) return false;

      const rawOlder = Array.isArray(response.data) ? response.data : [];
      const older = await decryptMessagesList(
        rawOlder,
        selectedConversationRef.current,
        currentUserRef.current?._id
      );
      if (selectedConversationRef.current?._id !== activeId) return false;
      const seen = new Set(messagesRef.current.map((m) => (m._id || m.id)?.toString()));
      const fresh = older.filter((m) => !seen.has((m._id || m.id)?.toString()));
      const nextMessages = [...fresh, ...messagesRef.current];
      messagesRef.current = nextMessages;
      setMessages(nextMessages);

      const more = older.length === 30;
      hasMoreRef.current = more;
      setHasMore(more);
      return more && fresh.length > 0;
    } catch (error) {
      console.error('Failed to load older messages:', error);
      return false;
    } finally {
      loadingOlderRef.current = false;
      if (selectedConversationRef.current?._id === activeId) {
        setLoadingOlder(false);
      }
    }
  };

  // Scroll to a message, loading older pages if needed (max 20 pages)
  const scrollToMessage = async (messageId) => {
    if (!messageId) return;
    const targetId = messageId.toString();
    const activeId = selectedConversationRef.current?._id;
    if (!activeId) return;

    const highlightAndScroll = () => {
      const el = document.getElementById(`msg-${targetId}`);
      if (!el) return false;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMsgId(targetId);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMsgId(null);
      }, 1000);
      return true;
    };

    if (highlightAndScroll()) return;

    for (let page = 0; page < 20; page += 1) {
      if (selectedConversationRef.current?._id !== activeId) return;
      if (!hasMoreRef.current) break;
      const loaded = await loadOlderMessages();
      if (selectedConversationRef.current?._id !== activeId) return;

      const foundInState = messagesRef.current.some(
        (m) => (m._id || m.id)?.toString() === targetId
      );
      if (foundInState) {
        requestAnimationFrame(() => {
          setTimeout(() => highlightAndScroll(), 30);
        });
        return;
      }
      if (!loaded) break;
    }
  };

  useEffect(() => {
    scrollToMessageRef.current = scrollToMessage;
  });

  // handle selecting or creating a conversation from modals or sidebar
  const handleSelectConversation = (conversation) => {
    setSelectedConversation(conversation);

    const convoId = (conversation._id || conversation.id)?.toString();

    // mark as read via socket
    if (convoId) {
      socketRef.current?.emit('markAsRead', { conversationId: convoId });
    }

    // add to sidebar if not present, otherwise reset unread count and prevent duplicates
    setConversations((prev) => {
      const exists = prev.some(
        (c) => (c._id || c.id)?.toString() === convoId
      );
      if (!exists) {
        return [{ ...conversation, unreadCount: 0 }, ...prev];
      }
      return prev.map((c) =>
        (c._id || c.id)?.toString() === convoId ? { ...c, unreadCount: 0 } : c
      );
    });
  };
  useEffect(() => {
    handleSelectConversationRef.current = handleSelectConversation;
  });

  // Emit optimistic message over socket with 8s timeout and duplicate-safe clientId
  const emitOptimisticMessage = (tempMessage) => {
    const { clientId, payload } = tempMessage;
    const sock = socketRef.current;

    if (!sock || !sock.connected) {
      setMessages((prev) =>
        prev.map((m) =>
          m.tempId === clientId
            ? { ...m, status: 'failed', errorText: 'No connection' }
            : m
        )
      );
      return;
    }

    sock
      .timeout(8000)
      .emit('sendMessage', { ...payload, clientId }, (error, response) => {
        if (error || !response?.success) {
          const errMsg = error ? 'Timed out' : response?.message || 'Failed to send';
          setMessages((prev) =>
            prev.map((m) =>
              m.tempId === clientId
                ? { ...m, status: 'failed', errorText: errMsg }
                : m
            )
          );
          return;
        }

        const newMessage = {
          ...response.message,
          // Keep sender's optimistic plaintext so sender does not re-decrypt own message
          ...(response.message.isEncrypted && typeof tempMessage.text === 'string'
            ? { text: tempMessage.text }
            : {}),
          ...(response.message.replyTo?.isEncrypted &&
            typeof tempMessage.replyTo?.text === 'string'
            ? {
              replyTo: {
                ...response.message.replyTo,
                text: tempMessage.replyTo.text,
              },
            }
            : {}),
          tempId: clientId,
        };
        setMessages((prev) =>
          prev.map((m) => (m.tempId === clientId ? newMessage : m))
        );

        setConversations((prev) => {
          const targetId = newMessage.conversationId || payload.conversationId;
          const targetConvo = prev.find((c) => c._id === targetId);
          if (!targetConvo) return prev;

          const updatedConversation = {
            ...targetConvo,
            lastMessage: newMessage,
            unreadCount: 0,
            updatedAt: newMessage.createdAt || new Date().toISOString(),
          };

          const remaining = prev.filter((c) => c._id !== targetId);
          return [updatedConversation, ...remaining];
        });
      });
  };

  // Encrypt 1-to-1 and group text messages (falling back to plaintext only when no recipient has a public key)
  const prepareAndEmitMessage = async (tempMessage) => {
    const { tempId, sendMeta } = tempMessage;
    if (!sendMeta) return;

    const { conversation, text, replyToId, attachment } = sendMeta;
    const myId = currentUserRef.current?._id;
    const isTextOnly = Boolean(conversation?._id && !attachment && text && myId);

    let payload;
    if (isTextOnly) {
      try {
        const encryptedResult = await encryptTextForConversation(myId, conversation, text);
        payload = {
          conversationId: conversation._id,
          ...encryptedResult,
          ...(replyToId ? { replyTo: replyToId } : {}),
        };
      } catch (encError) {
        console.error('Failed to encrypt message:', encError?.message || encError);
        setMessages((prev) =>
          prev.map((m) =>
            m.tempId === tempId
              ? { ...m, status: 'failed', errorText: 'Encryption failed' }
              : m
          )
        );
        return;
      }
    } else {
      payload = {
        conversationId: conversation._id,
        text,
        ...(attachment ? { attachment } : {}),
        ...(replyToId ? { replyTo: replyToId } : {}),
      };
    }

    const readyTempMessage = {
      ...tempMessage,
      payload,
      isEncrypted: Boolean(payload.isEncrypted),
    };
    setMessages((prev) =>
      prev.map((m) =>
        m.tempId === tempId
          ? { ...m, payload, isEncrypted: Boolean(payload.isEncrypted) }
          : m
      )
    );
    emitOptimisticMessage(readyTempMessage);
  };

  // handle sending message via socket with optimistic UI
  const handleSendMessage = (text, replyTo = null, attachment = null) => {
    const cleanText = typeof text === 'string' ? text.trim() : '';
    if (!selectedConversation?._id || (!cleanText && !attachment)) return;

    const clientId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const replyToObj =
      replyTo && typeof replyTo === 'object'
        ? replyTo
        : replyTo
          ? messagesRef.current.find((m) => m._id === replyTo) || null
          : null;
    const replyToId = replyToObj?._id || (typeof replyTo === 'string' ? replyTo : null);

    const myId = currentUserRef.current?._id;
    const tempMessage = {
      _id: `temp-${clientId}`,
      tempId: clientId,
      clientId,
      conversationId: selectedConversation._id,
      sender: { _id: myId, name: currentUserRef.current?.name || 'You' },
      text: cleanText,
      attachment: attachment || null,
      replyTo: replyToObj,
      createdAt: new Date().toISOString(),
      readBy: myId ? [myId] : [],
      deliveredTo: myId ? [myId] : [],
      reactions: [],
      status: 'sending',
      payload: null,
      sendMeta: {
        conversation: selectedConversation,
        text: cleanText,
        replyToId,
        attachment,
      },
    };

    setMessages((prev) => [...prev, tempMessage]);
    prepareAndEmitMessage(tempMessage);
  };

  // Retry failed temporary message with the same clientId
  const handleRetryMessage = (failedMessage) => {
    if (!failedMessage?.tempId) return;
    setMessages((prev) =>
      prev.map((m) =>
        m.tempId === failedMessage.tempId
          ? { ...m, status: 'sending', errorText: '' }
          : m
      )
    );
    if (failedMessage.payload) {
      emitOptimisticMessage({ ...failedMessage, status: 'sending', errorText: '' });
    } else if (failedMessage.sendMeta) {
      prepareAndEmitMessage({ ...failedMessage, status: 'sending', errorText: '' });
    }
  };

  // Remove a failed temporary message from the active list
  const handleDeleteTempMessage = (tempId) => {
    if (!tempId) return;
    setMessages((prev) => prev.filter((m) => m.tempId !== tempId));
  };



  // clear 1-to-1 chat history for current user only
  const handleClearChat = async (id) => {
    try {
      await api.put(`/conversations/${id}/clear`);
      if (selectedConversationRef.current?._id === id) {
        messagesRef.current = [];
        hasMoreRef.current = false;
        loadingOlderRef.current = false;
        setMessages([]);
        setHasMore(false);
        setLoadingOlder(false);
      }
      setConversations((prev) =>
        prev.map((c) =>
          c._id === id ? { ...c, lastMessage: null, unreadCount: 0 } : c
        )
      );
      setSelectedConversation((prev) =>
        prev && prev._id === id
          ? { ...prev, lastMessage: null, unreadCount: 0 }
          : prev
      );
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to clear chat');
    }
  };

  // soft-delete a 1-to-1 or group chat for current user only without deleting from database
  const handleDeleteChat = async (id) => {
    try {
      await api.put(`/conversations/${id}/delete`);
      setDraft(id, '');
      setConversations((prev) =>
        prev.filter((c) => (c._id || c.id)?.toString() !== id?.toString())
      );
      if (selectedConversationRef.current?._id?.toString() === id?.toString()) {
        messagesRef.current = [];
        hasMoreRef.current = false;
        loadingOlderRef.current = false;
        setSelectedConversation(null);
        setMessages([]);
        setLoadedConversationId(null);
        setHasMore(false);
        setLoadingOlder(false);
        setGroupInfoOpen(false);
        setAddMembersOpen(false);
      }
      showToast('Chat deleted', 'success');
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to delete chat');
    }
  };

  // leave current group chat
  const handleLeaveGroup = async (id) => {
    try {
      await api.put(`/conversations/${id}/leave`);
      setConversations((prev) => prev.filter((c) => c._id !== id));
      setSelectedConversation(null);
      setMessages([]);
      setGroupInfoOpen(false);
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to leave group');
    }
  };

  // Open group info modal and sync latest conversation details
  const handleOpenGroupInfo = async () => {
    setGroupInfoOpen(true);
    try {
      const response = await api.get('/conversations');
      const rawList = Array.isArray(response.data) ? response.data : [];
      const list = await decryptConversationList(rawList, currentUserRef.current?._id);
      setConversations(list);
      const activeId = selectedConversationRef.current?._id?.toString();
      if (activeId) {
        const fresh = list.find((c) => (c._id || c.id)?.toString() === activeId);
        if (fresh) {
          setSelectedConversation((prev) =>
            prev ? { ...fresh, unreadCount: prev.unreadCount || 0 } : fresh
          );
        }
      }
    } catch (error) {
      console.error('Failed to refresh group info:', error);
    }
  };

  // Toggle pin state for a conversation
  const handleTogglePin = async (conversation) => {
    try {
      const response = await api.put(`/conversations/${conversation._id}/pin`);
      const isPinned = Boolean(response.data?.isPinned);
      setConversations((prev) =>
        prev.map((c) => (c._id === conversation._id ? { ...c, isPinned } : c))
      );
      setSelectedConversation((prev) =>
        prev && prev._id === conversation._id ? { ...prev, isPinned } : prev
      );
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to pin chat');
    }
  };

  // Toggle mute state for a conversation
  const handleToggleMute = async (conversation) => {
    try {
      const response = await api.put(`/conversations/${conversation._id}/mute`);
      const isMuted = Boolean(response.data?.isMuted);
      setConversations((prev) =>
        prev.map((c) => (c._id === conversation._id ? { ...c, isMuted } : c))
      );
      setSelectedConversation((prev) =>
        prev && prev._id === conversation._id ? { ...prev, isMuted } : prev
      );
      const label = conversation.isGroup ? 'Group' : 'Chat';
      showToast(isMuted ? `${label} muted` : `${label} unmuted`, 'success');
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to mute chat');
    }
  };

  // Toggle archive state for a conversation
  const handleToggleArchive = async (conversation) => {
    try {
      const response = await api.put(`/conversations/${conversation._id}/archive`);
      const isArchived = Boolean(response.data?.isArchived);
      setConversations((prev) =>
        prev.map((c) =>
          c._id === conversation._id
            ? { ...c, isArchived, isPinned: isArchived ? false : c.isPinned }
            : c
        )
      );
      setSelectedConversation((prev) =>
        prev && prev._id === conversation._id
          ? { ...prev, isArchived, isPinned: isArchived ? false : prev.isPinned }
          : prev
      );
      showToast(isArchived ? 'Chat archived' : 'Chat unarchived');
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to archive chat');
    }
  };

  // Toggle private star on a message
  const handleToggleStar = (messageId) =>
    new Promise((resolve) => {
      const activeSocket = socketRef.current;
      if (!activeSocket || !messageId) {
        resolve(false);
        return;
      }
      activeSocket.emit('starMessage', { messageId }, (response) => {
        if (!response?.success) {
          showToast(response?.message || 'Failed to update star');
          resolve(false);
          return;
        }
        resolve(true);
      });
    });

  // Update local chats and open thread after forwarding completes
  const handleForwardDone = (results = [], forwardedText = '') => {
    setForwardingMessage(null);
    const succeeded = results.filter((r) => r.success && r.message);
    const failedCount = results.length - succeeded.length;

    if (succeeded.length > 0) {
      const byConvo = new Map(
        succeeded.map((r) => {
          const msg =
            r.message?.isEncrypted && !r.message?.attachment && forwardedText
              ? { ...r.message, text: forwardedText }
              : r.message;
          return [r.conversationId?.toString(), msg];
        })
      );
      const activeId = selectedConversationRef.current?._id?.toString();

      if (activeId && byConvo.has(activeId)) {
        const activeMsg = byConvo.get(activeId);
        setMessages((prev) => {
          const idStr = (activeMsg._id || activeMsg.id)?.toString();
          if (prev.some((m) => (m._id || m.id)?.toString() === idStr)) return prev;
          return [...prev, activeMsg];
        });
      }

      setConversations((prev) => {
        const updated = [];
        const untouched = [];
        for (const convo of prev) {
          const cId = (convo._id || convo.id)?.toString();
          const msg = byConvo.get(cId);
          if (msg) {
            updated.push({
              ...convo,
              lastMessage: msg,
              updatedAt: msg.createdAt || new Date().toISOString(),
            });
          } else {
            untouched.push(convo);
          }
        }
        return [...updated, ...untouched];
      });
    }

    if (succeeded.length > 0 && failedCount === 0) {
      showToast(
        succeeded.length === 1
          ? 'Message forwarded'
          : `Forwarded to ${succeeded.length} chats`,
        'success'
      );
    } else if (succeeded.length > 0) {
      showToast(`Forwarded to ${succeeded.length}, failed ${failedCount}`);
    } else if (results.length > 0) {
      showToast(results[0].message || 'Could not forward message');
    }
  };

  // Open chat from a starred message and scroll to that message
  const handleJumpToStarredMessage = (item) => {
    const convoId = (item.conversationId?._id || item.conversationId)?.toString();
    const msgId = (item._id || item.id)?.toString();
    setStarredOpen(false);
    if (!convoId || !msgId) return;

    if (selectedConversationRef.current?._id?.toString() === convoId) {
      scrollToMessage(msgId);
      return;
    }

    const targetConvo = conversationsRef.current.find(
      (c) => (c._id || c.id)?.toString() === convoId
    );
    if (targetConvo) {
      pendingScrollRef.current = { conversationId: convoId, messageId: msgId };
      handleSelectConversation(targetConvo);
    }
  };

  // Update logged-in user state and localStorage after profile edits
  const handleUserChange = (updatedUser) => {
    if (!updatedUser) return;
    setCurrentUser(updatedUser);
    localStorage.setItem('user', JSON.stringify(updatedUser));
  };

  // Block a user in 1-to-1 chats
  const handleBlock = async (userId) => {
    try {
      await api.post(`/users/${userId}/block`);
      const idStr = userId.toString();
      setBlockedIds((prev) => (prev.includes(idStr) ? prev : [...prev, idStr]));
    } catch (error) {
      alert(error.response?.data?.message || 'Something went wrong');
    }
  };

  // Unblock a user
  const handleUnblock = async (userId) => {
    try {
      await api.delete(`/users/${userId}/block`);
      const idStr = userId.toString();
      setBlockedIds((prev) => prev.filter((id) => id !== idStr));
    } catch (error) {
      alert(error.response?.data?.message || 'Something went wrong');
    }
  };

  // Open another user's profile popup (never for current user)
  const handleOpenUserProfile = (userId) => {
    if (!userId || userId.toString() === currentUser?._id?.toString()) return;
    setProfileUserId(userId.toString());
  };

  // Start or open a 1-to-1 chat from UserProfileModal and close popups
  const handleMessageUser = async (userId) => {
    try {
      const response = await api.post('/conversations', { userId });
      const decryptedConvo = await decryptConversationRecord(
        response.data,
        currentUserRef.current?._id
      );
      handleSelectConversation(decryptedConvo);
      setProfileUserId(null);
      setGroupInfoOpen(false);
      setAddMembersOpen(false);
    } catch (error) {
      showToast(error.response?.data?.message || 'Something went wrong');
    }
  };

  // handle user logout (unsubscribes current device push before clearing JWT, keeps server key backup intact)
  const handleLogout = async () => {
    try {
      await Promise.race([
        unsubscribePush(),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } catch {
      // Proceed with logout even if push unsubscribe fails
    }
    clearDrafts();
    clearE2eeMemoryCaches();
    clearKeyBackupMemory();
    disconnectSocket();
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    navigate('/login');
  };

  const profileConversation = profileUserId
    ? conversations.find(
      (c) =>
        !c.isGroup &&
        (c.members || []).some((m) => (m?._id || m)?.toString() === profileUserId)
    ) || null
    : null;

  const handlePasswordUnlock = async (e) => {
    e.preventDefault();
    if (!currentUser?._id || !currentUser?.email || unlocking) return;
    if (!unlockPassword) {
      setUnlockError('Password is required');
      return;
    }

    setUnlockError('');
    setUnlocking(true);
    try {
      await unlockSessionWithPassword(
        currentUser._id,
        currentUser.email,
        unlockPassword,
        keyState
      );
      setUnlockPassword('');
      setKeyState({ status: 'ready', backup: null, serverPublicKey: null, error: '' });
    } catch (err) {
      setUnlockError(
        err?.response?.data?.message ||
        err?.message ||
        'Unable to unlock encrypted chats. Please check your password.'
      );
    } finally {
      setUnlocking(false);
    }
  };

  const messagesLoading = Boolean(
    selectedConversation?._id && loadedConversationId !== selectedConversation._id
  );

  if (keyState.status !== 'ready') {
    return (
      <div className="home-key-gate">
        {keyState.status === 'checking' && (
          <div className="home-key-checking" role="status" aria-live="polite">
            <div className="home-key-badge">
              <img src="/logo.webp" alt="Echō Chat" className="home-key-logo" />
            </div>
            <div className="home-key-checking-copy">
              <h2 className="home-key-checking-title">Securing your session</h2>
              <p className="home-key-checking-text">
                Verifying your encryption keys to keep your conversations private.
              </p>
            </div>
            <progress
              className="home-key-spinner"
              aria-label="Verifying your encryption keys"
            />
            <button
              type="button"
              className="home-key-logout-link"
              onClick={handleLogout}
            >
              Log out
            </button>
          </div>
        )}

        {keyState.status === 'error' && (
          <div className="home-key-gate-card">
            <h2 className="home-key-gate-title">Unable to unlock chats</h2>
            <p className="home-key-gate-text">{keyState.error}</p>
            <div className="home-key-gate-actions">
              <button
                type="button"
                className="modal-btn-secondary"
                onClick={handleLogout}
              >
                Log out
              </button>
              <button
                type="button"
                className="modal-btn-primary"
                onClick={verifyUserKeys}
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {(keyState.status === 'needs_backup' || keyState.status === 'needs_setup') && (
          <form className="home-key-gate-card" onSubmit={handlePasswordUnlock} noValidate>
            <h2 className="home-key-gate-title">Unlock encrypted chats</h2>
            <p className="home-key-gate-text">
              Enter your account password to restore your encryption key on this browser.
            </p>
            <input
              type="password"
              className="modal-input"
              placeholder="Enter your password"
              value={unlockPassword}
              onChange={(e) => {
                setUnlockPassword(e.target.value);
                if (unlockError) setUnlockError('');
              }}
              autoFocus
            />
            {unlockError && (
              <p className="home-key-gate-error" role="alert">{unlockError}</p>
            )}
            <div className="home-key-gate-actions">
              <button
                type="button"
                className="modal-btn-secondary"
                onClick={handleLogout}
                disabled={unlocking}
              >
                Log out
              </button>
              <button
                type="submit"
                className="modal-btn-primary"
                disabled={unlocking}
              >
                {unlocking ? 'Unlocking...' : 'Unlock'}
              </button>
            </div>
          </form>
        )}
      </div>
    );
  }

  return (
    <div
      className={`home-chat-layout ${selectedConversation ? 'chat-is-selected' : ''}`}
    >
      {/* Top connection status banner */}
      <ConnectionBanner status={connectionStatus} />

      {/* Left Sidebar */}
      <div className="home-sidebar-panel">
        <Sidebar
          conversations={conversations}
          conversationsLoading={conversationsLoading}
          selectedConversation={selectedConversation}
          onSelectConversation={handleSelectConversation}
          onOpenNewChat={() => setIsNewChatOpen(true)}
          onOpenNewGroup={() => setIsNewGroupOpen(true)}
          currentUser={currentUser}
          onlineUserIds={onlineUserIds}
          onLogout={handleLogout}
          soundOn={soundOn}
          onToggleSound={handleToggleSound}
          onTogglePin={handleTogglePin}
          onToggleArchive={handleToggleArchive}
          onDeleteChat={handleDeleteChat}
          onOpenStarred={() => setStarredOpen(true)}
          onOpenMyProfile={() => setMyProfileOpen(true)}
          socketStatus={socketStatus}
          theme={theme}
          onChangeTheme={handleChangeTheme}
        />
      </div>

      {/* Right Chat Window */}
      <div className="home-chat-panel">
        <ChatWindow
          key={selectedConversation?._id || 'empty'}
          selectedConversation={selectedConversation}
          messages={selectedConversation && !messagesLoading ? messages : []}
          messagesLoading={messagesLoading}
          currentUser={currentUser}
          onlineUserIds={onlineUserIds}
          lastSeenMap={lastSeenMap}
          onSendMessage={handleSendMessage}
          onRetryMessage={handleRetryMessage}
          onDeleteTempMessage={handleDeleteTempMessage}
          onBack={() => {
            setSelectedConversation(null);
            setMessages([]);
            setLoadedConversationId(null);
            setHasMore(false);
            setLoadingOlder(false);
          }}
          onClearChat={handleClearChat}
          onDeleteChat={handleDeleteChat}
          onLeaveGroup={handleLeaveGroup}
          onOpenGroupInfo={handleOpenGroupInfo}
          onOpenUserProfile={handleOpenUserProfile}
          hasMore={selectedConversation ? hasMore : false}
          loadingOlder={loadingOlder}
          onLoadOlder={loadOlderMessages}
          highlightedMsgId={highlightedMsgId}
          onScrollToMessage={scrollToMessage}
          socket={socket}
          onNotify={showToast}
          blockedIds={blockedIds}
          onBlock={handleBlock}
          onUnblock={handleUnblock}
          onToggleMute={handleToggleMute}
          onForwardMessage={(msg) => {
            if (
              msg?.decryptionFailed ||
              (msg?.isEncrypted && !msg?.attachment && !(typeof msg?.text === 'string' && msg.text.trim()))
            ) {
              showToast('Encrypted message could not be decrypted and cannot be forwarded');
              return;
            }
            setForwardingMessage(msg);
          }}
          onToggleStar={handleToggleStar}
          typingUser={
            selectedConversation && typingInfo?.conversationId === selectedConversation._id
              ? typingInfo.name
              : null
          }
        />
      </div>

      {/* New 1-to-1 Chat Modal */}
      {isNewChatOpen && (
        <NewChatModal
          isOpen={isNewChatOpen}
          onClose={() => setIsNewChatOpen(false)}
          onSelectConversation={handleSelectConversation}
          onNotify={showToast}
        />
      )}

      {/* New Group Chat Modal */}
      {isNewGroupOpen && (
        <NewGroupModal
          isOpen={isNewGroupOpen}
          onClose={() => setIsNewGroupOpen(false)}
          onSelectConversation={handleSelectConversation}
        />
      )}

      {/* Group Info Modal */}
      {groupInfoOpen && selectedConversation?.isGroup && (
        <GroupInfoModal
          conversation={selectedConversation}
          myId={currentUser?._id}
          onlineUserIds={onlineUserIds}
          onClose={() => setGroupInfoOpen(false)}
          onLeave={() => handleLeaveGroup(selectedConversation._id)}
          onOpenAddMembers={() => setAddMembersOpen(true)}
          onOpenUserProfile={handleOpenUserProfile}
          onNotify={showToast}
        />
      )}

      {/* Add Members Modal */}
      {addMembersOpen && selectedConversation?.isGroup && (
        <AddMembersModal
          isOpen={addMembersOpen}
          conversation={selectedConversation}
          onClose={() => setAddMembersOpen(false)}
          onNotify={showToast}
        />
      )}

      {/* My Profile Modal */}
      {myProfileOpen && currentUser && (
        <MyProfileModal
          user={currentUser}
          theme={theme}
          onChangeTheme={handleChangeTheme}
          blockedIds={blockedIds}
          onUnblock={handleUnblock}
          onClose={() => setMyProfileOpen(false)}
          onUserChange={handleUserChange}
          onNotify={showToast}
        />
      )}

      {/* Other User Profile Modal */}
      {profileUserId && profileUserId !== currentUser?._id?.toString() && (
        <UserProfileModal
          userId={profileUserId}
          currentUserId={currentUser?._id}
          conversation={profileConversation}
          onlineUserIds={onlineUserIds}
          lastSeenMap={lastSeenMap}
          isMuted={Boolean(profileConversation?.isMuted)}
          blockedIds={blockedIds}
          onBlock={handleBlock}
          onUnblock={handleUnblock}
          onMessage={handleMessageUser}
          onToggleMute={handleToggleMute}
          onClose={() => setProfileUserId(null)}
          onNotify={showToast}
        />
      )}

      {/* Global Toast Banner */}
      <Toast toast={toast} onDismiss={() => setToast(null)} />

      {/* Forward Message Modal */}
      {forwardingMessage && (
        <ForwardModal
          message={forwardingMessage}
          conversations={conversations}
          myId={currentUser?._id}
          onlineUserIds={onlineUserIds}
          onClose={() => setForwardingMessage(null)}
          onDone={handleForwardDone}
        />
      )}

      {/* Starred Messages Modal */}
      {starredOpen && (
        <StarredMessagesModal
          myId={currentUser?._id}
          onClose={() => setStarredOpen(false)}
          onJumpToMessage={handleJumpToStarredMessage}
          onUnstar={handleToggleStar}
        />
      )}
    </div>
  );
}

export default Home;
