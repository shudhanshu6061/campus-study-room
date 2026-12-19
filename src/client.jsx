import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { io } from 'socket.io-client';
import FeaturesShowcase from './FeaturesShowcase';
import Avatar from './components/Avatar';
import { apiFetch, createUuid } from './lib/api';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCheck,
  ChevronUp,
  Clock,
  Copy,
  Hash,
  ImagePlus,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Plus,
  RotateCcw,
  SendHorizontal,
  Sun,
  Trash2,
  Users,
  X
} from 'lucide-react';

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 2000;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

function formatMessageTime(value) {
  return new Date(value).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function clearInviteQueryParam() {
  const url = new URL(location.href);
  if (url.searchParams.has('join')) {
    url.searchParams.delete('join');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
}

function mergeMessages(existing, incoming) {
  if (!incoming.length) return existing;
  const byId = new Map();
  const byClientId = new Map();
  const result = [];

  for (const msg of existing) {
    if (msg.id) byId.set(msg.id, result.length);
    if (msg.clientMsgId) byClientId.set(msg.clientMsgId, result.length);
    result.push(msg);
  }

  for (const msg of incoming) {
    if (msg.id && byId.has(msg.id)) {
      result[byId.get(msg.id)] = { ...msg, deliveryState: 'sent' };
      continue;
    }
    if (msg.clientMsgId && byClientId.has(msg.clientMsgId)) {
      const idx = byClientId.get(msg.clientMsgId);
      result[idx] = { ...msg, deliveryState: 'sent' };
      if (msg.id) byId.set(msg.id, idx);
      continue;
    }
    const idx = result.length;
    if (msg.id) byId.set(msg.id, idx);
    if (msg.clientMsgId) byClientId.set(msg.clientMsgId, idx);
    result.push({ ...msg, deliveryState: msg.deliveryState || 'sent' });
  }

  result.sort((a, b) => {
    if (a.id && b.id) return a.id - b.id;
    if (a.id && !b.id) return -1;
    if (!a.id && b.id) return 1;
    return (a.time || 0) - (b.time || 0);
  });
  return result;
}

function FeedSkeleton() {
  return (
    <div className="feed-skeleton" aria-hidden="true">
      {[1, 2, 3].map(idx => (
        <div key={idx} className="skeleton-row">
          <div className="skeleton-avatar" />
          <div className="skeleton-lines">
            <div className="skeleton-line short" />
            <div className="skeleton-line long" />
            {idx === 2 && <div className="skeleton-line medium" />}
          </div>
        </div>
      ))}
    </div>
  );
}

function App() {
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem('csr_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const [currentUser, setCurrentUser] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [rooms, setRooms] = useState([]);
  const [room, setRoom] = useState(() => sessionStorage.getItem('room') || '');
  const [messages, setMessages] = useState([]);
  const [roomLoading, setRoomLoading] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [noRoomsNotice, setNoRoomsNotice] = useState('');
  const [members, setMembers] = useState([]);
  const [membersOpen, setMembersOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [typingUsers, setTypingUsers] = useState([]);
  const [status, setStatus] = useState({ visible: false, state: 'connecting', text: 'Connecting' });
  const [connected, setConnected] = useState(false);

  // Compose state
  const [messageText, setMessageText] = useState('');
  const [pendingImage, setPendingImage] = useState(null);
  const [pendingImageName, setPendingImageName] = useState('');
  const [sending, setSending] = useState(false);
  const [composeError, setComposeError] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  // Auth modal state
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState('login');
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [hasPendingInvite, setHasPendingInvite] = useState(
    () => Boolean(new URLSearchParams(location.search).get('join'))
  );

  // Create room modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [roomError, setRoomError] = useState('');
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Delete / leave room modal state
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deletingRoom, setDeletingRoom] = useState(false);

  // Image lightbox state
  const [viewerImage, setViewerImage] = useState(null);

  // Refs
  const pendingInviteRef = useRef(new URLSearchParams(location.search).get('join') || '');
  const socketRef = useRef(null);
  const copyTimerRef = useRef(null);
  const typingStopTimerRef = useRef(null);
  const lastTypingEmitRef = useRef(0);
  const lastMessageIdRef = useRef(0);
  const scrollPreserveRef = useRef(null);
  const roomsRef = useRef(rooms);
  const roomRef = useRef(room);
  const currentUserRef = useRef(currentUser);

  roomsRef.current = rooms;
  roomRef.current = room;
  currentUserRef.current = currentUser;

  const feedRef = useRef(null);
  const fileInputRef = useRef(null);
  const messageInputRef = useRef(null);
  const membersWrapRef = useRef(null);
  const authDialogRef = useRef(null);
  const authNameRef = useRef(null);
  const authEmailRef = useRef(null);
  const createDialogRef = useRef(null);
  const createRoomInputRef = useRef(null);
  const deleteDialogRef = useRef(null);
  const viewerDialogRef = useRef(null);

  const activeRoom = rooms.find(item => item.slug === room) || null;
  const onlineCount = useMemo(() => members.filter(m => m.online).length, [members]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('csr_theme', theme);
  }, [theme]);

  // Close members popover on outside click or Escape
  useEffect(() => {
    if (!membersOpen) return undefined;
    const onPointerDown = event => {
      if (membersWrapRef.current && !membersWrapRef.current.contains(event.target)) {
        setMembersOpen(false);
      }
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') setMembersOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [membersOpen]);

  // Close mobile sidebar on Escape
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  // Auto-resize composer textarea cleanly
  const resizeComposer = useCallback(() => {
    const el = messageInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, []);

  useEffect(() => {
    resizeComposer();
  }, [messageText, resizeComposer]);

  const clearPendingImage = useCallback(() => {
    setPendingImage(null);
    setPendingImageName('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (feedRef.current) {
        feedRef.current.scrollTop = feedRef.current.scrollHeight;
      }
    });
  }, []);

  useLayoutEffect(() => {
    if (scrollPreserveRef.current !== null && feedRef.current) {
      const prevHeight = scrollPreserveRef.current;
      scrollPreserveRef.current = null;
      const diff = feedRef.current.scrollHeight - prevHeight;
      if (diff > 0) {
        feedRef.current.scrollTop += diff;
      }
    }
  }, [messages]);

  const disconnectSocket = useCallback(() => {
    if (typingStopTimerRef.current) {
      clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    if (socketRef.current) {
      socketRef.current.removeAllListeners();
      socketRef.current.disconnect();
      socketRef.current = null;
    }
  }, []);

  const handleUnauthorized = useCallback(() => {
    disconnectSocket();
    setCurrentUser(null);
    setRooms([]);
    setRoom('');
    setMessages([]);
    setRoomLoading(false);
    setHasMoreHistory(false);
    setMembers([]);
    setMembersOpen(false);
    setSidebarOpen(false);
    setTypingUsers([]);
    setNoRoomsNotice('');
    lastMessageIdRef.current = 0;
    setConnected(false);
    sessionStorage.removeItem('room');
    setStatus({ visible: false, state: 'connecting', text: 'Connecting' });
    clearPendingImage();
    setAuthPassword('');
    setAuthError('');
    setAuthChecked(true);
    setAuthOpen(true);
  }, [clearPendingImage, disconnectSocket]);

  const showNoRoomsState = useCallback(
    (noticeText = 'You have no study rooms yet.') => {
      setRoom('');
      setMessages([]);
      setRoomLoading(false);
      setHasMoreHistory(false);
      setMembers([]);
      setTypingUsers([]);
      lastMessageIdRef.current = 0;
      sessionStorage.removeItem('room');
      clearPendingImage();
      setNoRoomsNotice(noticeText);
    },
    [clearPendingImage]
  );

  const markRoomAsRead = useCallback((targetRoom, messageId) => {
    if (!targetRoom) return;
    setRooms(prev =>
      prev.map(r => (r.slug === targetRoom && r.unreadCount > 0 ? { ...r, unreadCount: 0 } : r))
    );
    const sock = socketRef.current;
    if (sock && sock.connected) {
      sock.emit('room:read', { room: targetRoom, messageId });
    } else {
      apiFetch(`/rooms/read?room=${encodeURIComponent(targetRoom)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId })
      }).catch(() => {});
    }
  }, []);

  const syncActiveRoom = useCallback(
    (targetRoom, afterId = 0) => {
      const sock = socketRef.current;
      if (!targetRoom || !sock || !sock.connected) return;
      if (afterId === 0) setRoomLoading(true);
      sock.emit('room:sync', { room: targetRoom, afterId }, res => {
        if (roomRef.current !== targetRoom) return;
        setRoomLoading(false);
        if (!res?.ok) {
          setComposeError(res?.error || 'Could not sync room.');
          return;
        }
        const incoming = Array.isArray(res.messages) ? res.messages : [];
        if (afterId === 0) {
          setMessages(incoming.map(m => ({ ...m, deliveryState: 'sent' })));
          setHasMoreHistory(Boolean(res.hasMore));
          const maxId = incoming.reduce((max, m) => (m.id && m.id > max ? m.id : max), 0);
          lastMessageIdRef.current = maxId;
          if (incoming.length) scrollToBottom();
          if (maxId > 0) markRoomAsRead(targetRoom, maxId);
        } else if (incoming.length) {
          setMessages(prev => {
            const next = mergeMessages(prev, incoming);
            const maxId = next.reduce((max, m) => (m.id && m.id > max ? m.id : max), lastMessageIdRef.current);
            lastMessageIdRef.current = maxId;
            return next;
          });
          const newest = incoming[incoming.length - 1];
          if (newest?.id) markRoomAsRead(targetRoom, newest.id);
          scrollToBottom();
        }
        if (Array.isArray(res.members)) {
          setMembers(res.members);
        }
      });
    },
    [markRoomAsRead, scrollToBottom]
  );

  const connectSocket = useCallback(() => {
    if (socketRef.current) return socketRef.current;

    setStatus({ visible: true, state: 'connecting', text: 'Connecting…' });
    const sock = io({
      path: '/socket.io',
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000
    });
    socketRef.current = sock;

    sock.on('connect', () => {
      setConnected(true);
      setStatus({ visible: true, state: 'live', text: 'Live' });
      const activeSlug = roomRef.current;
      if (activeSlug) {
        syncActiveRoom(activeSlug, lastMessageIdRef.current);
      }
    });

    sock.on('disconnect', () => {
      setConnected(false);
      setStatus({ visible: true, state: 'connecting', text: 'Reconnecting…' });
    });

    sock.on('connect_error', err => {
      setConnected(false);
      if (err?.message === 'Unauthorized') {
        handleUnauthorized();
        return;
      }
      setStatus({ visible: true, state: 'connecting', text: 'Reconnecting…' });
    });

    sock.on('message:new', msg => {
      if (!msg?.room) return;
      if (msg.room === roomRef.current) {
        const feed = feedRef.current;
        const nearBottom = !feed || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
        setMessages(prev => mergeMessages(prev, [{ ...msg, deliveryState: 'sent' }]));
        if (msg.id) {
          lastMessageIdRef.current = Math.max(lastMessageIdRef.current, msg.id);
          if (msg.userId !== currentUserRef.current?.id) {
            markRoomAsRead(msg.room, msg.id);
          }
        }
        if (nearBottom) scrollToBottom();
      } else if (msg.userId !== currentUserRef.current?.id) {
        setRooms(prev =>
          prev.map(r => (r.slug === msg.room ? { ...r, unreadCount: (r.unreadCount || 0) + 1 } : r))
        );
      }
    });

    sock.on('presence:update', payload => {
      if (!payload || payload.room !== roomRef.current) return;
      if (Array.isArray(payload.members)) {
        setMembers(payload.members);
      }
    });

    sock.on('typing:update', payload => {
      if (!payload || payload.room !== roomRef.current) return;
      if (payload.userId === currentUserRef.current?.id) return;
      setTypingUsers(prev => {
        const without = prev.filter(u => u.userId !== payload.userId);
        return payload.typing ? [...without, { userId: payload.userId, name: payload.name }] : without;
      });
    });

    sock.on('room:deleted', payload => {
      const deletedSlug = payload?.slug;
      if (!deletedSlug) return;
      setRooms(prev => {
        const remaining = prev.filter(r => r.slug !== deletedSlug);
        if (roomRef.current === deletedSlug) {
          if (remaining.length) {
            openRoomRef.current(remaining[0].slug, remaining);
          } else {
            showNoRoomsState('This room was deleted by its owner.');
          }
        }
        return remaining;
      });
    });

    return sock;
  }, [handleUnauthorized, markRoomAsRead, scrollToBottom, showNoRoomsState, syncActiveRoom]);

  const openRoom = useCallback(
    (nextSlug, explicitRooms) => {
      const availableRooms = explicitRooms || roomsRef.current;
      const info = availableRooms.find(item => item.slug === nextSlug);
      if (!info) {
        if (availableRooms.length) {
          openRoom(availableRooms[0].slug, availableRooms);
        } else {
          showNoRoomsState();
        }
        return;
      }

      if (typingStopTimerRef.current) {
        clearTimeout(typingStopTimerRef.current);
        typingStopTimerRef.current = null;
      }
      if (roomRef.current && socketRef.current?.connected) {
        socketRef.current.emit('typing:stop', { room: roomRef.current });
      }

      lastMessageIdRef.current = 0;
      setNoRoomsNotice('');
      setRoom(nextSlug);
      roomRef.current = nextSlug;
      sessionStorage.setItem('room', nextSlug);
      setCopiedLink(false);
      setMembers([]);
      setMembersOpen(false);
      setSidebarOpen(false);
      setTypingUsers([]);
      setMessages([]);
      setRoomLoading(true);
      setHasMoreHistory(false);
      setMessageText('');
      setComposeError('');
      clearPendingImage();

      const sock = connectSocket();
      if (sock.connected) {
        syncActiveRoom(nextSlug, 0);
      }
    },
    [clearPendingImage, connectSocket, showNoRoomsState, syncActiveRoom]
  );

  const openRoomRef = useRef(openRoom);
  openRoomRef.current = openRoom;

  const startAuthenticatedApp = useCallback(
    async user => {
      setCurrentUser(user);
      currentUserRef.current = user;

      let joinError = '';
      let targetRoom = sessionStorage.getItem('room') || '';

      if (pendingInviteRef.current) {
        const code = pendingInviteRef.current;
        pendingInviteRef.current = '';
        setHasPendingInvite(false);
        clearInviteQueryParam();
        try {
          const response = await apiFetch('/rooms/join', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inviteCode: code })
          });
          if (response.status === 401) {
            handleUnauthorized();
            return;
          }
          if (!response.ok) {
            throw new Error((await response.text()) || 'Could not join this room.');
          }
          const joined = await response.json();
          if (joined?.slug) {
            targetRoom = joined.slug;
            sessionStorage.setItem('room', targetRoom);
          }
        } catch (err) {
          joinError = err?.message || 'Could not join this room.';
        }
      }

      let fetchedRooms = [];
      try {
        const response = await apiFetch('/rooms');
        if (response.status === 401) {
          handleUnauthorized();
          return;
        }
        if (response.ok) {
          fetchedRooms = await response.json();
          setRooms(fetchedRooms);
        }
      } catch {}

      connectSocket();

      if (!fetchedRooms.length) {
        showNoRoomsState(joinError || 'You have no study rooms yet.');
        return;
      }

      const initialSlug = fetchedRooms.some(r => r.slug === targetRoom)
        ? targetRoom
        : fetchedRooms[0].slug;
      openRoom(initialSlug, fetchedRooms);
      if (joinError) setComposeError(joinError);
    },
    [connectSocket, handleUnauthorized, openRoom, showNoRoomsState]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await apiFetch('/auth/me');
        if (!active) return;
        if (response.ok) {
          const data = await response.json();
          if (active) setAuthChecked(true);
          await startAuthenticatedApp(data.user);
          return;
        }
      } catch {}
      if (active) {
        setAuthChecked(true);
        if (pendingInviteRef.current) setAuthOpen(true);
      }
    })();

    return () => {
      active = false;
      disconnectSocket();
    };
  }, [disconnectSocket, startAuthenticatedApp]);

  useEffect(() => {
    const dialog = authDialogRef.current;
    if (!dialog) return;
    if (authOpen && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => {
        (authMode === 'signup' ? authNameRef.current : authEmailRef.current)?.focus();
      });
    } else if (!authOpen && dialog.open) {
      dialog.close();
    }
  }, [authOpen, authMode]);

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (!dialog) return;
    if (createOpen && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => createRoomInputRef.current?.focus());
    } else if (!createOpen && dialog.open) {
      dialog.close();
    }
  }, [createOpen]);

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    if (deleteTarget && !dialog.open) {
      dialog.showModal();
    } else if (!deleteTarget && dialog.open) {
      dialog.close();
    }
  }, [deleteTarget]);

  useEffect(() => {
    const dialog = viewerDialogRef.current;
    if (!dialog) return;
    if (viewerImage && !dialog.open) {
      dialog.showModal();
    } else if (!viewerImage && dialog.open) {
      dialog.close();
    }
  }, [viewerImage]);

  const loadOlderMessages = useCallback(async () => {
    if (!room || loadingOlder || !hasMoreHistory) return;
    const oldestSaved = messages.find(m => m.id);
    if (!oldestSaved?.id) return;

    setLoadingOlder(true);
    try {
      const response = await apiFetch(
        `/messages?room=${encodeURIComponent(room)}&before=${oldestSaved.id}&limit=40`
      );
      if (response.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!response.ok) return;
      const data = await response.json();
      const older = Array.isArray(data.messages) ? data.messages : [];
      if (feedRef.current) {
        scrollPreserveRef.current = feedRef.current.scrollHeight;
      }
      setMessages(prev => mergeMessages(prev, older));
      setHasMoreHistory(Boolean(data.hasMore));
    } finally {
      setLoadingOlder(false);
    }
  }, [handleUnauthorized, hasMoreHistory, loadingOlder, messages, room]);

  const handleFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el || loadingOlder || !hasMoreHistory) return;
    if (el.scrollTop < 80) {
      loadOlderMessages();
    }
  }, [hasMoreHistory, loadOlderMessages, loadingOlder]);

  const selectImageFile = file => {
    if (!file) return;
    setComposeError('');
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setComposeError('Please choose a PNG, JPEG, GIF, or WebP image.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setComposeError('Image must be 3 MB or smaller.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setPendingImage(reader.result);
      setPendingImageName(file.name || 'Pasted image');
      messageInputRef.current?.focus();
    };
    reader.onerror = () => {
      setComposeError('Could not read that image.');
      clearPendingImage();
    };
    reader.readAsDataURL(file);
  };

  const handleAuthSubmit = async event => {
    event.preventDefault();
    if (authSubmitting) return;
    const isSignup = authMode === 'signup';
    const endpoint = isSignup ? '/auth/signup' : '/auth/login';
    const payload = isSignup
      ? { email: authEmail.trim(), name: authName.trim(), password: authPassword }
      : { email: authEmail.trim(), password: authPassword };

    setAuthSubmitting(true);
    setAuthError('');
    try {
      const response = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!response.ok) {
        setAuthError((await response.text()) || 'Authentication failed.');
        return;
      }
      const data = await response.json();
      setAuthOpen(false);
      await startAuthenticatedApp(data.user);
    } catch {
      setAuthError('Could not connect — please try again.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    handleUnauthorized();
  };

  const handleCopyLink = async () => {
    if (!activeRoom?.inviteCode) return;
    const inviteUrl = `${location.origin}/?join=${encodeURIComponent(activeRoom.inviteCode)}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedLink(true);
    } catch {
      prompt('Share this room link with other students:', inviteUrl);
      return;
    }
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleCreateRoom = async event => {
    event.preventDefault();
    const trimmed = newRoomName.trim();
    if (!trimmed || creatingRoom) {
      createRoomInputRef.current?.focus();
      return;
    }
    setCreatingRoom(true);
    setRoomError('');
    try {
      const response = await apiFetch('/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed })
      });
      if (response.status === 401) {
        setCreateOpen(false);
        handleUnauthorized();
        return;
      }
      if (!response.ok) {
        setRoomError((await response.text()) || 'Could not create room.');
        return;
      }
      const created = await response.json();
      const nextRooms = [...rooms, created];
      setRooms(nextRooms);
      setCreateOpen(false);
      openRoom(created.slug, nextRooms);
    } catch {
      setRoomError('Could not create room — please try again');
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleDeleteRoom = async event => {
    event.preventDefault();
    const targetSlug = deleteTarget?.slug || room;
    if (!targetSlug || deletingRoom) return;
    setDeletingRoom(true);
    setDeleteError('');
    try {
      const response = await apiFetch('/rooms?room=' + encodeURIComponent(targetSlug), {
        method: 'DELETE'
      });
      if (response.status === 401) {
        setDeleteTarget(null);
        handleUnauthorized();
        return;
      }
      if (!response.ok) {
        setDeleteError((await response.text()) || 'Could not remove room.');
        return;
      }
      const remaining = rooms.filter(item => item.slug !== targetSlug);
      setRooms(remaining);
      setDeleteTarget(null);
      if (targetSlug === room) {
        if (remaining.length) openRoom(remaining[0].slug, remaining);
        else showNoRoomsState();
      }
    } catch {
      setDeleteError('Could not remove room — please try again.');
    } finally {
      setDeletingRoom(false);
    }
  };

  const sendMessagePayload = useCallback(
    async ({ targetRoom, body, image, clientMsgId }) => {
      const sock = socketRef.current;
      if (sock && sock.connected) {
        return new Promise(resolve => {
          sock.timeout(10000).emit(
            'message:send',
            { room: targetRoom, body, image, clientMsgId },
            (err, res) => {
              if (err) {
                resolve({ ok: false, error: 'Delivery timed out — click retry to resend.' });
                return;
              }
              resolve(res || { ok: false, error: 'No server acknowledgement.' });
            }
          );
        });
      }

      const response = await apiFetch('/messages?room=' + encodeURIComponent(targetRoom), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, image, clientMsgId })
      });
      if (response.status === 401) {
        handleUnauthorized();
        return { ok: false, error: 'Signed out.' };
      }
      if (!response.ok) {
        return { ok: false, error: (await response.text()) || 'Failed to send.' };
      }
      return { ok: true, message: await response.json() };
    },
    [handleUnauthorized]
  );

  const handleMessageInputChange = e => {
    const val = e.target.value;
    setMessageText(val);
    const sock = socketRef.current;
    if (!sock || !sock.connected || !room) return;

    if (!val.trim()) {
      if (typingStopTimerRef.current) {
        clearTimeout(typingStopTimerRef.current);
        typingStopTimerRef.current = null;
      }
      sock.emit('typing:stop', { room });
      return;
    }

    const now = Date.now();
    if (now - lastTypingEmitRef.current > 1200) {
      lastTypingEmitRef.current = now;
      sock.emit('typing:start', { room });
    }
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = setTimeout(() => {
      sock.emit('typing:stop', { room });
      typingStopTimerRef.current = null;
    }, 2200);
  };

  const submitMessage = async () => {
    const body = messageText.trim();
    if ((!body && !pendingImage) || sending || !room) return;

    const clientMsgId = createUuid();
    const optimistic = {
      id: null,
      clientMsgId,
      room,
      userId: currentUser.id,
      author: currentUser.name,
      avatarUrl: currentUser.avatarUrl,
      body,
      image: pendingImage,
      time: Date.now(),
      deliveryState: 'sending'
    };

    const targetRoom = room;
    const imageToSend = pendingImage;

    setSending(true);
    setComposeError('');
    setMessageText('');
    clearPendingImage();
    if (typingStopTimerRef.current) {
      clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    socketRef.current?.emit('typing:stop', { room: targetRoom });

    setMessages(prev => [...prev, optimistic]);
    scrollToBottom();

    const result = await sendMessagePayload({
      targetRoom,
      body,
      image: imageToSend,
      clientMsgId
    });

    setSending(false);
    if (result?.ok && result.message) {
      setMessages(prev => mergeMessages(prev, [{ ...result.message, deliveryState: 'sent' }]));
      if (result.message.id) {
        lastMessageIdRef.current = Math.max(lastMessageIdRef.current, result.message.id);
      }
    } else {
      setMessages(prev =>
        prev.map(m =>
          m.clientMsgId === clientMsgId
            ? { ...m, deliveryState: 'failed', errorText: result?.error || 'Failed to send' }
            : m
        )
      );
      setComposeError(result?.error || 'Delivery unconfirmed — retry sending.');
    }
    requestAnimationFrame(() => messageInputRef.current?.focus());
  };

  const handleSendMessage = async event => {
    event.preventDefault();
    await submitMessage();
  };

  const handleComposerKeyDown = event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitMessage();
    }
  };

  const retryFailedMessage = async failedMsg => {
    if (!failedMsg?.clientMsgId) return;
    setMessages(prev =>
      prev.map(m =>
        m.clientMsgId === failedMsg.clientMsgId ? { ...m, deliveryState: 'sending', errorText: '' } : m
      )
    );
    const result = await sendMessagePayload({
      targetRoom: failedMsg.room,
      body: failedMsg.body,
      image: failedMsg.image,
      clientMsgId: failedMsg.clientMsgId
    });
    if (result?.ok && result.message) {
      setMessages(prev => mergeMessages(prev, [{ ...result.message, deliveryState: 'sent' }]));
      if (result.message.id) {
        lastMessageIdRef.current = Math.max(lastMessageIdRef.current, result.message.id);
      }
      setComposeError('');
    } else {
      setMessages(prev =>
        prev.map(m =>
          m.clientMsgId === failedMsg.clientMsgId
            ? { ...m, deliveryState: 'failed', errorText: result?.error || 'Failed to send' }
            : m
        )
      );
    }
  };

  const openNewRoomModal = () => {
    if (!currentUser) {
      setAuthOpen(true);
      return;
    }
    setSidebarOpen(false);
    setNewRoomName('');
    setRoomError('');
    setCreateOpen(true);
  };

  const openAuthModal = useCallback((mode = 'login') => {
    setAuthMode(mode);
    setAuthError('');
    setAuthOpen(true);
  }, []);

  const promptDeleteRoom = info => {
    if (!info || deletingRoom) return;
    setDeleteError('');
    setDeleteTarget(info);
  };

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  const typingText = useMemo(() => {
    if (!typingUsers.length) return '';
    if (typingUsers.length === 1) return `${typingUsers[0].name} is typing…`;
    if (typingUsers.length === 2) return `${typingUsers[0].name} and ${typingUsers[1].name} are typing…`;
    return `${typingUsers[0].name} and ${typingUsers.length - 1} others are typing…`;
  }, [typingUsers]);

  return (
    <MotionConfig reducedMotion="user">
      {!currentUser ? (
        <div className="landing-shell">
          <header className="landing-header">
            <span className="brand">
              <BookOpen className="brand-icon" aria-hidden="true" />
              <span>Campus Study Room</span>
            </span>
            <div className="header-account">
              <button
                type="button"
                className="secondary theme-toggle-btn"
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
                onClick={toggleTheme}
              >
                {theme === 'dark' ? <Sun className="icon" aria-hidden="true" /> : <Moon className="icon" aria-hidden="true" />}
              </button>
              <button type="button" className="secondary" onClick={() => openAuthModal('login')}>
                Sign in
              </button>
              <button type="button" onClick={() => openAuthModal('signup')}>
                Create account
              </button>
            </div>
          </header>
          {authChecked ? (
            <FeaturesShowcase onOpenAuth={openAuthModal} />
          ) : (
            <div className="landing-loading" aria-busy="true">
              <Loader2 className="icon spin" aria-hidden="true" />
            </div>
          )}
        </div>
      ) : (
        <div className="shell">
          <header className="app-header">
            <div className="header-left">
              <button
                type="button"
                className="secondary mobile-menu-btn"
                aria-label={sidebarOpen ? 'Close rooms menu' : 'Open rooms menu'}
                aria-expanded={String(sidebarOpen)}
                onClick={() => setSidebarOpen(v => !v)}
              >
                {sidebarOpen ? <X className="icon" aria-hidden="true" /> : <Menu className="icon" aria-hidden="true" />}
              </button>
              <span className="brand">
                <BookOpen className="brand-icon" aria-hidden="true" />
                <span>Campus Study Room</span>
              </span>
            </div>
            <div className="header-account">
              <button
                type="button"
                className="secondary theme-toggle-btn"
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
                onClick={toggleTheme}
              >
                {theme === 'dark' ? <Sun className="icon" aria-hidden="true" /> : <Moon className="icon" aria-hidden="true" />}
              </button>
              <div className="identity-chip">
                <Avatar name={currentUser.name} avatarUrl={currentUser.avatarUrl} size="sm" />
                <span id="identity">{currentUser.name}</span>
              </div>
              <motion.button
                id="logout-btn"
                type="button"
                className="secondary btn-icon"
                whileTap={{ scale: 0.97 }}
                onClick={handleLogout}
              >
                <LogOut className="icon" aria-hidden="true" />
                <span className="hide-xs">Sign out</span>
              </motion.button>
            </div>
          </header>

          <main className="workspace-main">
            {sidebarOpen && (
              <div
                className="sidebar-backdrop"
                aria-hidden="true"
                onClick={() => setSidebarOpen(false)}
              />
            )}
            <aside className={`rooms-sidebar ${sidebarOpen ? 'is-open' : ''}`}>
              <div className="sidebar-head">
                <h2>Study rooms</h2>
                <button
                  type="button"
                  className="secondary sidebar-close-btn"
                  aria-label="Close rooms sidebar"
                  onClick={() => setSidebarOpen(false)}
                >
                  <X className="icon" aria-hidden="true" />
                </button>
              </div>
              <nav id="rooms" aria-label="Study rooms">
                <AnimatePresence initial={false}>
                  {rooms.map(item => {
                    const isCurrent = item.slug === room;
                    const actionLabel = item.isOwner ? 'Delete' : 'Leave';
                    return (
                      <motion.div
                        key={item.slug}
                        layout
                        initial={{ opacity: 0, x: -8 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: -8 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        className="room-item"
                      >
                        <button
                          type="button"
                          className="room-select"
                          data-room={item.slug}
                          aria-current={String(isCurrent)}
                          onClick={() => {
                            if (item.slug !== room) openRoom(item.slug);
                            else setSidebarOpen(false);
                          }}
                        >
                          <Hash className="icon" aria-hidden="true" />
                          <span className="room-label">{item.name}</span>
                          {item.unreadCount > 0 && (
                            <span className="unread-badge" aria-label={`${item.unreadCount} unread messages`}>
                              {item.unreadCount > 99 ? '99+' : item.unreadCount}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className="room-delete"
                          aria-label={`${actionLabel} ${item.name}`}
                          title={`${actionLabel} ${item.name}`}
                          onClick={() => promptDeleteRoom(item)}
                        >
                          <Trash2 className="icon" aria-hidden="true" />
                        </button>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </nav>
              <motion.button
                id="new-room"
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={openNewRoomModal}
              >
                <Plus className="icon" aria-hidden="true" />
                <span>New room</span>
              </motion.button>
            </aside>

            <section id="room-section">
              <div className="top">
                <div className="top-title-group">
                  <h1 id="title">
                    {activeRoom
                      ? activeRoom.name
                      : currentUser && !rooms.length
                        ? 'Your study rooms'
                        : 'Select a room'}
                  </h1>
                  {status.visible && (
                    <span id="status" role="status" data-state={status.state}>
                      <span className="dot" aria-hidden="true" />
                      <span className="status-text">{status.text}</span>
                    </span>
                  )}
                </div>
                <div className="top-meta">
                  {activeRoom?.inviteCode && (
                    <motion.button
                      id="copy-link"
                      type="button"
                      className="secondary btn-icon"
                      whileTap={{ scale: 0.97 }}
                      onClick={handleCopyLink}
                    >
                      {copiedLink ? <Check className="icon" aria-hidden="true" /> : <Copy className="icon" aria-hidden="true" />}
                      <span>{copiedLink ? 'Copied!' : 'Invite link'}</span>
                    </motion.button>
                  )}
                  {activeRoom && (
                    <div className="members-dropdown-wrap" ref={membersWrapRef}>
                      <button
                        type="button"
                        id="joinees"
                        className="secondary"
                        aria-expanded={String(membersOpen)}
                        onClick={() => setMembersOpen(v => !v)}
                      >
                        <Users className="icon" aria-hidden="true" />
                        <span>
                          {onlineCount} online · {members.length || activeRoom.memberCount || 1}
                        </span>
                      </button>
                      {membersOpen && (
                        <div className="members-popover" role="region" aria-label="Room members">
                          <div className="members-popover-head">
                            <span>Room members</span>
                            <span className="members-count">{onlineCount} online</span>
                          </div>
                          <ul className="members-list">
                            {members.map(m => (
                              <li key={m.id} className="member-row">
                                <Avatar name={m.name} avatarUrl={m.avatarUrl} size="sm" online={m.online} />
                                <span className="member-name">{m.name}</span>
                                {m.role !== 'member' && (
                                  <span className="member-role">{m.role}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                  {activeRoom && (
                    <motion.button
                      id="delete-room"
                      type="button"
                      className="danger-outline btn-icon"
                      whileTap={{ scale: 0.97 }}
                      onClick={() => promptDeleteRoom(activeRoom)}
                    >
                      <Trash2 className="icon" aria-hidden="true" />
                      <span className="hide-xs">{activeRoom.isOwner ? 'Delete' : 'Leave'}</span>
                    </motion.button>
                  )}
                </div>
              </div>

              <div id="feed" ref={feedRef} role="log" aria-label="Messages" onScroll={handleFeedScroll}>
                {hasMoreHistory && (
                  <div className="load-older-wrap">
                    <button
                      type="button"
                      className="secondary btn-icon load-older-btn"
                      disabled={loadingOlder}
                      onClick={loadOlderMessages}
                    >
                      {loadingOlder ? (
                        <Loader2 className="icon spin" aria-hidden="true" />
                      ) : (
                        <ChevronUp className="icon" aria-hidden="true" />
                      )}
                      <span>{loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}</span>
                    </button>
                  </div>
                )}

                {currentUser && !rooms.length ? (
                  <motion.div
                    id="empty-rooms"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <p className="empty-heading">{noRoomsNotice || 'You have no study rooms yet.'}</p>
                    <p className="empty-sub">
                      Create a private room and share its link with classmates, or open a room link shared with you.
                    </p>
                    <motion.button
                      type="button"
                      className="btn-icon"
                      whileTap={{ scale: 0.97 }}
                      onClick={openNewRoomModal}
                    >
                      <Plus className="icon" aria-hidden="true" />
                      <span>Create your first room</span>
                    </motion.button>
                  </motion.div>
                ) : activeRoom && roomLoading && messages.length === 0 ? (
                  <FeedSkeleton />
                ) : activeRoom && messages.length === 0 ? (
                  <motion.div
                    id="empty"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.2 }}
                  >
                    <p className="empty-title">Welcome to #{activeRoom.name}</p>
                    <p className="empty-hint">Send a message or paste an image to start studying together.</p>
                  </motion.div>
                ) : (
                  <AnimatePresence initial={false}>
                    {messages.map(msg => {
                      const formattedTime = formatMessageTime(msg.time);
                      const altText = msg.body
                        ? `Image from ${msg.author}: ${msg.body}`
                        : `Image shared by ${msg.author}`;
                      const isOwn = msg.userId === currentUser.id;
                      return (
                        <motion.article
                          key={msg.id || msg.clientMsgId || `${msg.author}-${msg.time}`}
                          className={`msg-item ${msg.deliveryState === 'sending' ? 'is-pending' : ''}`}
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        >
                          <div className="msg-row">
                            <Avatar name={msg.author} avatarUrl={msg.avatarUrl} size="lg" />
                            <div className="msg-content">
                              <div className="meta">
                                <span className="author">{msg.author}</span>
                                <time>{formattedTime}</time>
                                {isOwn && msg.deliveryState === 'sending' && (
                                  <span className="delivery-badge" title="Sending…">
                                    <Clock className="delivery-icon" aria-hidden="true" />
                                  </span>
                                )}
                                {isOwn && msg.deliveryState === 'sent' && (
                                  <span className="delivery-badge is-sent" title="Delivered">
                                    <CheckCheck className="delivery-icon" aria-hidden="true" />
                                  </span>
                                )}
                                {isOwn && msg.deliveryState === 'failed' && (
                                  <button
                                    type="button"
                                    className="retry-msg-btn"
                                    onClick={() => retryFailedMessage(msg)}
                                  >
                                    <AlertCircle className="delivery-icon" aria-hidden="true" />
                                    <RotateCcw className="delivery-icon" aria-hidden="true" />
                                    <span>Retry</span>
                                  </button>
                                )}
                              </div>
                              {msg.body && <p>{msg.body}</p>}
                              {msg.image && (
                                <motion.button
                                  type="button"
                                  className="attachment"
                                  aria-label={`View ${altText}`}
                                  whileHover={{ scale: 1.01 }}
                                  whileTap={{ scale: 0.99 }}
                                  onClick={() =>
                                    setViewerImage({
                                      src: msg.image,
                                      alt: altText,
                                      caption: `${msg.author} • ${formattedTime}`
                                    })
                                  }
                                >
                                  <img src={msg.image} alt={altText} loading="lazy" onLoad={scrollToBottom} />
                                </motion.button>
                              )}
                            </div>
                          </div>
                        </motion.article>
                      );
                    })}
                  </AnimatePresence>
                )}
              </div>

              {activeRoom && (
                <form id="compose" onSubmit={handleSendMessage}>
                  <div className="typing-bar" aria-live="polite">
                    {typingText}
                  </div>
                  <AnimatePresence>
                    {pendingImage && (
                      <motion.div
                        id="preview"
                        initial={{ opacity: 0, height: 0, marginBottom: 0 }}
                        animate={{ opacity: 1, height: 'auto', marginBottom: 10 }}
                        exit={{ opacity: 0, height: 0, marginBottom: 0 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        style={{ overflow: 'hidden' }}
                      >
                        <img id="preview-img" src={pendingImage} alt="Selected image preview" />
                        <span id="preview-name">{pendingImageName}</span>
                        <button
                          type="button"
                          id="remove-image"
                          className="secondary btn-icon"
                          aria-label="Remove image"
                          onClick={() => {
                            clearPendingImage();
                            messageInputRef.current?.focus();
                          }}
                        >
                          <X className="icon" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                  <div className="composer-box">
                    <input
                      ref={fileInputRef}
                      id="image-input"
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      hidden
                      onChange={e => selectImageFile(e.target.files?.[0])}
                    />
                    <motion.button
                      type="button"
                      id="attach"
                      className="secondary"
                      aria-label="Attach image"
                      title="Attach image"
                      whileTap={{ scale: 0.95 }}
                      onClick={() => {
                        if (!sending) fileInputRef.current?.click();
                      }}
                    >
                      <ImagePlus className="icon" aria-hidden="true" />
                    </motion.button>
                    <textarea
                      ref={messageInputRef}
                      id="message"
                      rows={1}
                      maxLength={MAX_MESSAGE_LENGTH}
                      aria-label={`Message ${activeRoom.name}`}
                      placeholder={`Message #${activeRoom.name} (Enter to send, Shift+Enter for newline)`}
                      value={messageText}
                      onChange={handleMessageInputChange}
                      onKeyDown={handleComposerKeyDown}
                      onPaste={e => {
                        const item = [...(e.clipboardData?.items || [])].find(i =>
                          i.type.startsWith('image/')
                        );
                        if (!item) return;
                        e.preventDefault();
                        selectImageFile(item.getAsFile());
                      }}
                    />
                    <motion.button
                      id="send"
                      type="submit"
                      className="btn-icon"
                      disabled={sending || (!messageText.trim() && !pendingImage)}
                      whileTap={{ scale: 0.97 }}
                    >
                      <SendHorizontal className="icon" aria-hidden="true" />
                      <span className="hide-xs">Send</span>
                    </motion.button>
                  </div>
                  <small id="error" role="alert">
                    {composeError}
                  </small>
                </form>
              )}
            </section>
          </main>
        </div>
      )}

      <dialog ref={authDialogRef} id="auth-dialog" onClose={() => setAuthOpen(false)}>
        <form id="auth-form" onSubmit={handleAuthSubmit}>
          <div className="auth-header-row">
            <h2 id="auth-heading">{authMode === 'signup' ? 'Create account' : 'Sign in'}</h2>
            <button
              type="button"
              className="secondary auth-close-btn"
              aria-label="Close sign in dialog"
              onClick={() => setAuthOpen(false)}
            >
              <X className="icon" aria-hidden="true" />
            </button>
          </div>
          {hasPendingInvite && (
            <p id="auth-invite-note" className="auth-note">
              Sign in or create an account to join this study room.
            </p>
          )}
          <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              id="tab-login"
              role="tab"
              aria-selected={String(authMode === 'login')}
              className="auth-tab"
              onClick={() => {
                setAuthMode('login');
                setAuthError('');
                requestAnimationFrame(() => authEmailRef.current?.focus());
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              id="tab-signup"
              role="tab"
              aria-selected={String(authMode === 'signup')}
              className="auth-tab"
              onClick={() => {
                setAuthMode('signup');
                setAuthError('');
                requestAnimationFrame(() => authNameRef.current?.focus());
              }}
            >
              Create account
            </button>
          </div>
          {authMode === 'signup' && (
            <div className="field" id="auth-name-field">
              <label htmlFor="auth-name">Display name</label>
              <input
                ref={authNameRef}
                id="auth-name"
                maxLength={32}
                required
                autoComplete="name"
                placeholder="Your name"
                value={authName}
                onChange={e => setAuthName(e.target.value)}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              ref={authEmailRef}
              id="auth-email"
              type="email"
              maxLength={120}
              required
              autoComplete="email"
              placeholder="student@campus.edu"
              value={authEmail}
              onChange={e => setAuthEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              minLength={6}
              maxLength={128}
              required
              autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
              placeholder="At least 6 characters"
              value={authPassword}
              onChange={e => setAuthPassword(e.target.value)}
            />
          </div>
          <small id="auth-error" role="alert">
            {authError}
          </small>
          <div className="actions">
            <button id="auth-submit" type="submit" disabled={authSubmitting}>
              {authMode === 'signup' ? 'Create account' : 'Sign in'}
            </button>
          </div>
        </form>
      </dialog>

      <dialog ref={createDialogRef} id="create-room" onClose={() => setCreateOpen(false)}>
        <form id="room-form" onSubmit={handleCreateRoom}>
          <h2>Create a study room</h2>
          <label htmlFor="room-name">Room name</label>
          <input
            ref={createRoomInputRef}
            id="room-name"
            maxLength={40}
            required
            autoComplete="off"
            placeholder="Operating Systems"
            value={newRoomName}
            onChange={e => setNewRoomName(e.target.value)}
          />
          <small id="room-error" role="alert">
            {roomError}
          </small>
          <div className="actions">
            <button type="button" id="cancel-room" className="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </button>
            <button id="create-room-submit" type="submit" disabled={creatingRoom}>
              Create room
            </button>
          </div>
        </form>
      </dialog>

      <dialog ref={deleteDialogRef} id="confirm-delete" onClose={() => setDeleteTarget(null)}>
        <form id="delete-room-form" onSubmit={handleDeleteRoom}>
          <h2 id="delete-room-heading">
            {deleteTarget
              ? deleteTarget.isOwner
                ? `Delete "${deleteTarget.name}"?`
                : `Leave "${deleteTarget.name}"?`
              : 'Delete room?'}
          </h2>
          <p id="delete-room-text" className="dialog-copy">
            {deleteTarget?.isOwner
              ? 'This permanently deletes the room and all its messages for everyone.'
              : 'This removes the room from your account. You can rejoin later with the room link.'}
          </p>
          <small id="delete-room-error" role="alert">
            {deleteError}
          </small>
          <div className="actions">
            <button type="button" id="cancel-delete" className="secondary" onClick={() => setDeleteTarget(null)}>
              Cancel
            </button>
            <button id="confirm-delete-submit" type="submit" className="danger" disabled={deletingRoom}>
              {deleteTarget?.isOwner ? 'Delete room' : 'Leave room'}
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        ref={viewerDialogRef}
        id="image-viewer"
        aria-label="Image preview"
        onClick={event => {
          if (event.target === viewerDialogRef.current) setViewerImage(null);
        }}
        onClose={() => setViewerImage(null)}
      >
        <div className="viewer-bar">
          <span id="viewer-caption">{viewerImage?.caption || ''}</span>
          <button
            type="button"
            id="viewer-close"
            className="secondary btn-icon"
            aria-label="Close image"
            onClick={() => setViewerImage(null)}
          >
            <X className="icon" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>
        <div className="viewer-body">
          {viewerImage && <img id="viewer-img" src={viewerImage.src} alt={viewerImage.alt} />}
        </div>
      </dialog>
    </MotionConfig>
  );
}

createRoot(document.getElementById('root')).render(<App />);
