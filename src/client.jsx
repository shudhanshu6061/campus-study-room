import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { io } from 'socket.io-client';
import FeaturesShowcase from './FeaturesShowcase';
import Avatar from './components/Avatar';
import MessageItem from './components/MessageItem';
import PomodoroPanel, { computeLiveRemaining, formatMmSs, playCompletionChime } from './components/PomodoroPanel';
import DoubtsPanel from './components/DoubtsPanel';
import ResourcesPanel from './components/ResourcesPanel';
import QuizzesPanel from './components/QuizzesPanel';
import TasksPanel from './components/TasksPanel';
import DashboardPanel from './components/DashboardPanel';
import ProfileSettingsModal from './components/ProfileSettingsModal';
import RoomSettingsModal from './components/RoomSettingsModal';
import NotificationsModal from './components/NotificationsModal';
import { apiFetch, createUuid } from './lib/api';
import {
  ArrowDown,
  Atom,
  Bell,
  BookOpen,
  Bookmark,
  Calculator,
  Check,
  CheckSquare,
  ChevronUp,
  Code2,
  Copy,
  Cpu,
  Download,
  FileText,
  FlaskConical,
  FolderOpen,
  GraduationCap,
  Hash,
  HelpCircle,
  LayoutDashboard,
  ListChecks,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelRight,
  Paperclip,
  Pin,
  PinOff,
  Plus,
  Reply,
  Search,
  SendHorizontal,
  Settings,
  Sun,
  Timer,
  Trash2,
  Upload,
  User,
  Users,
  X
} from 'lucide-react';

const ROOM_ICONS = {
  hash: Hash,
  book: BookOpen,
  code: Code2,
  cpu: Cpu,
  atom: Atom,
  flask: FlaskConical,
  calculator: Calculator,
  graduation: GraduationCap
};

function RoomIcon({ icon, className = 'icon' }) {
  const IconComp = ROOM_ICONS[icon] || Hash;
  return <IconComp className={className} aria-hidden="true" />;
}

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_DOC_BYTES = 10 * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 2000;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const ALLOWED_DOC_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);
const ALLOWED_EXT_FALLBACK = new Set(['.pdf', '.txt', '.md', '.docx', '.pptx', '.xlsx']);

function getDayKey(value) {
  const d = new Date(value);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDateSeparator(value) {
  const date = new Date(value);
  const now = new Date();
  const todayKey = getDayKey(now);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const key = getDayKey(date);
  if (key === todayKey) return 'Today';
  if (key === getDayKey(yesterday)) return 'Yesterday';
  return date.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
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
  const [authChecked, setAuthChecked] = useState(() => {
    try {
      const hasInvite = Boolean(new URLSearchParams(window.location.search).get('join'));
      return !hasInvite && localStorage.getItem('csr_has_session') !== '1';
    } catch {
      return true;
    }
  });
  const [rooms, setRooms] = useState([]);
  const [room, setRoom] = useState(() => sessionStorage.getItem('room') || '');
  const [messages, setMessages] = useState([]);
  const [pinnedMessages, setPinnedMessages] = useState([]);
  const [roomLoading, setRoomLoading] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [noRoomsNotice, setNoRoomsNotice] = useState('');
  const [members, setMembers] = useState([]);
  const [membersOpen, setMembersOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const [savedBookmarks, setSavedBookmarks] = useState([]);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [typingUsers, setTypingUsers] = useState([]);
  const [status, setStatus] = useState({ visible: false, state: 'connecting', text: 'Connecting' });
  const [connected, setConnected] = useState(false);

  // Scroll & highlight state
  const [showJumpLatest, setShowJumpLatest] = useState(false);
  const [unseenScrolledCount, setUnseenScrolledCount] = useState(0);
  const [highlightedMsgId, setHighlightedMsgId] = useState(null);
  const [toast, setToast] = useState(null);

  // Compose & attachment state
  const [messageText, setMessageText] = useState('');
  const [replyTarget, setReplyTarget] = useState(null);
  const [pendingAttachment, setPendingAttachment] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [sending, setSending] = useState(false);
  const [composeError, setComposeError] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [mentionMatch, setMentionMatch] = useState(null);
  const [mentionIndex, setMentionIndex] = useState(0);

  // Modals state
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

  const [createOpen, setCreateOpen] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [roomError, setRoomError] = useState('');
  const [creatingRoom, setCreatingRoom] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deletingRoom, setDeletingRoom] = useState(false);

  const [viewerImage, setViewerImage] = useState(null);
  const [viewerPdf, setViewerPdf] = useState(null);

  // Phase 3: Room Tabs, Pomodoro, Doubts, Resources
  const [activeTab, setActiveTab] = useState('chat');
  const [pomodoroState, setPomodoroState] = useState(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [pomodoroHistory, setPomodoroHistory] = useState([]);
  const [todayStudyStats, setTodayStudyStats] = useState({ focusSeconds: 0, sessionsCount: 0 });
  const [pomoSoundEnabled, setPomoSoundEnabled] = useState(() => localStorage.getItem('csr_pomo_sound') !== '0');
  const [pomoBadgeTick, setPomoBadgeTick] = useState('');

  const [doubts, setDoubts] = useState([]);
  const [doubtsLoading, setDoubtsLoading] = useState(false);
  const [doubtStatusFilter, setDoubtStatusFilter] = useState('all');
  const [doubtSearchQuery, setDoubtSearchQuery] = useState('');

  const [resources, setResources] = useState([]);
  const [resourcesLoading, setResourcesLoading] = useState(false);
  const [resourceCategory, setResourceCategory] = useState('all');
  const [resourceBookmarkedOnly, setResourceBookmarkedOnly] = useState(false);
  const [resourceSearchQuery, setResourceSearchQuery] = useState('');

  // Phase 4: Quizzes & Tasks
  const [quizzes, setQuizzes] = useState([]);
  const [quizzesLoading, setQuizzesLoading] = useState(false);
  const [liveLeaderboardEvent, setLiveLeaderboardEvent] = useState(null);

  const [tasks, setTasks] = useState([]);
  const [taskSummary, setTaskSummary] = useState({
    total: 0,
    pending: 0,
    inProgress: 0,
    completed: 0,
    overdue: 0,
    myDueSoon: 0
  });
  const [tasksLoading, setTasksLoading] = useState(false);
  const [taskStatusFilter, setTaskStatusFilter] = useState('all');
  const [taskMineOnly, setTaskMineOnly] = useState(false);
  const [taskSearchQuery, setTaskSearchQuery] = useState('');

  // Phase 5: Dashboard, Profile, Settings, Notifications, Room Admin, Right Sidebar
  const [mainView, setMainView] = useState('room'); // 'room' | 'dashboard'
  const [dashboardData, setDashboardData] = useState(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileModalTab, setProfileModalTab] = useState('profile');
  const [roomSettingsOpen, setRoomSettingsOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(false);

  const pomoSoundRef = useRef(pomoSoundEnabled);
  pomoSoundRef.current = pomoSoundEnabled;

  // Refs
  const pendingInviteRef = useRef(new URLSearchParams(location.search).get('join') || '');
  const socketRef = useRef(null);
  const copyTimerRef = useRef(null);
  const toastTimerRef = useRef(null);
  const highlightTimerRef = useRef(null);
  const typingStopTimerRef = useRef(null);
  const lastTypingEmitRef = useRef(0);
  const lastMessageIdRef = useRef(0);
  const scrollPreserveRef = useRef(null);
  const dragCounterRef = useRef(0);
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
  const pinsWrapRef = useRef(null);
  const authDialogRef = useRef(null);
  const authNameRef = useRef(null);
  const authEmailRef = useRef(null);
  const createDialogRef = useRef(null);
  const createRoomInputRef = useRef(null);
  const deleteDialogRef = useRef(null);
  const viewerDialogRef = useRef(null);
  const pdfDialogRef = useRef(null);
  const savedDialogRef = useRef(null);

  const activeRoom = rooms.find(item => item.slug === room) || null;
  const canModerate = activeRoom?.isOwner || activeRoom?.role === 'moderator';
  const onlineCount = useMemo(() => members.filter(m => m.online).length, [members]);

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query.toLowerCase();
    return members
      .filter(m => m.id !== currentUser?.id && m.name.toLowerCase().includes(q))
      .slice(0, 6);
  }, [currentUser?.id, members, mentionMatch]);

  const showToast = useCallback(text => {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('csr_theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!membersOpen && !pinsOpen) return undefined;
    const onPointerDown = event => {
      if (membersOpen && membersWrapRef.current && !membersWrapRef.current.contains(event.target)) {
        setMembersOpen(false);
      }
      if (pinsOpen && pinsWrapRef.current && !pinsWrapRef.current.contains(event.target)) {
        setPinsOpen(false);
      }
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        setMembersOpen(false);
        setPinsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [membersOpen, pinsOpen]);

  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  const resizeComposer = useCallback(() => {
    const el = messageInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, []);

  useEffect(() => {
    resizeComposer();
  }, [messageText, resizeComposer]);

  // Debounced in-room search
  useEffect(() => {
    if (!searchOpen || !room) {
      setSearchResults([]);
      setSearching(false);
      return undefined;
    }
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearching(false);
      return undefined;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(
          `/messages/search?room=${encodeURIComponent(room)}&q=${encodeURIComponent(q)}`
        );
        if (res.ok && roomRef.current === room) {
          const data = await res.json();
          setSearchResults(Array.isArray(data.results) ? data.results : []);
        }
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [room, searchOpen, searchQuery]);

  const clearPendingAttachment = useCallback(() => {
    setPendingAttachment(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const scrollToBottom = useCallback((smooth = false) => {
    requestAnimationFrame(() => {
      if (feedRef.current) {
        feedRef.current.scrollTo({
          top: feedRef.current.scrollHeight,
          behavior: smooth ? 'smooth' : 'auto'
        });
        setShowJumpLatest(false);
        setUnseenScrolledCount(0);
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
    setPinnedMessages([]);
    setRoomLoading(false);
    setHasMoreHistory(false);
    setMembers([]);
    setMembersOpen(false);
    setPinsOpen(false);
    setSearchOpen(false);
    setSavedOpen(false);
    setSidebarOpen(false);
    setTypingUsers([]);
    setNoRoomsNotice('');
    setReplyTarget(null);
    lastMessageIdRef.current = 0;
    setConnected(false);
    sessionStorage.removeItem('room');
    try {
      localStorage.removeItem('csr_has_session');
    } catch {}
    setStatus({ visible: false, state: 'connecting', text: 'Connecting' });
    clearPendingAttachment();
    setAuthPassword('');
    setAuthError('');
    setAuthChecked(true);
    setAuthOpen(true);
  }, [clearPendingAttachment, disconnectSocket]);

  const showNoRoomsState = useCallback(
    (noticeText = 'You have no study rooms yet.') => {
      setRoom('');
      setMessages([]);
      setPinnedMessages([]);
      setRoomLoading(false);
      setHasMoreHistory(false);
      setMembers([]);
      setTypingUsers([]);
      setReplyTarget(null);
      lastMessageIdRef.current = 0;
      sessionStorage.removeItem('room');
      clearPendingAttachment();
      setNoRoomsNotice(noticeText);
    },
    [clearPendingAttachment]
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
          if (incoming.length) scrollToBottom(false);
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
          scrollToBottom(false);
        }
        if (Array.isArray(res.members)) setMembers(res.members);
        if (Array.isArray(res.pinnedMessages)) setPinnedMessages(res.pinnedMessages);
        if (res.pomodoro?.state) {
          setPomodoroState(res.pomodoro.state);
          setClockOffsetMs((res.pomodoro.state.serverTime || Date.now()) - Date.now());
          setPomodoroHistory(res.pomodoro.history || []);
          if (res.pomodoro.todayStats) setTodayStudyStats(res.pomodoro.todayStats);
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
      transports: ['websocket', 'polling'],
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
        const nearBottom = !feed || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160;
        setMessages(prev => mergeMessages(prev, [{ ...msg, deliveryState: 'sent' }]));
        if (msg.id) {
          lastMessageIdRef.current = Math.max(lastMessageIdRef.current, msg.id);
          if (msg.userId !== currentUserRef.current?.id) {
            markRoomAsRead(msg.room, msg.id);
          }
        }
        if (nearBottom) {
          scrollToBottom(true);
        } else if (msg.userId !== currentUserRef.current?.id) {
          setUnseenScrolledCount(c => c + 1);
        }
      } else if (msg.userId !== currentUserRef.current?.id) {
        setRooms(prev =>
          prev.map(r => (r.slug === msg.room ? { ...r, unreadCount: (r.unreadCount || 0) + 1 } : r))
        );
      }
    });

    sock.on('message:updated', updated => {
      if (!updated?.id || updated.room !== roomRef.current) return;
      setMessages(prev =>
        prev.map(m => (m.id === updated.id ? { ...updated, bookmarked: m.bookmarked, deliveryState: 'sent' } : m))
      );
      setPinnedMessages(prev =>
        prev.map(m => (m.id === updated.id ? { ...updated, bookmarked: m.bookmarked } : m))
      );
    });

    sock.on('message:deleted', payload => {
      if (!payload?.id || payload.room !== roomRef.current) return;
      setMessages(prev =>
        prev.map(m =>
          m.id === payload.id
            ? {
                ...m,
                deletedAt: payload.deletedAt,
                body: '',
                image: null,
                attachment: null,
                pinnedAt: null,
                reactions: []
              }
            : m
        )
      );
      setPinnedMessages(prev => prev.filter(m => m.id !== payload.id));
    });

    sock.on('message:reactions', payload => {
      if (!payload?.id || payload.room !== roomRef.current) return;
      setMessages(prev =>
        prev.map(m => (m.id === payload.id ? { ...m, reactions: payload.reactions || [] } : m))
      );
    });

    sock.on('message:pinned', payload => {
      if (!payload?.id || payload.room !== roomRef.current) return;
      setMessages(prev =>
        prev.map(m =>
          m.id === payload.id ? { ...m, pinnedAt: payload.pinnedAt, pinnedBy: payload.pinnedBy } : m
        )
      );
      apiFetch(`/messages/pinned?room=${encodeURIComponent(payload.room)}`)
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (data?.pinned && roomRef.current === payload.room) {
            setPinnedMessages(data.pinned);
          }
        })
        .catch(() => {});
    });

    sock.on('notification:mention', payload => {
      setUnreadNotifications(c => c + 1);
      if (payload?.fromName) {
        showToast(`${payload.fromName} mentioned you in #${payload.room}`);
      }
    });

    sock.on('room:updated', updated => {
      if (!updated?.slug) return;
      setRooms(prev =>
        prev.map(r =>
          r.slug === updated.slug
            ? {
                ...r,
                name: updated.name ?? r.name,
                description: updated.description ?? r.description,
                icon: updated.icon ?? r.icon,
                inviteCode: updated.inviteCode ?? r.inviteCode
              }
            : r
        )
      );
    });

    sock.on('room:removed', payload => {
      const removedSlug = payload?.slug;
      if (!removedSlug) return;
      showToast(`You were removed from #${removedSlug}`);
      setRooms(prev => {
        const remaining = prev.filter(r => r.slug !== removedSlug);
        if (roomRef.current === removedSlug) {
          if (remaining.length) openRoomRef.current(remaining[0].slug, remaining);
          else showNoRoomsState('You were removed from this room.');
        }
        return remaining;
      });
    });

    sock.on('pomodoro:state', state => {
      if (!state || state.room !== roomRef.current) return;
      setPomodoroState(state);
      if (state.serverTime) setClockOffsetMs(state.serverTime - Date.now());
    });

    sock.on('pomodoro:completed', payload => {
      if (!payload || payload.room !== roomRef.current) return;
      if (pomoSoundRef.current) playCompletionChime();
      showToast('Pomodoro session completed!');
      apiFetch(`/pomodoro?room=${encodeURIComponent(payload.room)}`)
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (data && roomRef.current === payload.room) {
            if (data.state) setPomodoroState(data.state);
            if (Array.isArray(data.history)) setPomodoroHistory(data.history);
            if (data.todayStats) setTodayStudyStats(data.todayStats);
          }
        })
        .catch(() => {});
    });

    sock.on('doubt:new', doubt => {
      if (!doubt || doubt.room !== roomRef.current) return;
      setDoubts(prev => (prev.some(d => d.id === doubt.id) ? prev : [doubt, ...prev]));
      setMessages(prev =>
        prev.map(m => (m.id === doubt.id ? { ...m, isDoubt: true, doubtStatus: doubt.doubtStatus } : m))
      );
    });

    sock.on('doubt:answer', payload => {
      if (!payload?.answer) return;
      setDoubts(prev =>
        prev.map(d => {
          if (d.id !== payload.answer.questionId) return d;
          const exists = d.answers.some(a => a.id === payload.answer.id);
          return {
            ...d,
            doubtStatus: payload.doubtStatus || d.doubtStatus,
            answers: exists ? d.answers : [...d.answers, payload.answer]
          };
        })
      );
    });

    sock.on('doubt:upvote', payload => {
      if (!payload?.answerId) return;
      setDoubts(prev =>
        prev.map(d =>
          d.id !== payload.questionId
            ? d
            : {
                ...d,
                answers: d.answers.map(a =>
                  a.id === payload.answerId
                    ? { ...a, upvotesCount: payload.upvotesCount, upvoterIds: payload.upvoterIds }
                    : a
                )
              }
        )
      );
    });

    sock.on('doubt:accepted', payload => {
      if (!payload?.questionId) return;
      setDoubts(prev =>
        prev.map(d =>
          d.id === payload.questionId
            ? { ...d, acceptedAnswerId: payload.acceptedAnswerId, doubtStatus: payload.doubtStatus }
            : d
        )
      );
    });

    sock.on('resource:new', resource => {
      if (!resource || resource.room !== roomRef.current) return;
      setResources(prev => (prev.some(r => r.id === resource.id) ? prev : [resource, ...prev]));
    });

    sock.on('resource:deleted', payload => {
      if (!payload?.id || payload.room !== roomRef.current) return;
      setResources(prev => prev.filter(r => r.id !== payload.id));
    });

    sock.on('quiz:new', quiz => {
      if (!quiz || quiz.room !== roomRef.current) return;
      setQuizzes(prev => (prev.some(q => q.id === quiz.id) ? prev : [quiz, ...prev]));
    });

    sock.on('quiz:status', payload => {
      if (!payload?.id || payload.room !== roomRef.current) return;
      setQuizzes(prev => prev.map(q => (q.id === payload.id ? { ...q, status: payload.status } : q)));
    });

    sock.on('quiz:deleted', payload => {
      if (!payload?.id || payload.room !== roomRef.current) return;
      setQuizzes(prev => prev.filter(q => q.id !== payload.id));
    });

    sock.on('quiz:leaderboard', payload => {
      if (!payload?.quizId || payload.room !== roomRef.current) return;
      setLiveLeaderboardEvent(payload);
    });

    sock.on('task:new', task => {
      if (!task || task.room !== roomRef.current) return;
      setTasks(prev => (prev.some(t => t.id === task.id) ? prev : [task, ...prev]));
    });

    sock.on('task:updated', task => {
      if (!task || task.room !== roomRef.current) return;
      setTasks(prev => prev.map(t => (t.id === task.id ? task : t)));
    });

    sock.on('task:deleted', payload => {
      if (!payload?.id || payload.room !== roomRef.current) return;
      setTasks(prev => prev.filter(t => t.id !== payload.id));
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
  }, [handleUnauthorized, markRoomAsRead, scrollToBottom, showNoRoomsState, showToast, syncActiveRoom]);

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
      setMainView('room');
      setNoRoomsNotice('');
      setRoom(nextSlug);
      roomRef.current = nextSlug;
      sessionStorage.setItem('room', nextSlug);
      setCopiedLink(false);
      setMembers([]);
      setMembersOpen(false);
      setPinsOpen(false);
      setSearchOpen(false);
      setSearchQuery('');
      setSearchResults([]);
      setSidebarOpen(false);
      setTypingUsers([]);
      setMessages([]);
      setPinnedMessages([]);
      setActiveTab('chat');
      setPomodoroState(null);
      setPomodoroHistory([]);
      setDoubts([]);
      setResources([]);
      setQuizzes([]);
      setTasks([]);
      setRoomLoading(true);
      setHasMoreHistory(false);
      setShowJumpLatest(false);
      setUnseenScrolledCount(0);
      setReplyTarget(null);
      setMessageText('');
      setMentionMatch(null);
      setComposeError('');
      clearPendingAttachment();

      const sock = connectSocket();
      if (sock.connected) {
        syncActiveRoom(nextSlug, 0);
      }
    },
    [clearPendingAttachment, connectSocket, showNoRoomsState, syncActiveRoom]
  );

  const openRoomRef = useRef(openRoom);
  openRoomRef.current = openRoom;

  const startAuthenticatedApp = useCallback(
    async (user, preloadedRooms = null) => {
      setCurrentUser(user);
      currentUserRef.current = user;
      try {
        localStorage.setItem('csr_has_session', '1');
      } catch {}

      let joinError = '';
      let targetRoom = sessionStorage.getItem('room') || '';
      let fetchedRooms = Array.isArray(preloadedRooms) ? preloadedRooms : null;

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
          fetchedRooms = null;
        } catch (err) {
          joinError = err?.message || 'Could not join this room.';
        }
      }

      if (!fetchedRooms) {
        fetchedRooms = [];
        try {
          const response = await apiFetch('/rooms');
          if (response.status === 401) {
            handleUnauthorized();
            return;
          }
          if (response.ok) {
            fetchedRooms = await response.json();
          }
        } catch {}
      }
      setRooms(fetchedRooms);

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
    if (document.getElementById('csr-google-fonts')) return;
    const link = document.createElement('link');
    link.id = 'csr-google-fonts';
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600;700&family=Newsreader:opsz,wght@6..72,400;6..72,500&display=swap';
    document.head.appendChild(link);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await apiFetch('/auth/me?include=rooms');
        if (!active) return;
        if (response.ok) {
          const data = await response.json();
          if (active) setAuthChecked(true);
          await startAuthenticatedApp(data.user, data.rooms);
          return;
        }
        try {
          localStorage.removeItem('csr_has_session');
        } catch {}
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

  useEffect(() => {
    const dialog = pdfDialogRef.current;
    if (!dialog) return;
    if (viewerPdf && !dialog.open) {
      dialog.showModal();
    } else if (!viewerPdf && dialog.open) {
      dialog.close();
    }
  }, [viewerPdf]);

  useEffect(() => {
    const dialog = savedDialogRef.current;
    if (!dialog) return;
    if (savedOpen && !dialog.open) {
      dialog.showModal();
    } else if (!savedOpen && dialog.open) {
      dialog.close();
    }
  }, [savedOpen]);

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
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const farFromBottom = distFromBottom > 160;
    setShowJumpLatest(farFromBottom);
    if (!farFromBottom) setUnseenScrolledCount(0);

    if (el.scrollTop < 80 && !loadingOlder && hasMoreHistory) {
      loadOlderMessages();
    }
  }, [hasMoreHistory, loadOlderMessages, loadingOlder]);

  const jumpToMessage = useCallback(
    targetId => {
      if (!targetId) return;
      const el = document.getElementById(`msg-${targetId}`);
      if (!el) {
        showToast('Message is in earlier history — click "Load earlier messages" first.');
        return;
      }
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMsgId(targetId);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => setHighlightedMsgId(null), 2000);
    },
    [showToast]
  );

  const selectAttachmentFile = useCallback(
    file => {
      if (!file) return;
      setComposeError('');
      const isImage = ALLOWED_IMAGE_TYPES.has(file.type);
      const lowerName = (file.name || '').toLowerCase();
      const extMatch = [...ALLOWED_EXT_FALLBACK].some(ext => lowerName.endsWith(ext));
      const isDoc = ALLOWED_DOC_TYPES.has(file.type) || extMatch;

      if (!isImage && !isDoc) {
        setComposeError('Allowed files: PNG, JPEG, GIF, WebP, PDF, TXT, MD, DOCX, PPTX, XLSX.');
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }

      const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_DOC_BYTES;
      if (file.size > maxBytes) {
        setComposeError(
          isImage ? 'Image must be 3 MB or smaller.' : 'Document must be 10 MB or smaller.'
        );
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        setPendingAttachment({
          dataUrl: reader.result,
          name: file.name || (isImage ? 'Pasted image' : 'Document'),
          mime: file.type,
          size: file.size,
          isImage
        });
        messageInputRef.current?.focus();
      };
      reader.onerror = () => {
        setComposeError('Could not read that file.');
        clearPendingAttachment();
      };
      reader.readAsDataURL(file);
    },
    [clearPendingAttachment]
  );

  const handleDragEnter = event => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dragCounterRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = event => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
  };

  const handleDragLeave = event => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setDragActive(false);
  };

  const handleDrop = event => {
    event.preventDefault();
    dragCounterRef.current = 0;
    setDragActive(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) selectAttachmentFile(file);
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
    setAuthOpen(false);
    setAuthMode('login');
    setAuthName('');
    setAuthEmail('');
    setAuthPassword('');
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
    async ({ targetRoom, body, attachment, attachmentName, clientMsgId, replyToId }) => {
      const sock = socketRef.current;
      if (sock && sock.connected) {
        return new Promise(resolve => {
          sock.timeout(15000).emit(
            'message:send',
            { room: targetRoom, body, attachment, attachmentName, clientMsgId, replyToId },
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
        body: JSON.stringify({ body, attachment, attachmentName, clientMsgId, replyToId })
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

  const updateMentionDetector = (value, cursorPos) => {
    const beforeCursor = value.slice(0, cursorPos);
    const match = beforeCursor.match(/(?:^|\s)@([A-Za-z0-9_.-]{0,32})$/);
    if (match) {
      const atPos = beforeCursor.lastIndexOf('@');
      setMentionMatch({ start: atPos, end: cursorPos, query: match[1] });
      setMentionIndex(0);
    } else {
      setMentionMatch(null);
    }
  };

  const applyMention = member => {
    if (!mentionMatch || !member) return;
    const before = messageText.slice(0, mentionMatch.start);
    const after = messageText.slice(mentionMatch.end);
    const nextText = `${before}@${member.name} ${after}`;
    setMessageText(nextText);
    setMentionMatch(null);
    requestAnimationFrame(() => {
      const el = messageInputRef.current;
      if (el) {
        const pos = before.length + member.name.length + 2;
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  };

  const handleMessageInputChange = e => {
    const val = e.target.value;
    setMessageText(val);
    updateMentionDetector(val, e.target.selectionStart ?? val.length);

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
    if ((!body && !pendingAttachment) || sending || !room) return;

    const clientMsgId = createUuid();
    const targetRoom = room;
    const attToSend = pendingAttachment;
    const replyToId = replyTarget?.id || null;

    const optimistic = {
      id: null,
      clientMsgId,
      room: targetRoom,
      userId: currentUser.id,
      author: currentUser.name,
      avatarUrl: currentUser.avatarUrl,
      body,
      image: attToSend?.isImage ? attToSend.dataUrl : null,
      attachment: attToSend
        ? { url: attToSend.dataUrl, name: attToSend.name, mime: attToSend.mime, size: attToSend.size }
        : null,
      replyToId,
      replyTo: replyTarget
        ? { id: replyTarget.id, author: replyTarget.author, body: replyTarget.body, attachment: replyTarget.attachment }
        : null,
      reactions: [],
      bookmarked: false,
      time: Date.now(),
      deliveryState: 'sending'
    };

    setSending(true);
    setComposeError('');
    setMessageText('');
    setReplyTarget(null);
    setMentionMatch(null);
    clearPendingAttachment();
    if (typingStopTimerRef.current) {
      clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    socketRef.current?.emit('typing:stop', { room: targetRoom });

    setMessages(prev => [...prev, optimistic]);
    scrollToBottom(true);

    const result = await sendMessagePayload({
      targetRoom,
      body,
      attachment: attToSend?.dataUrl || null,
      attachmentName: attToSend?.name || '',
      clientMsgId,
      replyToId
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
    if (mentionCandidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIndex(i => (i + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex(i => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        applyMention(mentionCandidates[mentionIndex] || mentionCandidates[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionMatch(null);
        return;
      }
    }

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
      attachment: failedMsg.attachment?.url || failedMsg.image || null,
      attachmentName: failedMsg.attachment?.name || '',
      clientMsgId: failedMsg.clientMsgId,
      replyToId: failedMsg.replyToId || null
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

  const handleEditMessage = async (messageId, nextBody) => {
    const res = await apiFetch(
      `/messages?room=${encodeURIComponent(room)}&id=${encodeURIComponent(messageId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: nextBody })
      }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not edit message.');
      return false;
    }
    const updated = await res.json();
    setMessages(prev =>
      prev.map(m => (m.id === updated.id ? { ...updated, bookmarked: m.bookmarked, deliveryState: 'sent' } : m))
    );
    return true;
  };

  const handleDeleteMessage = async messageId => {
    const res = await apiFetch(
      `/messages?room=${encodeURIComponent(room)}&id=${encodeURIComponent(messageId)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not delete message.');
      return;
    }
    showToast('Message deleted');
  };

  const handleReactMessage = async (messageId, emoji) => {
    const sock = socketRef.current;
    if (sock?.connected) {
      sock.emit('message:react', { room, messageId, emoji }, res => {
        if (!res?.ok) showToast(res?.error || 'Could not react.');
      });
      return;
    }
    const res = await apiFetch(
      `/messages/react?room=${encodeURIComponent(room)}&id=${encodeURIComponent(messageId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji })
      }
    );
    if (!res.ok) showToast((await res.text()) || 'Could not react.');
  };

  const handlePinMessage = async messageId => {
    const res = await apiFetch(
      `/messages/pin?room=${encodeURIComponent(room)}&id=${encodeURIComponent(messageId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not update pin.');
      return;
    }
    const data = await res.json();
    showToast(data.pinnedAt ? 'Message pinned' : 'Message unpinned');
  };

  const handleBookmarkMessage = async messageId => {
    const res = await apiFetch(
      `/messages/bookmark?room=${encodeURIComponent(room)}&id=${encodeURIComponent(messageId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not update bookmark.');
      return;
    }
    const data = await res.json();
    setMessages(prev => prev.map(m => (m.id === messageId ? { ...m, bookmarked: data.bookmarked } : m)));
    showToast(data.bookmarked ? 'Message bookmarked' : 'Bookmark removed');
  };

  const handleCopyMessage = async text => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied to clipboard');
    } catch {
      showToast('Could not copy message');
    }
  };

  const openSavedBookmarks = async () => {
    setSidebarOpen(false);
    setSavedOpen(true);
    setLoadingSaved(true);
    try {
      const res = await apiFetch('/bookmarks');
      if (res.ok) {
        const data = await res.json();
        setSavedBookmarks(Array.isArray(data.bookmarks) ? data.bookmarks : []);
      }
    } finally {
      setLoadingSaved(false);
    }
  };

  // Phase 3: Live Pomodoro Tab Badge
  useEffect(() => {
    if (pomodoroState?.status !== 'running') {
      setPomoBadgeTick('');
      return undefined;
    }
    const update = () => {
      setPomoBadgeTick(formatMmSs(computeLiveRemaining(pomodoroState, clockOffsetMs)));
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [pomodoroState, clockOffsetMs]);

  const refreshPomodoroStats = useCallback(async () => {
    if (!room) return;
    const res = await apiFetch(`/pomodoro?room=${encodeURIComponent(room)}`).catch(() => null);
    if (res?.ok && roomRef.current === room) {
      const data = await res.json();
      if (data.state) {
        setPomodoroState(data.state);
        setClockOffsetMs((data.state.serverTime || Date.now()) - Date.now());
      }
      if (Array.isArray(data.history)) setPomodoroHistory(data.history);
      if (data.todayStats) setTodayStudyStats(data.todayStats);
    }
  }, [room]);

  const handlePomodoroAction = async payload => {
    if (!room) return;
    const sock = socketRef.current;
    if (sock?.connected) {
      await new Promise(resolve => {
        sock.emit('pomodoro:action', { room, ...payload }, res => {
          if (!res?.ok) showToast(res?.error || 'Could not update timer.');
          resolve();
        });
      });
      return;
    }
    const res = await apiFetch(`/pomodoro?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      const data = await res.json();
      if (data.state) setPomodoroState(data.state);
    }
  };

  const togglePomoSound = () => {
    setPomoSoundEnabled(prev => {
      const next = !prev;
      localStorage.setItem('csr_pomo_sound', next ? '1' : '0');
      return next;
    });
  };

  // Fetch Doubts when Doubts tab or filters change
  useEffect(() => {
    if (!room || activeTab !== 'doubts') return undefined;
    let active = true;
    setDoubtsLoading(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          room,
          status: doubtStatusFilter,
          q: doubtSearchQuery.trim()
        });
        const res = await apiFetch(`/doubts?${params.toString()}`);
        if (active && res.ok) {
          const data = await res.json();
          setDoubts(Array.isArray(data.doubts) ? data.doubts : []);
        }
      } catch {
        if (active) showToast('Connection issue loading doubts. Retrying on next action.');
      } finally {
        if (active) setDoubtsLoading(false);
      }
    }, doubtSearchQuery ? 250 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [room, activeTab, doubtStatusFilter, doubtSearchQuery]);

  // Fetch Resources when Resources tab or filters change
  useEffect(() => {
    if (!room || activeTab !== 'resources') return undefined;
    let active = true;
    setResourcesLoading(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          room,
          category: resourceCategory,
          q: resourceSearchQuery.trim(),
          bookmarked: resourceBookmarkedOnly ? '1' : '0'
        });
        const res = await apiFetch(`/resources?${params.toString()}`);
        if (active && res.ok) {
          const data = await res.json();
          setResources(Array.isArray(data.resources) ? data.resources : []);
        }
      } catch {
        if (active) showToast('Connection issue loading resources.');
      } finally {
        if (active) setResourcesLoading(false);
      }
    }, resourceSearchQuery ? 250 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [room, activeTab, resourceCategory, resourceBookmarkedOnly, resourceSearchQuery]);

  const handleAskDoubt = async body => {
    const res = await apiFetch(`/doubts?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, clientMsgId: createUuid() })
    });
    if (!res.ok) {
      showToast((await res.text()) || 'Could not post doubt.');
      return false;
    }
    showToast('Doubt posted');
    return true;
  };

  const handleMarkMessageAsDoubt = async messageId => {
    const res = await apiFetch(
      `/doubts/convert?room=${encodeURIComponent(room)}&id=${encodeURIComponent(messageId)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not mark as doubt.');
      return;
    }
    setMessages(prev =>
      prev.map(m => (m.id === messageId ? { ...m, isDoubt: true, doubtStatus: 'unanswered' } : m))
    );
    showToast('Added to Doubts tab');
  };

  const handlePostDoubtAnswer = async (questionId, body) => {
    const res = await apiFetch(
      `/doubts/answer?room=${encodeURIComponent(room)}&id=${encodeURIComponent(questionId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body })
      }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not post answer.');
      return false;
    }
    return true;
  };

  const handleToggleDoubtUpvote = async answerId => {
    const res = await apiFetch(
      `/doubts/upvote?room=${encodeURIComponent(room)}&answerId=${encodeURIComponent(answerId)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
    );
    if (!res.ok) showToast((await res.text()) || 'Could not upvote.');
  };

  const handleAcceptDoubtAnswer = async (questionId, answerId) => {
    const res = await apiFetch(
      `/doubts/accept?room=${encodeURIComponent(room)}&id=${encodeURIComponent(questionId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answerId })
      }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Not authorized to accept answer.');
      return;
    }
    const data = await res.json();
    showToast(data.acceptedAnswerId ? 'Marked as accepted answer' : 'Accepted answer cleared');
  };

  const handleCreateResource = async payload => {
    const res = await apiFetch(`/resources?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      return { error: (await res.text()) || 'Could not save resource.' };
    }
    showToast('Resource added to library');
    return { ok: true };
  };

  const handleToggleResourceBookmark = async resourceId => {
    const res = await apiFetch(
      `/resources/bookmark?room=${encodeURIComponent(room)}&id=${encodeURIComponent(resourceId)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
    );
    if (!res.ok) return;
    const data = await res.json();
    setResources(prev =>
      prev.map(r => (r.id === resourceId ? { ...r, bookmarked: data.bookmarked } : r))
    );
  };

  const handleDeleteResource = async resourceId => {
    const res = await apiFetch(
      `/resources?room=${encodeURIComponent(room)}&id=${encodeURIComponent(resourceId)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not delete resource.');
      return;
    }
    showToast('Resource deleted');
  };

  // Phase 4: Quizzes & Tasks Fetch & Handlers
  useEffect(() => {
    if (!room || activeTab !== 'quizzes') return undefined;
    let active = true;
    setQuizzesLoading(true);
    apiFetch(`/quizzes?room=${encodeURIComponent(room)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (active && data?.quizzes) setQuizzes(data.quizzes);
      })
      .catch(() => {
        if (active) showToast('Connection issue loading quizzes.');
      })
      .finally(() => {
        if (active) setQuizzesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [room, activeTab]);

  const fetchTasks = useCallback(async () => {
    if (!room) return;
    const params = new URLSearchParams({
      room,
      status: taskStatusFilter,
      mine: taskMineOnly ? '1' : '0',
      q: taskSearchQuery.trim()
    });
    try {
      const res = await apiFetch(`/tasks?${params.toString()}`);
      if (res.ok && roomRef.current === room) {
        const data = await res.json();
        setTasks(Array.isArray(data.tasks) ? data.tasks : []);
        if (data.summary) setTaskSummary(data.summary);
      }
    } catch {
      showToast('Connection issue loading tasks.');
    }
  }, [room, taskStatusFilter, taskMineOnly, taskSearchQuery]);

  useEffect(() => {
    if (!room || activeTab !== 'tasks') return undefined;
    let active = true;
    setTasksLoading(true);
    const timer = setTimeout(() => {
      fetchTasks().finally(() => {
        if (active) setTasksLoading(false);
      });
    }, taskSearchQuery ? 250 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [room, activeTab, fetchTasks, taskSearchQuery]);

  const handleCreateQuiz = async payload => {
    const res = await apiFetch(`/quizzes?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not create quiz.' };
    showToast('Live quiz published');
    return { ok: true };
  };

  const handleStartQuiz = async quizId => {
    const res = await apiFetch(
      `/quizzes/play?room=${encodeURIComponent(room)}&id=${encodeURIComponent(quizId)}&start=1`
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not load quiz.');
      return null;
    }
    return res.json();
  };

  const handleSubmitQuiz = async (quizId, answers) => {
    const res = await apiFetch(
      `/quizzes/submit?room=${encodeURIComponent(room)}&id=${encodeURIComponent(quizId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers })
      }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not submit quiz.');
      return null;
    }
    const data = await res.json();
    const listRes = await apiFetch(`/quizzes?room=${encodeURIComponent(room)}`).catch(() => null);
    if (listRes?.ok) {
      const listData = await listRes.json();
      if (listData?.quizzes) setQuizzes(listData.quizzes);
    }
    return data;
  };

  const handleViewQuizResults = async quizId => {
    const res = await apiFetch(
      `/quizzes/results?room=${encodeURIComponent(room)}&id=${encodeURIComponent(quizId)}`
    );
    if (!res.ok) return null;
    return res.json();
  };

  const handleToggleQuizStatus = async (quizId, status) => {
    const res = await apiFetch(
      `/quizzes/status?room=${encodeURIComponent(room)}&id=${encodeURIComponent(quizId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      }
    );
    if (!res.ok) showToast((await res.text()) || 'Could not update quiz.');
  };

  const handleDeleteQuiz = async quizId => {
    const res = await apiFetch(
      `/quizzes?room=${encodeURIComponent(room)}&id=${encodeURIComponent(quizId)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) showToast((await res.text()) || 'Could not delete quiz.');
    else showToast('Quiz deleted');
  };

  const handleCreateTask = async payload => {
    const res = await apiFetch(`/tasks?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not create task.' };
    await fetchTasks();
    showToast('Task created');
    return { ok: true };
  };

  const handleUpdateTask = async (taskId, payload) => {
    const res = await apiFetch(
      `/tasks?room=${encodeURIComponent(room)}&id=${encodeURIComponent(taskId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not update task.');
      return;
    }
    await fetchTasks();
  };

  const handleDeleteTask = async taskId => {
    const res = await apiFetch(
      `/tasks?room=${encodeURIComponent(room)}&id=${encodeURIComponent(taskId)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) {
      showToast((await res.text()) || 'Could not delete task.');
      return;
    }
    await fetchTasks();
    showToast('Task deleted');
  };

  // Phase 5: Dashboard, Profile, Notifications & Room Admin handlers
  const loadDashboardData = useCallback(async () => {
    setDashboardLoading(true);
    try {
      const res = await apiFetch('/dashboard');
      if (res.ok) setDashboardData(await res.json());
    } catch {
      showToast('Could not refresh dashboard right now.');
    } finally {
      setDashboardLoading(false);
    }
  }, []);

  const openDashboardView = () => {
    setSidebarOpen(false);
    setMainView('dashboard');
    loadDashboardData();
  };

  useEffect(() => {
    if (!currentUser) return;
    apiFetch('/notifications')
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data) {
          setNotifications(data.notifications || []);
          setUnreadNotifications(data.unreadCount || 0);
        }
      })
      .catch(() => {});
  }, [currentUser]);

  const openNotificationsModal = async () => {
    setSidebarOpen(false);
    setNotificationsOpen(true);
    setNotificationsLoading(true);
    try {
      const res = await apiFetch('/notifications');
      if (res.ok) {
        const data = await res.json();
        setNotifications(data.notifications || []);
        setUnreadNotifications(data.unreadCount || 0);
      }
    } finally {
      setNotificationsLoading(false);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    const res = await apiFetch('/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    if (res.ok) {
      setNotifications(prev => prev.map(n => ({ ...n, readAt: n.readAt || Date.now() })));
      setUnreadNotifications(0);
    }
  };

  const handleSaveProfile = async payload => {
    const res = await apiFetch('/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not update profile.' };
    const data = await res.json();
    if (data.user) {
      setCurrentUser(data.user);
      setDashboardData(prev =>
        prev
          ? {
              ...prev,
              stats: {
                ...prev.stats,
                dailyGoalMinutes: data.user.dailyGoalMinutes
              }
            }
          : prev
      );
      if (mainView === 'dashboard') await loadDashboardData();
    }
    showToast('Profile updated');
    return { ok: true };
  };

  const handleUploadAvatar = async imageDataUrl => {
    const res = await apiFetch('/profile/avatar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: imageDataUrl })
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not update avatar.' };
    const data = await res.json();
    if (data.user) setCurrentUser(data.user);
    return { ok: true };
  };

  const handleChangePassword = async (currentPassword, newPassword) => {
    const res = await apiFetch('/profile/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not update password.' };
    showToast('Password updated');
    return { ok: true };
  };

  const handleUpdateRoomSettings = async payload => {
    const res = await apiFetch(`/rooms/settings?room=${encodeURIComponent(room)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not update room.' };
    const data = await res.json();
    if (data.room) {
      setRooms(prev => prev.map(r => (r.slug === room ? { ...r, ...data.room } : r)));
    }
    return { ok: true };
  };

  const handleUpdateMemberRole = async (userId, nextRole) => {
    const res = await apiFetch(`/rooms/members/role?room=${encodeURIComponent(room)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, role: nextRole })
    });
    if (!res.ok) {
      showToast((await res.text()) || 'Could not update role.');
      return;
    }
    setMembers(prev => prev.map(m => (m.id === userId ? { ...m, role: nextRole } : m)));
    showToast(`Member role updated to ${nextRole}`);
  };

  const handleRemoveRoomMember = async userId => {
    const res = await apiFetch(`/rooms/members/remove?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId })
    });
    if (!res.ok) {
      showToast((await res.text()) || 'Could not remove member.');
      return;
    }
    setMembers(prev => prev.filter(m => m.id !== userId));
    showToast('Member removed from room');
  };

  const handleRegenerateInvite = async () => {
    const res = await apiFetch(`/rooms/invite/regenerate?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not regenerate invite.' };
    const data = await res.json();
    setRooms(prev => prev.map(r => (r.slug === room ? { ...r, inviteCode: data.inviteCode } : r)));
    return { ok: true };
  };

  const handleUpdateNotifyPref = async notifyPref => {
    const res = await apiFetch(`/rooms/preferences?room=${encodeURIComponent(room)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notifyPref })
    });
    if (!res.ok) return { error: (await res.text()) || 'Could not update preference.' };
    setRooms(prev => prev.map(r => (r.slug === room ? { ...r, notifyPref } : r)));
    return { ok: true };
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
                <span className="brand-text">Campus Study Room</span>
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
              <button
                type="button"
                className="identity-chip"
                aria-label={`Edit profile for ${currentUser.name}`}
                title="Edit student profile"
                onClick={() => {
                  setProfileModalTab('profile');
                  setProfileModalOpen(true);
                }}
              >
                <Avatar name={currentUser.name} avatarUrl={currentUser.avatarUrl} size="sm" />
                <span id="identity">{currentUser.name}</span>
              </button>
              <motion.button
                id="logout-btn"
                type="button"
                className="secondary btn-icon"
                aria-label="Sign out"
                whileTap={{ scale: 0.97 }}
                onClick={handleLogout}
              >
                <LogOut className="icon" aria-hidden="true" />
                <span className="hide-xs">Sign out</span>
              </motion.button>
            </div>
          </header>

          <main className={`workspace-main ${rightSidebarOpen && mainView === 'room' && activeRoom ? 'has-right-sidebar' : ''}`}>
            {sidebarOpen && (
              <div
                className="sidebar-backdrop"
                aria-hidden="true"
                onClick={() => setSidebarOpen(false)}
              />
            )}
            <aside className={`rooms-sidebar ${sidebarOpen ? 'is-open' : ''}`}>
              <div className="sidebar-head">
                <h2>Workspace</h2>
                <button
                  type="button"
                  className="secondary sidebar-close-btn"
                  aria-label="Close rooms sidebar"
                  onClick={() => setSidebarOpen(false)}
                >
                  <X className="icon" aria-hidden="true" />
                </button>
              </div>
              <button
                type="button"
                id="nav-dashboard-btn"
                className={`sidebar-util-btn ${mainView === 'dashboard' ? 'is-active' : ''}`}
                onClick={openDashboardView}
              >
                <LayoutDashboard className="icon" aria-hidden="true" />
                <span>Dashboard</span>
              </button>
              <div className="sidebar-section-label">My study rooms</div>
              <nav id="rooms" aria-label="Study rooms">
                <AnimatePresence initial={false}>
                  {rooms.map(item => {
                    const isCurrent = mainView === 'room' && item.slug === room;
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
                            if (item.slug !== room || mainView !== 'room') openRoom(item.slug);
                            else setSidebarOpen(false);
                          }}
                        >
                          <RoomIcon icon={item.icon} className="icon" />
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
              <div className="sidebar-footer">
                <motion.button
                  id="new-room"
                  type="button"
                  whileTap={{ scale: 0.98 }}
                  onClick={openNewRoomModal}
                >
                  <Plus className="icon" aria-hidden="true" />
                  <span>Create room</span>
                </motion.button>
                <button
                  type="button"
                  id="saved-messages-btn"
                  className="sidebar-util-btn"
                  onClick={openSavedBookmarks}
                >
                  <Bookmark className="icon" aria-hidden="true" />
                  <span>Saved messages</span>
                </button>
                <button
                  type="button"
                  id="notifications-btn"
                  className="sidebar-util-btn"
                  onClick={openNotificationsModal}
                >
                  <Bell className="icon" aria-hidden="true" />
                  <span className="room-label">Notifications</span>
                  {unreadNotifications > 0 && (
                    <span className="unread-badge">{unreadNotifications > 99 ? '99+' : unreadNotifications}</span>
                  )}
                </button>
                <button
                  type="button"
                  id="profile-nav-btn"
                  className="sidebar-util-btn"
                  onClick={() => {
                    setSidebarOpen(false);
                    setProfileModalTab('profile');
                    setProfileModalOpen(true);
                  }}
                >
                  <User className="icon" aria-hidden="true" />
                  <span>User profile</span>
                </button>
                <button
                  type="button"
                  id="settings-nav-btn"
                  className="sidebar-util-btn"
                  onClick={() => {
                    setSidebarOpen(false);
                    setProfileModalTab('settings');
                    setProfileModalOpen(true);
                  }}
                >
                  <Settings className="icon" aria-hidden="true" />
                  <span>Settings</span>
                </button>
              </div>
            </aside>

            {mainView === 'dashboard' ? (
              <section id="dashboard-section" className="dashboard-section-wrap">
                <DashboardPanel
                  user={currentUser}
                  data={dashboardData}
                  loading={dashboardLoading}
                  onRefresh={loadDashboardData}
                  onOpenRoom={(targetSlug, targetTab) => {
                    openRoom(targetSlug);
                    if (targetTab) setActiveTab(targetTab);
                  }}
                  onUpdateDailyGoal={async mins => {
                    const res = await handleSaveProfile({ dailyGoalMinutes: mins });
                    return Boolean(res?.ok);
                  }}
                />
              </section>
            ) : (
            <section
              id="room-section"
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              {dragActive && activeRoom && (
                <div className="drop-overlay">
                  <div className="drop-overlay-card">
                    <Upload className="drop-icon" aria-hidden="true" />
                    <p>Drop image, PDF, or document to share</p>
                  </div>
                </div>
              )}

              <div className="top">
                <div className="top-title-group">
                  {activeRoom && <RoomIcon icon={activeRoom.icon} className="icon title-room-icon" />}
                  <div className="top-title-stack">
                    <h1 id="title">
                      {activeRoom
                        ? activeRoom.name
                        : currentUser && !rooms.length
                          ? 'Your study rooms'
                          : 'Select a room'}
                    </h1>
                    {activeRoom?.description && (
                      <span className="room-subtitle">{activeRoom.description}</span>
                    )}
                  </div>
                  {status.visible && (
                    <span id="status" role="status" data-state={status.state}>
                      <span className="dot" aria-hidden="true" />
                      <span className="status-text">{status.text}</span>
                    </span>
                  )}
                </div>

                <div className="top-meta">
                  {activeRoom && (
                    <button
                      type="button"
                      id="search-toggle-btn"
                      className={`secondary btn-icon header-pill-btn ${searchOpen ? 'is-active' : ''}`}
                      aria-label="Search messages in room"
                      onClick={() => {
                        setSearchOpen(v => !v);
                        setSearchQuery('');
                      }}
                    >
                      <Search className="icon" aria-hidden="true" />
                      <span className="hide-sm">Search</span>
                    </button>
                  )}

                  {activeRoom && (
                    <div className="members-dropdown-wrap" ref={pinsWrapRef}>
                      <button
                        type="button"
                        id="pins-btn"
                        className="secondary btn-icon header-pill-btn"
                        aria-expanded={String(pinsOpen)}
                        onClick={() => {
                          setMembersOpen(false);
                          setPinsOpen(v => !v);
                        }}
                      >
                        <Pin className="icon" aria-hidden="true" />
                        <span>{pinnedMessages.length}</span>
                      </button>
                      {pinsOpen && (
                        <div className="members-popover pins-popover" role="region" aria-label="Pinned messages">
                          <div className="members-popover-head">
                            <span>Pinned messages</span>
                            <span className="members-count">{pinnedMessages.length}</span>
                          </div>
                          {pinnedMessages.length === 0 ? (
                            <p className="popover-empty">No pinned messages yet.</p>
                          ) : (
                            <ul className="pins-list">
                              {pinnedMessages.map(pm => (
                                <li key={pm.id} className="pin-row">
                                  <button
                                    type="button"
                                    className="pin-jump-btn"
                                    onClick={() => {
                                      setPinsOpen(false);
                                      jumpToMessage(pm.id);
                                    }}
                                  >
                                    <span className="pin-author">{pm.author}</span>
                                    <span className="pin-snippet">
                                      {pm.body || pm.attachment?.name || 'Attachment'}
                                    </span>
                                  </button>
                                  {canModerate && (
                                    <button
                                      type="button"
                                      className="msg-action-btn"
                                      title="Unpin"
                                      onClick={() => handlePinMessage(pm.id)}
                                    >
                                      <PinOff className="icon-xs" aria-hidden="true" />
                                    </button>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {activeRoom?.inviteCode && (
                    <motion.button
                      id="copy-link"
                      type="button"
                      className="secondary btn-icon"
                      aria-label="Copy room invite link"
                      whileTap={{ scale: 0.97 }}
                      onClick={handleCopyLink}
                    >
                      {copiedLink ? <Check className="icon" aria-hidden="true" /> : <Copy className="icon" aria-hidden="true" />}
                      <span className="hide-sm">{copiedLink ? 'Copied!' : 'Invite'}</span>
                    </motion.button>
                  )}

                  {activeRoom && (
                    <div className="members-dropdown-wrap" ref={membersWrapRef}>
                      <button
                        type="button"
                        id="joinees"
                        className="secondary"
                        aria-expanded={String(membersOpen)}
                        onClick={() => {
                          setPinsOpen(false);
                          setMembersOpen(v => !v);
                        }}
                      >
                        <Users className="icon" aria-hidden="true" />
                        <span>
                          {onlineCount}/{members.length || activeRoom.memberCount || 1}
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
                    <button
                      type="button"
                      id="room-settings-btn"
                      className="secondary btn-icon header-pill-btn"
                      aria-label="Room settings"
                      title="Room settings"
                      onClick={() => setRoomSettingsOpen(true)}
                    >
                      <Settings className="icon" aria-hidden="true" />
                    </button>
                  )}

                  {activeRoom && (
                    <button
                      type="button"
                      id="right-sidebar-toggle"
                      className={`secondary btn-icon header-pill-btn ${rightSidebarOpen ? 'is-active' : ''}`}
                      aria-label="Toggle study context sidebar"
                      title="Room overview sidebar"
                      onClick={() => setRightSidebarOpen(v => !v)}
                    >
                      <PanelRight className="icon" aria-hidden="true" />
                    </button>
                  )}

                  {activeRoom && (
                    <motion.button
                      id="delete-room"
                      type="button"
                      className="danger-outline btn-icon"
                      aria-label={activeRoom.isOwner ? 'Delete room' : 'Leave room'}
                      whileTap={{ scale: 0.97 }}
                      onClick={() => promptDeleteRoom(activeRoom)}
                    >
                      <Trash2 className="icon" aria-hidden="true" />
                      <span className="hide-xs">{activeRoom.isOwner ? 'Delete' : 'Leave'}</span>
                    </motion.button>
                  )}
                </div>
              </div>

              {activeRoom && (
                <div className="room-tabs-bar" role="tablist" aria-label="Room sections">
                  <button
                    type="button"
                    role="tab"
                    id="tab-room-chat"
                    aria-selected={String(activeTab === 'chat')}
                    className={`room-nav-tab ${activeTab === 'chat' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('chat')}
                  >
                    <MessageSquare className="icon-xs" aria-hidden="true" />
                    <span>Chat</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-room-resources"
                    aria-selected={String(activeTab === 'resources')}
                    className={`room-nav-tab ${activeTab === 'resources' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('resources')}
                  >
                    <FolderOpen className="icon-xs" aria-hidden="true" />
                    <span>Resources</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-room-doubts"
                    aria-selected={String(activeTab === 'doubts')}
                    className={`room-nav-tab ${activeTab === 'doubts' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('doubts')}
                  >
                    <HelpCircle className="icon-xs" aria-hidden="true" />
                    <span>Doubts</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-room-quizzes"
                    aria-selected={String(activeTab === 'quizzes')}
                    className={`room-nav-tab ${activeTab === 'quizzes' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('quizzes')}
                  >
                    <ListChecks className="icon-xs" aria-hidden="true" />
                    <span>Quizzes</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-room-tasks"
                    aria-selected={String(activeTab === 'tasks')}
                    className={`room-nav-tab ${activeTab === 'tasks' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('tasks')}
                  >
                    <CheckSquare className="icon-xs" aria-hidden="true" />
                    <span>Tasks</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-room-focus"
                    aria-selected={String(activeTab === 'focus')}
                    className={`room-nav-tab ${activeTab === 'focus' ? 'is-active' : ''}`}
                    onClick={() => setActiveTab('focus')}
                  >
                    <Timer className="icon-xs" aria-hidden="true" />
                    <span>Focus Room</span>
                    {pomoBadgeTick && <span className="tab-live-timer">{pomoBadgeTick}</span>}
                  </button>
                </div>
              )}

              {activeRoom && activeTab === 'resources' ? (
                <ResourcesPanel
                  currentUser={currentUser}
                  canModerate={canModerate}
                  resources={resources}
                  loading={resourcesLoading}
                  categoryFilter={resourceCategory}
                  bookmarkedOnly={resourceBookmarkedOnly}
                  searchQuery={resourceSearchQuery}
                  onChangeCategory={setResourceCategory}
                  onToggleBookmarkedOnly={setResourceBookmarkedOnly}
                  onChangeSearch={setResourceSearchQuery}
                  onCreateResource={handleCreateResource}
                  onToggleBookmark={handleToggleResourceBookmark}
                  onDeleteResource={handleDeleteResource}
                  onOpenImage={setViewerImage}
                  onOpenPdf={setViewerPdf}
                />
              ) : activeRoom && activeTab === 'doubts' ? (
                <DoubtsPanel
                  room={room}
                  currentUser={currentUser}
                  canModerate={canModerate}
                  members={members}
                  doubts={doubts}
                  loading={doubtsLoading}
                  statusFilter={doubtStatusFilter}
                  searchQuery={doubtSearchQuery}
                  onChangeFilter={setDoubtStatusFilter}
                  onChangeSearch={setDoubtSearchQuery}
                  onAskDoubt={handleAskDoubt}
                  onPostAnswer={handlePostDoubtAnswer}
                  onToggleUpvote={handleToggleDoubtUpvote}
                  onAcceptAnswer={handleAcceptDoubtAnswer}
                />
              ) : activeRoom && activeTab === 'quizzes' ? (
                <QuizzesPanel
                  room={room}
                  currentUser={currentUser}
                  canModerate={canModerate}
                  quizzes={quizzes}
                  loading={quizzesLoading}
                  liveLeaderboardEvent={liveLeaderboardEvent}
                  onCreateQuiz={handleCreateQuiz}
                  onStartQuiz={handleStartQuiz}
                  onSubmitQuiz={handleSubmitQuiz}
                  onViewResults={handleViewQuizResults}
                  onToggleStatus={handleToggleQuizStatus}
                  onDeleteQuiz={handleDeleteQuiz}
                />
              ) : activeRoom && activeTab === 'tasks' ? (
                <TasksPanel
                  currentUser={currentUser}
                  canModerate={canModerate}
                  members={members}
                  tasks={tasks}
                  summary={taskSummary}
                  loading={tasksLoading}
                  statusFilter={taskStatusFilter}
                  mineOnly={taskMineOnly}
                  searchQuery={taskSearchQuery}
                  onChangeFilter={setTaskStatusFilter}
                  onToggleMineOnly={setTaskMineOnly}
                  onChangeSearch={setTaskSearchQuery}
                  onCreateTask={handleCreateTask}
                  onUpdateTask={handleUpdateTask}
                  onDeleteTask={handleDeleteTask}
                />
              ) : activeRoom && activeTab === 'focus' ? (
                <PomodoroPanel
                  pomodoroState={pomodoroState}
                  clockOffsetMs={clockOffsetMs}
                  history={pomodoroHistory}
                  todayStats={todayStudyStats}
                  soundEnabled={pomoSoundEnabled}
                  onToggleSound={togglePomoSound}
                  onAction={handlePomodoroAction}
                  onRefreshStats={refreshPomodoroStats}
                />
              ) : (
                <>
              {searchOpen && activeRoom && (
                <div className="room-search-bar">
                  <div className="room-search-input-wrap">
                    <Search className="icon" aria-hidden="true" />
                    <input
                      type="search"
                      id="room-search-input"
                      placeholder={`Search messages or files in #${activeRoom.name}…`}
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                      autoFocus
                    />
                    <button
                      type="button"
                      className="msg-action-btn"
                      aria-label="Close search"
                      onClick={() => {
                        setSearchOpen(false);
                        setSearchQuery('');
                      }}
                    >
                      <X className="icon" aria-hidden="true" />
                    </button>
                  </div>
                  {searchQuery.trim() && (
                    <div className="search-results-panel">
                      {searching ? (
                        <p className="popover-empty">Searching…</p>
                      ) : searchResults.length === 0 ? (
                        <p className="popover-empty">No matching messages found.</p>
                      ) : (
                        <ul className="search-results-list">
                          {searchResults.map(resMsg => (
                            <li key={resMsg.id}>
                              <button
                                type="button"
                                className="search-result-btn"
                                onClick={() => {
                                  setSearchOpen(false);
                                  jumpToMessage(resMsg.id);
                                }}
                              >
                                <span className="search-res-meta">
                                  <strong>{resMsg.author}</strong>
                                  <span>{formatDateSeparator(resMsg.time)}</span>
                                </span>
                                <span className="search-res-body">
                                  {resMsg.body || resMsg.attachment?.name || 'Attachment'}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="feed-stage">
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
                      <p className="empty-hint">
                        Send a message, format code with ```js, or drop a PDF/image to start studying.
                      </p>
                    </motion.div>
                  ) : (
                    <AnimatePresence initial={false}>
                      {messages.map((msg, idx) => {
                        const prevMsg = idx > 0 ? messages[idx - 1] : null;
                        const showDateSep = !prevMsg || getDayKey(msg.time) !== getDayKey(prevMsg.time);
                        return (
                          <React.Fragment key={msg.id || msg.clientMsgId || `${msg.author}-${msg.time}`}>
                            {showDateSep && (
                              <div className="date-separator" role="separator">
                                <span>{formatDateSeparator(msg.time)}</span>
                              </div>
                            )}
                            <MessageItem
                              msg={msg}
                              currentUser={currentUser}
                              canModerate={canModerate}
                              members={members}
                              highlighted={highlightedMsgId === msg.id}
                              onReply={target => {
                                setReplyTarget(target);
                                messageInputRef.current?.focus();
                              }}
                              onEdit={handleEditMessage}
                              onDelete={handleDeleteMessage}
                              onReact={handleReactMessage}
                              onPin={handlePinMessage}
                              onBookmark={handleBookmarkMessage}
                              onCopy={handleCopyMessage}
                              onMarkDoubt={handleMarkMessageAsDoubt}
                              onJumpToMessage={jumpToMessage}
                              onRetry={retryFailedMessage}
                              onOpenImage={setViewerImage}
                              onOpenPdf={setViewerPdf}
                              onImageLoad={() => {
                                if (!showJumpLatest) scrollToBottom(false);
                              }}
                            />
                          </React.Fragment>
                        );
                      })}
                    </AnimatePresence>
                  )}
                </div>

                {showJumpLatest && activeRoom && (
                  <button
                    type="button"
                    className="jump-latest-btn"
                    onClick={() => scrollToBottom(true)}
                  >
                    <ArrowDown className="icon-xs" aria-hidden="true" />
                    <span>
                      {unseenScrolledCount > 0
                        ? `${unseenScrolledCount} new ${unseenScrolledCount === 1 ? 'message' : 'messages'}`
                        : 'Latest messages'}
                    </span>
                  </button>
                )}
              </div>

              {activeRoom && (
                <form id="compose" onSubmit={handleSendMessage}>
                  <div className="typing-bar" aria-live="polite">
                    {typingText}
                  </div>

                  {replyTarget && (
                    <div className="reply-preview-bar">
                      <Reply className="icon-xs" aria-hidden="true" />
                      <span className="reply-preview-text">
                        Replying to <strong>{replyTarget.author}</strong>:{' '}
                        {replyTarget.body
                          ? replyTarget.body.slice(0, 80)
                          : replyTarget.attachment?.name || 'Attachment'}
                      </span>
                      <button
                        type="button"
                        className="msg-action-btn"
                        aria-label="Cancel reply"
                        onClick={() => setReplyTarget(null)}
                      >
                        <X className="icon-xs" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  <AnimatePresence>
                    {pendingAttachment && (
                      <motion.div
                        id="preview"
                        initial={{ opacity: 0, height: 0, marginBottom: 0 }}
                        animate={{ opacity: 1, height: 'auto', marginBottom: 10 }}
                        exit={{ opacity: 0, height: 0, marginBottom: 0 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        style={{ overflow: 'hidden' }}
                      >
                        {pendingAttachment.isImage ? (
                          <img id="preview-img" src={pendingAttachment.dataUrl} alt="Selected image preview" />
                        ) : (
                          <span className="preview-doc-badge">
                            <FileText className="icon" aria-hidden="true" />
                          </span>
                        )}
                        <span id="preview-name">{pendingAttachment.name}</span>
                        <button
                          type="button"
                          id="remove-image"
                          className="secondary btn-icon"
                          aria-label="Remove attachment"
                          onClick={() => {
                            clearPendingAttachment();
                            messageInputRef.current?.focus();
                          }}
                        >
                          <X className="icon" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <div className="composer-wrap">
                    {mentionCandidates.length > 0 && (
                      <div className="mention-popup" role="listbox" aria-label="Mention a member">
                        {mentionCandidates.map((m, idx) => (
                          <button
                            key={m.id}
                            type="button"
                            role="option"
                            aria-selected={String(idx === mentionIndex)}
                            className={`mention-option ${idx === mentionIndex ? 'is-selected' : ''}`}
                            onMouseDown={e => {
                              e.preventDefault();
                              applyMention(m);
                            }}
                          >
                            <Avatar name={m.name} avatarUrl={m.avatarUrl} size="sm" online={m.online} />
                            <span>{m.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="composer-box">
                      <input
                        ref={fileInputRef}
                        id="image-input"
                        type="file"
                        accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,.txt,.md,.docx,.pptx,.xlsx"
                        hidden
                        onChange={e => selectAttachmentFile(e.target.files?.[0])}
                      />
                      <motion.button
                        type="button"
                        id="attach"
                        className="secondary"
                        aria-label="Attach image or document"
                        title="Attach image, PDF, or document"
                        whileTap={{ scale: 0.95 }}
                        onClick={() => {
                          if (!sending) fileInputRef.current?.click();
                        }}
                      >
                        <Paperclip className="icon" aria-hidden="true" />
                      </motion.button>
                      <textarea
                        ref={messageInputRef}
                        id="message"
                        rows={1}
                        maxLength={MAX_MESSAGE_LENGTH}
                        aria-label={`Message ${activeRoom.name}`}
                        placeholder={`Message #${activeRoom.name}`}
                        value={messageText}
                        onChange={handleMessageInputChange}
                        onKeyDown={handleComposerKeyDown}
                        onPaste={e => {
                          const item = [...(e.clipboardData?.items || [])].find(i =>
                            i.type.startsWith('image/')
                          );
                          if (!item) return;
                          e.preventDefault();
                          selectAttachmentFile(item.getAsFile());
                        }}
                      />
                      <motion.button
                        id="send"
                        type="submit"
                        className="btn-icon"
                        aria-label="Send message"
                        disabled={sending || (!messageText.trim() && !pendingAttachment)}
                        whileTap={{ scale: 0.97 }}
                      >
                        <SendHorizontal className="icon" aria-hidden="true" />
                        <span className="hide-xs">Send</span>
                      </motion.button>
                    </div>
                  </div>
                  <small id="error" role="alert">
                    {composeError}
                  </small>
                </form>
              )}
                </>
              )}
            </section>
            )}

            {mainView === 'room' && activeRoom && rightSidebarOpen && (
              <aside className="right-context-sidebar" aria-label="Room overview">
                <div className="right-ctx-section">
                  <div className="right-ctx-head">
                    <span>Participants ({onlineCount}/{members.length})</span>
                  </div>
                  <ul className="members-list">
                    {members.slice(0, 8).map(m => (
                      <li key={m.id} className="member-row">
                        <Avatar name={m.name} avatarUrl={m.avatarUrl} size="sm" online={m.online} />
                        <span className="member-name">{m.name}</span>
                        {m.role !== 'member' && <span className="member-role">{m.role}</span>}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="right-ctx-section">
                  <div className="right-ctx-head">
                    <span>Pomodoro Timer</span>
                    <button type="button" className="secondary btn-sm" onClick={() => setActiveTab('focus')}>
                      Open
                    </button>
                  </div>
                  <div className="right-pomo-mini">
                    <strong>
                      {pomoBadgeTick ||
                        formatMmSs(
                          pomodoroState
                            ? computeLiveRemaining(pomodoroState, clockOffsetMs)
                            : 1500
                        )}
                    </strong>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() =>
                        handlePomodoroAction({
                          action: pomodoroState?.status === 'running' ? 'pause' : 'start'
                        })
                      }
                    >
                      {pomodoroState?.status === 'running' ? 'Pause' : 'Start'}
                    </button>
                  </div>
                </div>

                <div className="right-ctx-section">
                  <div className="right-ctx-head">
                    <span>Pinned ({pinnedMessages.length})</span>
                  </div>
                  {pinnedMessages.length === 0 ? (
                    <p className="panel-sub">No pinned messages.</p>
                  ) : (
                    <ul className="pins-list">
                      {pinnedMessages.slice(0, 3).map(pm => (
                        <li key={pm.id}>
                          <button
                            type="button"
                            className="pin-jump-btn"
                            onClick={() => {
                              setActiveTab('chat');
                              setTimeout(() => jumpToMessage(pm.id), 100);
                            }}
                          >
                            <span className="pin-author">{pm.author}</span>
                            <span className="pin-snippet">{pm.body || pm.attachment?.name || 'Attachment'}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="right-ctx-section">
                  <div className="right-ctx-head">
                    <span>Upcoming Tasks</span>
                    <button type="button" className="secondary btn-sm" onClick={() => setActiveTab('tasks')}>
                      All
                    </button>
                  </div>
                  {tasks.filter(t => t.status !== 'completed').length === 0 ? (
                    <p className="panel-sub">No pending tasks loaded.</p>
                  ) : (
                    <ul className="pins-list">
                      {tasks
                        .filter(t => t.status !== 'completed')
                        .slice(0, 3)
                        .map(t => (
                          <li key={t.id} className="right-ctx-item">
                            <span>{t.title}</span>
                          </li>
                        ))}
                    </ul>
                  )}
                </div>

                <div className="right-ctx-section">
                  <div className="right-ctx-head">
                    <span>Quick Resources</span>
                    <button type="button" className="secondary btn-sm" onClick={() => setActiveTab('resources')}>
                      All
                    </button>
                  </div>
                  {resources.length === 0 ? (
                    <p className="panel-sub">Open Resources tab to view shared files.</p>
                  ) : (
                    <ul className="pins-list">
                      {resources.slice(0, 3).map(r => (
                        <li key={r.id} className="right-ctx-item">
                          <span>{r.title}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </aside>
            )}
          </main>
        </div>
      )}

      {currentUser && (
        <>
          <ProfileSettingsModal
            open={profileModalOpen}
            initialTab={profileModalTab}
            user={currentUser}
            theme={theme}
            onClose={() => setProfileModalOpen(false)}
            onSaveProfile={handleSaveProfile}
            onUploadAvatar={handleUploadAvatar}
            onChangePassword={handleChangePassword}
            onChangeTheme={nextTheme => setTheme(nextTheme)}
          />
          <RoomSettingsModal
            open={roomSettingsOpen}
            room={activeRoom}
            currentUser={currentUser}
            members={members}
            onClose={() => setRoomSettingsOpen(false)}
            onUpdateRoom={handleUpdateRoomSettings}
            onUpdateRole={handleUpdateMemberRole}
            onRemoveMember={handleRemoveRoomMember}
            onRegenerateInvite={handleRegenerateInvite}
            onCopyInvite={handleCopyLink}
            onUpdateNotifyPref={handleUpdateNotifyPref}
            onPromptDeleteOrLeave={promptDeleteRoom}
          />
          <NotificationsModal
            open={notificationsOpen}
            notifications={notifications}
            loading={notificationsLoading}
            onClose={() => setNotificationsOpen(false)}
            onMarkAllRead={handleMarkAllNotificationsRead}
            onOpenRoom={targetSlug => openRoom(targetSlug)}
          />
        </>
      )}

      {toast && (
        <div className="csr-toast" role="status" aria-live="polite">
          {toast}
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
          <div className="viewer-actions">
            {viewerImage?.src && (
              <a
                href={`${viewerImage.src}?download=1`}
                download
                className="doc-download-link"
              >
                <Download className="icon-xs" aria-hidden="true" />
                <span>Download</span>
              </a>
            )}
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
        </div>
        <div className="viewer-body">
          {viewerImage && <img id="viewer-img" src={viewerImage.src} alt={viewerImage.alt} />}
        </div>
      </dialog>

      <dialog
        ref={pdfDialogRef}
        id="pdf-viewer"
        aria-label="PDF preview"
        onClick={event => {
          if (event.target === pdfDialogRef.current) setViewerPdf(null);
        }}
        onClose={() => setViewerPdf(null)}
      >
        <div className="viewer-bar">
          <span id="viewer-caption">{viewerPdf?.name || 'Document'}</span>
          <div className="viewer-actions">
            {viewerPdf?.url && (
              <a href={`${viewerPdf.url}?download=1`} download={viewerPdf.name} className="doc-download-link">
                <Download className="icon-xs" aria-hidden="true" />
                <span>Download</span>
              </a>
            )}
            <button
              type="button"
              className="secondary btn-icon"
              aria-label="Close PDF preview"
              onClick={() => setViewerPdf(null)}
            >
              <X className="icon" aria-hidden="true" />
              <span>Close</span>
            </button>
          </div>
        </div>
        <div className="pdf-viewer-body">
          {viewerPdf && <iframe src={viewerPdf.url} title={viewerPdf.name} />}
        </div>
      </dialog>

      <dialog
        ref={savedDialogRef}
        id="saved-dialog"
        aria-label="Saved messages"
        onClick={event => {
          if (event.target === savedDialogRef.current) setSavedOpen(false);
        }}
        onClose={() => setSavedOpen(false)}
      >
        <div className="auth-header-row">
          <h2>Saved messages</h2>
          <button
            type="button"
            className="secondary auth-close-btn"
            aria-label="Close saved messages"
            onClick={() => setSavedOpen(false)}
          >
            <X className="icon" aria-hidden="true" />
          </button>
        </div>
        {loadingSaved ? (
          <p className="popover-empty">Loading saved messages…</p>
        ) : savedBookmarks.length === 0 ? (
          <p className="popover-empty">No bookmarked messages yet. Click the bookmark icon on any message to save it here.</p>
        ) : (
          <ul className="saved-list">
            {savedBookmarks.map(bm => (
              <li key={bm.id} className="saved-item">
                <div className="saved-item-head">
                  <span className="saved-room-tag">#{bm.roomName || bm.room}</span>
                  <strong>{bm.author}</strong>
                  <time>{formatDateSeparator(bm.time)}</time>
                </div>
                <p className="saved-item-body">{bm.body || bm.attachment?.name || 'Attachment'}</p>
                <div className="saved-item-actions">
                  <button
                    type="button"
                    className="secondary btn-sm"
                    onClick={() => {
                      setSavedOpen(false);
                      if (bm.room !== room) openRoom(bm.room);
                      setTimeout(() => jumpToMessage(bm.id), 250);
                    }}
                  >
                    Open in room
                  </button>
                  <button
                    type="button"
                    className="secondary btn-sm"
                    onClick={async () => {
                      await apiFetch(
                        `/messages/bookmark?room=${encodeURIComponent(bm.room)}&id=${encodeURIComponent(bm.id)}`,
                        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
                      );
                      setSavedBookmarks(prev => prev.filter(item => item.id !== bm.id));
                      setMessages(prev => prev.map(m => (m.id === bm.id ? { ...m, bookmarked: false } : m)));
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </dialog>
    </MotionConfig>
  );
}

createRoot(document.getElementById('root')).render(
  <>
    <App />
    <SpeedInsights />
  </>
);
