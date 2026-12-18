import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import FeaturesShowcase from './FeaturesShowcase';
import {
  Check,
  Copy,
  Hash,
  ImagePlus,
  LogOut,
  Plus,
  SendHorizontal,
  Trash2,
  Users,
  X
} from 'lucide-react';

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const POLL_INTERVAL_MS = 2000;

function getOrCreateClientId() {
  let id = sessionStorage.getItem('clientId');
  if (!id) {
    id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    sessionStorage.setItem('clientId', id);
  }
  return id;
}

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

function App() {
  const [currentUser, setCurrentUser] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [rooms, setRooms] = useState([]);
  const [room, setRoom] = useState(() => sessionStorage.getItem('room') || '');
  const [messages, setMessages] = useState([]);
  const [noRoomsNotice, setNoRoomsNotice] = useState('');
  const [joinees, setJoinees] = useState(null);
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

  // Refs for mutable async coordination & DOM focus/dialogs
  const clientIdRef = useRef(getOrCreateClientId());
  const pendingInviteRef = useRef(new URLSearchParams(location.search).get('join') || '');
  const pollTimerRef = useRef(null);
  const copyTimerRef = useRef(null);
  const syncGenRef = useRef(0);
  const lastMessageIdRef = useRef(0);
  const roomsRef = useRef(rooms);
  const roomRef = useRef(room);
  const connectedRef = useRef(connected);
  const currentUserRef = useRef(currentUser);

  roomsRef.current = rooms;
  roomRef.current = room;
  connectedRef.current = connected;
  currentUserRef.current = currentUser;

  const feedRef = useRef(null);
  const fileInputRef = useRef(null);
  const messageInputRef = useRef(null);
  const authDialogRef = useRef(null);
  const authNameRef = useRef(null);
  const authEmailRef = useRef(null);
  const createDialogRef = useRef(null);
  const createRoomInputRef = useRef(null);
  const deleteDialogRef = useRef(null);
  const viewerDialogRef = useRef(null);

  const activeRoom = rooms.find(item => item.slug === room) || null;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    syncGenRef.current += 1;
  }, []);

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

  const handleUnauthorized = useCallback(() => {
    stopPolling();
    setCurrentUser(null);
    setRooms([]);
    setRoom('');
    setMessages([]);
    setNoRoomsNotice('');
    lastMessageIdRef.current = 0;
    setConnected(false);
    sessionStorage.removeItem('room');
    setStatus({ visible: false, state: 'connecting', text: 'Connecting' });
    setJoinees(null);
    clearPendingImage();
    setAuthPassword('');
    setAuthError('');
    setAuthChecked(true);
    setAuthOpen(true);
  }, [clearPendingImage, stopPolling]);

  const showNoRoomsState = useCallback((noticeText = 'You have no study rooms yet.') => {
    stopPolling();
    setRoom('');
    setMessages([]);
    lastMessageIdRef.current = 0;
    setConnected(false);
    sessionStorage.removeItem('room');
    setStatus({ visible: false, state: 'connecting', text: 'Connecting' });
    setJoinees(null);
    clearPendingImage();
    setNoRoomsNotice(noticeText);
  }, [clearPendingImage, stopPolling]);

  const applyRooms = useCallback(list => {
    setRooms(prev => {
      const changed =
        list.length !== prev.length ||
        list.some(
          (item, index) =>
            prev[index]?.slug !== item.slug ||
            prev[index]?.name !== item.name ||
            prev[index]?.inviteCode !== item.inviteCode ||
            prev[index]?.isOwner !== item.isOwner
        );
      return changed ? list.slice() : prev;
    });
  }, []);

  const syncLoop = useCallback(
    async (gen, targetRoom) => {
      if (gen !== syncGenRef.current || !currentUserRef.current) return;
      const isInitial = !connectedRef.current && lastMessageIdRef.current === 0;
      try {
        const params = new URLSearchParams({
          room: targetRoom,
          after: String(lastMessageIdRef.current),
          clientId: clientIdRef.current
        });
        const response = await fetch('/sync?' + params.toString());
        if (gen !== syncGenRef.current) return;

        if (response.status === 401) {
          handleUnauthorized();
          return;
        }

        if (response.status === 403 || response.status === 404) {
          let nextRooms = roomsRef.current.filter(item => item.slug !== targetRoom);
          const listRes = await fetch('/rooms').catch(() => null);
          if (listRes?.ok) {
            nextRooms = await listRes.json();
          }
          setRooms(nextRooms);
          if (nextRooms.length) {
            openRoomRef.current(nextRooms[0].slug, nextRooms);
          } else {
            showNoRoomsState('This room is no longer available.');
          }
          return;
        }

        if (!response.ok) throw new Error();
        const data = await response.json();
        if (gen !== syncGenRef.current) return;

        if (Array.isArray(data.rooms)) {
          applyRooms(data.rooms);
        }

        const incoming = Array.isArray(data.messages) ? data.messages : [];
        if (isInitial) {
          const maxId = incoming.reduce((max, m) => (m.id && m.id > max ? m.id : max), 0);
          lastMessageIdRef.current = maxId;
          setMessages(incoming);
          if (incoming.length) scrollToBottom();
        } else if (incoming.length) {
          setMessages(prev => {
            const seen = new Set(prev.map(m => m.id).filter(Boolean));
            const fresh = [];
            for (const msg of incoming) {
              if (msg.id && (msg.id <= lastMessageIdRef.current || seen.has(msg.id))) continue;
              if (msg.id) {
                lastMessageIdRef.current = Math.max(lastMessageIdRef.current, msg.id);
                seen.add(msg.id);
              }
              fresh.push(msg);
            }
            if (!fresh.length) return prev;
            scrollToBottom();
            return [...prev, ...fresh];
          });
        }

        setJoinees(typeof data.count === 'number' ? data.count : null);
        setConnected(true);
        setStatus({ visible: true, state: 'live', text: 'Live' });
      } catch {
        if (gen !== syncGenRef.current) return;
        setConnected(false);
        setStatus({ visible: true, state: 'connecting', text: 'Reconnecting…' });
      }

      if (gen === syncGenRef.current && currentUserRef.current) {
        pollTimerRef.current = setTimeout(() => syncLoop(gen, targetRoom), POLL_INTERVAL_MS);
      }
    },
    [applyRooms, handleUnauthorized, scrollToBottom, showNoRoomsState]
  );

  const openRoom = useCallback(
    (nextSlug, explicitRooms) => {
      const availableRooms = explicitRooms || roomsRef.current;
      const prevRoom = roomRef.current;
      const info = availableRooms.find(item => item.slug === nextSlug);
      if (!info) {
        if (availableRooms.length) {
          openRoom(availableRooms[0].slug, availableRooms);
        } else {
          showNoRoomsState();
        }
        return;
      }

      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }

      if (connectedRef.current && prevRoom && prevRoom !== nextSlug) {
        fetch(
          `/presence?room=${encodeURIComponent(prevRoom)}&clientId=${encodeURIComponent(clientIdRef.current)}`,
          { method: 'DELETE', keepalive: true }
        ).catch(() => {});
      }

      syncGenRef.current += 1;
      const gen = syncGenRef.current;
      lastMessageIdRef.current = 0;

      setNoRoomsNotice('');
      setRoom(nextSlug);
      sessionStorage.setItem('room', nextSlug);
      setConnected(false);
      setCopiedLink(false);
      setJoinees(null);
      setStatus({ visible: true, state: 'connecting', text: 'Connecting…' });
      setMessages([]);
      setMessageText('');
      setComposeError('');
      clearPendingImage();

      syncLoop(gen, nextSlug);
    },
    [clearPendingImage, showNoRoomsState, syncLoop]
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
          const response = await fetch('/rooms/join', {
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
        const response = await fetch('/rooms');
        if (response.status === 401) {
          handleUnauthorized();
          return;
        }
        if (response.ok) {
          fetchedRooms = await response.json();
          setRooms(fetchedRooms);
        }
      } catch {}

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
    [handleUnauthorized, openRoom, showNoRoomsState]
  );

  // Boot & pagehide beacon
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await fetch('/auth/me');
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

    const onPageHide = () => {
      if (currentUserRef.current && roomRef.current && navigator.sendBeacon) {
        navigator.sendBeacon(
          `/presence?room=${encodeURIComponent(roomRef.current)}&clientId=${encodeURIComponent(clientIdRef.current)}`
        );
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      active = false;
      window.removeEventListener('pagehide', onPageHide);
      stopPolling();
    };
  }, [startAuthenticatedApp, stopPolling]);

  // Sync native <dialog> modals with React state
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
      const response = await fetch(endpoint, {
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
    if (connected && room) {
      fetch(
        `/presence?room=${encodeURIComponent(room)}&clientId=${encodeURIComponent(clientIdRef.current)}`,
        { method: 'DELETE', keepalive: true }
      ).catch(() => {});
    }
    await fetch('/auth/logout', { method: 'POST' }).catch(() => {});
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
      const response = await fetch('/rooms', {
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
      const response = await fetch('/rooms?room=' + encodeURIComponent(targetSlug), {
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

  const handleSendMessage = async event => {
    event.preventDefault();
    const body = messageText.trim();
    if ((!body && !pendingImage) || sending || !connected) return;
    setSending(true);
    setComposeError('');
    try {
      const response = await fetch('/messages?room=' + encodeURIComponent(room), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, image: pendingImage })
      });
      if (response.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!response.ok) throw new Error((await response.text()) || 'Failed');
      const saved = await response.json();
      setMessageText('');
      clearPendingImage();
      setMessages(prev => {
        if (saved.id && (saved.id <= lastMessageIdRef.current || prev.some(m => m.id === saved.id))) {
          return prev;
        }
        if (saved.id) lastMessageIdRef.current = Math.max(lastMessageIdRef.current, saved.id);
        scrollToBottom();
        return [...prev, saved];
      });
    } catch (err) {
      setComposeError(
        err?.message && err.message !== 'Failed'
          ? err.message
          : 'Delivery unconfirmed — check the chat before retrying'
      );
    } finally {
      setSending(false);
      requestAnimationFrame(() => messageInputRef.current?.focus());
    }
  };

  const openNewRoomModal = () => {
    if (!currentUser) {
      setAuthOpen(true);
      return;
    }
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

  return (
    <MotionConfig reducedMotion="user">
      {!currentUser ? (
        <div className="landing-shell">
          <header className="landing-header">
            <span className="brand">Campus Study Room</span>
            <div className="header-account">
              <button
                type="button"
                className="secondary"
                onClick={() => openAuthModal('login')}
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('signup')}
              >
                Create account
              </button>
            </div>
          </header>
          {authChecked ? (
            <FeaturesShowcase onOpenAuth={openAuthModal} />
          ) : (
            <div className="landing-loading" aria-busy="true" />
          )}
        </div>
      ) : (
      <div className="shell">
        <header>
          <span className="brand">Campus Study Room</span>
          <div className="header-account">
            <span id="identity">{currentUser?.name || ''}</span>
            {currentUser && (
              <motion.button
                id="logout-btn"
                type="button"
                className="secondary btn-icon"
                whileTap={{ scale: 0.97 }}
                onClick={handleLogout}
              >
                <LogOut className="icon" aria-hidden="true" />
                <span>Sign out</span>
              </motion.button>
            )}
          </div>
        </header>

        <main>
          <aside>
            <h2>Study rooms</h2>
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
                          if (!sending && item.slug !== room) openRoom(item.slug);
                        }}
                      >
                        <Hash className="icon" aria-hidden="true" />
                        <span>{item.name}</span>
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
              <h1 id="title">
                {activeRoom
                  ? activeRoom.name
                  : currentUser && !rooms.length
                    ? 'Your study rooms'
                    : 'Select a room'}
              </h1>
              <div className="top-meta">
                {activeRoom?.inviteCode && (
                  <motion.button
                    id="copy-link"
                    type="button"
                    className="secondary btn-icon"
                    whileTap={{ scale: 0.97 }}
                    onClick={handleCopyLink}
                  >
                    {copiedLink ? (
                      <Check className="icon" aria-hidden="true" />
                    ) : (
                      <Copy className="icon" aria-hidden="true" />
                    )}
                    <span>{copiedLink ? 'Link copied!' : 'Copy room link'}</span>
                  </motion.button>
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
                    <span>{activeRoom.isOwner ? 'Delete room' : 'Leave room'}</span>
                  </motion.button>
                )}
                <span id="joinees" aria-live="polite">
                  {typeof joinees === 'number' && (
                    <>
                      <Users className="icon" aria-hidden="true" />
                      <span>
                        {joinees} {joinees === 1 ? 'student' : 'students'} joined
                      </span>
                    </>
                  )}
                </span>
                {status.visible && (
                  <span id="status" role="status" data-state={status.state}>
                    <span className="dot" aria-hidden="true" />
                    <span className="status-text">{status.text}</span>
                  </span>
                )}
              </div>
            </div>

            <div id="feed" ref={feedRef} role="log" aria-label="Messages">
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
              ) : activeRoom && connected && messages.length === 0 ? (
                <motion.p
                  id="empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.2 }}
                >
                  Start the conversation in {activeRoom.name}
                </motion.p>
              ) : (
                <AnimatePresence initial={false}>
                  {messages.map(msg => {
                    const formattedTime = formatMessageTime(msg.time);
                    const altText = msg.body
                      ? `Image from ${msg.author}: ${msg.body}`
                      : `Image shared by ${msg.author}`;
                    return (
                      <motion.article
                        key={msg.id || `${msg.author}-${msg.time}`}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                      >
                        <div className="meta">
                          <span className="author">{msg.author}</span>
                          <time>{formattedTime}</time>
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
                      </motion.article>
                    );
                  })}
                </AnimatePresence>
              )}
            </div>

            {activeRoom && (
              <form id="compose" onSubmit={handleSendMessage}>
                <label htmlFor="message">Message to the room</label>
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
                <div className="row">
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
                  <input
                    ref={messageInputRef}
                    id="message"
                    maxLength={1000}
                    autoComplete="off"
                    readOnly={sending}
                    placeholder={`Message ${activeRoom.name}`}
                    value={messageText}
                    onChange={e => setMessageText(e.target.value)}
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
                    disabled={sending || !connected}
                    whileTap={{ scale: 0.97 }}
                  >
                    <SendHorizontal className="icon" aria-hidden="true" />
                    <span>Send</span>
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

      <dialog
        ref={authDialogRef}
        id="auth-dialog"
        onClose={() => setAuthOpen(false)}
      >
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

      <dialog
        ref={createDialogRef}
        id="create-room"
        onClose={() => setCreateOpen(false)}
      >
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
            <button
              type="button"
              id="cancel-room"
              className="secondary"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </button>
            <button id="create-room-submit" type="submit" disabled={creatingRoom}>
              Create room
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        ref={deleteDialogRef}
        id="confirm-delete"
        onClose={() => setDeleteTarget(null)}
      >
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
            <button
              type="button"
              id="cancel-delete"
              className="secondary"
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </button>
            <button
              id="confirm-delete-submit"
              type="submit"
              className="danger"
              disabled={deletingRoom}
            >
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
