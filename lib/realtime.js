const { Server } = require('socket.io');
const { getAuthenticatedUserByCookieHeader } = require('./auth');
const { getUserRooms, requireRoomMember, getRoomMembers, markRoomRead } = require('./rooms');
const {
  getMessages,
  saveMessage,
  editMessage,
  deleteMessage,
  togglePinMessage,
  getPinnedMessages,
  toggleReaction
} = require('./messages');
const {
  getPomodoroWithStats,
  completeIfExpired,
  updatePomodoro
} = require('./pomodoro');
const { MAX_JSON_BYTES } = require('./config');

function roomChannel(slug) {
  return `room:${slug}`;
}

function userChannel(userId) {
  return `user:${userId}`;
}

function effectiveRole(member, userId) {
  if (!member) return 'member';
  return member.owner_id === userId ? 'owner' : member.role || 'member';
}

function createRealtimeServer(httpServer, rateLimiter) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    maxHttpBufferSize: MAX_JSON_BYTES,
    pingInterval: 25_000,
    pingTimeout: 20_000
  });

  const roomOnlineUsers = new Map();
  const userSockets = new Map();
  const typingTimers = new Map();
  const pomodoroTimers = new Map();

  function getOnlineUserIdsForRoom(roomSlug) {
    const map = roomOnlineUsers.get(roomSlug);
    if (!map) return new Set();
    return new Set(map.keys());
  }

  function schedulePomodoroTimer(roomSlug, state) {
    const prevTimer = pomodoroTimers.get(roomSlug);
    if (prevTimer) {
      clearTimeout(prevTimer);
      pomodoroTimers.delete(roomSlug);
    }
    if (!state || state.status !== 'running' || state.remainingSec <= 0) return;
    const delayMs = state.remainingSec * 1000 + 200;
    const timer = setTimeout(async () => {
      pomodoroTimers.delete(roomSlug);
      try {
        const onlineIds = [...getOnlineUserIdsForRoom(roomSlug)];
        const result = await completeIfExpired(roomSlug, onlineIds);
        if (result.completed) {
          io.to(roomChannel(roomSlug)).emit('pomodoro:completed', {
            room: roomSlug,
            mode: result.completedMode,
            durationSec: result.durationSec,
            state: result.state
          });
          io.to(roomChannel(roomSlug)).emit('pomodoro:state', result.state);
        }
      } catch (err) {
        console.error('Pomodoro timer auto-complete error:', err.message);
      }
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    pomodoroTimers.set(roomSlug, timer);
  }

  function addPresence(roomSlug, userId, socketId) {
    let roomMap = roomOnlineUsers.get(roomSlug);
    if (!roomMap) {
      roomMap = new Map();
      roomOnlineUsers.set(roomSlug, roomMap);
    }
    let sockSet = roomMap.get(userId);
    const wasOffline = !sockSet || sockSet.size === 0;
    if (!sockSet) {
      sockSet = new Set();
      roomMap.set(userId, sockSet);
    }
    sockSet.add(socketId);
    return wasOffline;
  }

  function removePresence(roomSlug, userId, socketId) {
    const roomMap = roomOnlineUsers.get(roomSlug);
    if (!roomMap) return false;
    const sockSet = roomMap.get(userId);
    if (!sockSet) return false;
    sockSet.delete(socketId);
    if (sockSet.size === 0) {
      roomMap.delete(userId);
      if (roomMap.size === 0) {
        roomOnlineUsers.delete(roomSlug);
      }
      return true;
    }
    return false;
  }

  async function broadcastRoomPresence(roomSlug) {
    const onlineIds = getOnlineUserIdsForRoom(roomSlug);
    const members = await getRoomMembers(roomSlug, onlineIds);
    io.to(roomChannel(roomSlug)).emit('presence:update', {
      room: roomSlug,
      activeCount: onlineIds.size,
      members
    });
  }

  function clearTyping(roomSlug, userId, name, emitStop = true) {
    const key = `${roomSlug}:${userId}`;
    const existing = typingTimers.get(key);
    if (existing) {
      clearTimeout(existing.timeout);
      typingTimers.delete(key);
      if (emitStop) {
        io.to(roomChannel(roomSlug)).emit('typing:update', {
          room: roomSlug,
          userId,
          name,
          typing: false
        });
      }
    }
  }

  function setTyping(socket, roomSlug) {
    const user = socket.data.user;
    const key = `${roomSlug}:${user.id}`;
    const existing = typingTimers.get(key);
    if (existing) {
      clearTimeout(existing.timeout);
    } else {
      socket.to(roomChannel(roomSlug)).emit('typing:update', {
        room: roomSlug,
        userId: user.id,
        name: user.name,
        typing: true
      });
    }
    const timeout = setTimeout(() => {
      typingTimers.delete(key);
      io.to(roomChannel(roomSlug)).emit('typing:update', {
        room: roomSlug,
        userId: user.id,
        name: user.name,
        typing: false
      });
    }, 3500);
    if (typeof timeout.unref === 'function') timeout.unref();
    typingTimers.set(key, { timeout, userId: user.id, name: user.name, room: roomSlug });
  }

  io.use(async (socket, next) => {
    try {
      const origin = socket.handshake.headers.origin;
      const host = socket.handshake.headers.host;
      if (origin && host) {
        try {
          if (new URL(origin).host !== host) {
            return next(new Error('Invalid origin'));
          }
        } catch {
          return next(new Error('Invalid origin'));
        }
      }
      const user = await getAuthenticatedUserByCookieHeader(socket.handshake.headers.cookie);
      if (!user) {
        return next(new Error('Unauthorized'));
      }
      socket.data.user = user;
      socket.data.rooms = await getUserRooms(user.id);
      next();
    } catch (err) {
      next(err);
    }
  });

  io.on('connection', socket => {
    const user = socket.data.user;
    let sockSet = userSockets.get(user.id);
    if (!sockSet) {
      sockSet = new Set();
      userSockets.set(user.id, sockSet);
    }
    sockSet.add(socket);

    socket.join(userChannel(user.id));

    const joinedRooms = [];
    const rooms = Array.isArray(socket.data.rooms) ? socket.data.rooms : [];
    for (const r of rooms) {
      socket.join(roomChannel(r.slug));
      joinedRooms.push(r.slug);
      const becameOnline = addPresence(r.slug, user.id, socket.id);
      if (becameOnline) {
        broadcastRoomPresence(r.slug).catch(() => {});
      }
    }

    socket.on('room:sync', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        const afterId = Number(payload?.afterId) || 0;
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });

        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'Access denied.' });

        socket.join(roomChannel(roomSlug));
        const becameOnline = addPresence(roomSlug, user.id, socket.id);
        if (becameOnline) {
          broadcastRoomPresence(roomSlug).catch(() => {});
        }

        const msgPage = afterId > 0
          ? await getMessages(roomSlug, { after: afterId, limit: 100 }, user.id)
          : await getMessages(roomSlug, {}, user.id);
        const onlineIds = getOnlineUserIdsForRoom(roomSlug);
        const [members, pinnedMessages, pomodoro] = await Promise.all([
          getRoomMembers(roomSlug, onlineIds),
          getPinnedMessages(roomSlug, user.id),
          getPomodoroWithStats(roomSlug, user.id, [...onlineIds])
        ]);

        if (pomodoro?.state?.status === 'running') {
          schedulePomodoroTimer(roomSlug, pomodoro.state);
        }

        replyAck({
          ok: true,
          room: roomSlug,
          messages: msgPage.messages,
          hasMore: msgPage.hasMore,
          members,
          pinnedMessages,
          pomodoro,
          activeCount: onlineIds.size
        });
      } catch (err) {
        console.error('room:sync error:', err.message);
        replyAck({ ok: false, error: 'Failed to sync room.' });
      }
    });

    socket.on('room:read', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });
        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'Access denied.' });
        const lastReadMessageId = await markRoomRead(roomSlug, user.id, payload?.messageId);
        replyAck({ ok: true, room: roomSlug, lastReadMessageId });
      } catch {
        replyAck({ ok: false, error: 'Could not update read state.' });
      }
    });

    socket.on('message:send', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });

        const rl = rateLimiter.check(`ws:msg:${user.id}`, 60, 60_000);
        if (!rl.allowed) {
          return replyAck({ ok: false, error: `Slow down — try again in ${rl.retryAfterSec}s.` });
        }

        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'You do not have access to this room.' });

        const result = await saveMessage({
          room: roomSlug,
          user,
          body: payload?.body,
          imageDataUrl: payload?.image,
          attachmentDataUrl: payload?.attachment,
          attachmentName: payload?.attachmentName,
          clientMsgId: payload?.clientMsgId,
          replyToId: payload?.replyToId
        });

        if (result.error) {
          return replyAck({ ok: false, error: result.error });
        }

        clearTyping(roomSlug, user.id, user.name, true);
        if (!result.duplicate) {
          io.to(roomChannel(roomSlug)).emit('message:new', result.message);
          for (const targetUserId of result.mentionedUserIds || []) {
            io.to(userChannel(targetUserId)).emit('notification:mention', {
              room: roomSlug,
              messageId: result.message.id,
              fromName: user.name,
              snippet: result.message.body.slice(0, 120)
            });
          }
        }
        replyAck({ ok: true, message: result.message, duplicate: result.duplicate });
      } catch (err) {
        console.error('message:send error:', err.message);
        replyAck({ ok: false, error: 'Message failed to save.' });
      }
    });

    socket.on('message:edit', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });
        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'Access denied.' });

        const result = await editMessage({
          room: roomSlug,
          messageId: payload?.messageId,
          user,
          body: payload?.body
        });
        if (result.error) return replyAck({ ok: false, error: result.error });

        io.to(roomChannel(roomSlug)).emit('message:updated', result.message);
        replyAck({ ok: true, message: result.message });
      } catch (err) {
        console.error('message:edit error:', err.message);
        replyAck({ ok: false, error: 'Could not edit message.' });
      }
    });

    socket.on('message:delete', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });
        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'Access denied.' });

        const result = await deleteMessage({
          room: roomSlug,
          messageId: payload?.messageId,
          user,
          role: effectiveRole(member, user.id)
        });
        if (result.error) return replyAck({ ok: false, error: result.error });

        io.to(roomChannel(roomSlug)).emit('message:deleted', result);
        replyAck({ ok: true, ...result });
      } catch (err) {
        console.error('message:delete error:', err.message);
        replyAck({ ok: false, error: 'Could not delete message.' });
      }
    });

    socket.on('message:react', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });
        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'Access denied.' });

        const result = await toggleReaction({
          room: roomSlug,
          messageId: payload?.messageId,
          user,
          emoji: payload?.emoji
        });
        if (result.error) return replyAck({ ok: false, error: result.error });

        io.to(roomChannel(roomSlug)).emit('message:reactions', result);
        replyAck({ ok: true, ...result });
      } catch (err) {
        console.error('message:react error:', err.message);
        replyAck({ ok: false, error: 'Could not update reaction.' });
      }
    });

    socket.on('message:pin', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });
        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'Access denied.' });

        const result = await togglePinMessage({
          room: roomSlug,
          messageId: payload?.messageId,
          user,
          role: effectiveRole(member, user.id)
        });
        if (result.error) return replyAck({ ok: false, error: result.error });

        io.to(roomChannel(roomSlug)).emit('message:pinned', result);
        replyAck({ ok: true, ...result });
      } catch (err) {
        console.error('message:pin error:', err.message);
        replyAck({ ok: false, error: 'Could not pin message.' });
      }
    });

    socket.on('pomodoro:action', async (payload, ack) => {
      const replyAck = typeof ack === 'function' ? ack : () => {};
      try {
        const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
        if (!roomSlug) return replyAck({ ok: false, error: 'Missing room.' });
        const member = await requireRoomMember(roomSlug, user.id);
        if (!member) return replyAck({ ok: false, error: 'Access denied.' });

        const onlineIds = [...getOnlineUserIdsForRoom(roomSlug)];
        const result = await updatePomodoro({
          roomSlug,
          user,
          action: payload?.action,
          mode: payload?.mode,
          customMinutes: payload?.customMinutes,
          onlineUserIds: onlineIds
        });
        if (result.error) return replyAck({ ok: false, error: result.error });

        schedulePomodoroTimer(roomSlug, result.state);
        if (result.wasCompleted) {
          io.to(roomChannel(roomSlug)).emit('pomodoro:completed', {
            room: roomSlug,
            state: result.state
          });
        }
        io.to(roomChannel(roomSlug)).emit('pomodoro:state', result.state);
        replyAck({ ok: true, state: result.state, wasCompleted: result.wasCompleted });
      } catch (err) {
        console.error('pomodoro:action error:', err.message);
        replyAck({ ok: false, error: 'Timer update failed.' });
      }
    });

    socket.on('typing:start', payload => {
      const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
      if (!roomSlug || !socket.rooms.has(roomChannel(roomSlug))) return;
      setTyping(socket, roomSlug);
    });

    socket.on('typing:stop', payload => {
      const roomSlug = typeof payload?.room === 'string' ? payload.room : '';
      if (!roomSlug || !socket.rooms.has(roomChannel(roomSlug))) return;
      clearTyping(roomSlug, user.id, user.name, true);
    });

    socket.on('disconnect', () => {
      const set = userSockets.get(user.id);
      if (set) {
        set.delete(socket);
        if (set.size === 0) {
          userSockets.delete(user.id);
        }
      }

      const impactedRooms = new Set(joinedRooms);
      for (const [slug, roomMap] of roomOnlineUsers) {
        if (roomMap.has(user.id)) impactedRooms.add(slug);
      }

      for (const slug of impactedRooms) {
        const wentOffline = removePresence(slug, user.id, socket.id);
        if (wentOffline) {
          clearTyping(slug, user.id, user.name, true);
          broadcastRoomPresence(slug).catch(() => {});
        }
      }
    });
  });

  return {
    io,
    getOnlineUserIdsForRoom,
    broadcastRoomPresence,
    schedulePomodoroTimer,
    emitToRoom(roomSlug, event, payload) {
      io.to(roomChannel(roomSlug)).emit(event, payload);
    },
    emitToUser(userId, event, payload) {
      io.to(userChannel(userId)).emit(event, payload);
    },
    joinUserSocketsToRoom(userId, roomSlug) {
      const sockets = userSockets.get(userId);
      if (!sockets) return;
      for (const sock of sockets) {
        sock.join(roomChannel(roomSlug));
        addPresence(roomSlug, userId, sock.id);
      }
    },
    leaveUserSocketsFromRoom(userId, roomSlug) {
      const sockets = userSockets.get(userId);
      if (!sockets) return;
      for (const sock of sockets) {
        sock.leave(roomChannel(roomSlug));
        removePresence(roomSlug, userId, sock.id);
      }
      clearTyping(roomSlug, userId, '', true);
    },
    emitRoomDeleted(roomSlug) {
      const timer = pomodoroTimers.get(roomSlug);
      if (timer) {
        clearTimeout(timer);
        pomodoroTimers.delete(roomSlug);
      }
      io.to(roomChannel(roomSlug)).emit('room:deleted', { slug: roomSlug });
      io.in(roomChannel(roomSlug)).socketsLeave(roomChannel(roomSlug));
      roomOnlineUsers.delete(roomSlug);
    },
    close() {
      for (const entry of typingTimers.values()) {
        clearTimeout(entry.timeout);
      }
      typingTimers.clear();
      for (const timer of pomodoroTimers.values()) {
        clearTimeout(timer);
      }
      pomodoroTimers.clear();
      io.close();
    }
  };
}

module.exports = { createRealtimeServer };
