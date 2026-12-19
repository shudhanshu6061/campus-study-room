import React, { useEffect, useId, useRef, useState } from 'react';
import { motion, useAnimationFrame, useMotionValue, useReducedMotion } from 'motion/react';
import {
  Check,
  Hash,
  ImagePlus,
  Link2,
  Lock,
  MessageSquare,
  Radio,
  Users
} from 'lucide-react';

const EASE = [0.22, 1, 0.36, 1];
const CYCLE_MS = 7000;
const MAX_FRAME_MS = 64;

const HIDDEN = { opacity: 0, y: 10 };
const SHOWN = { opacity: 1, y: 0 };

const NAV_ITEMS = [
  { label: 'Private Rooms', icon: Lock, count: 4, tab: 'rooms' },
  { label: 'Room Feed', icon: MessageSquare, tab: 'share' },
  { label: 'Live Presence', icon: Radio, tab: 'sync' },
  { label: 'Invite Links', icon: Link2 }
];

const VIEWERS = [
  { initials: 'KT', name: 'Kenji Takahashi', tone: 'indigo' },
  { initials: 'MC', name: 'Maeve Callahan', tone: 'rose' },
  { initials: 'AM', name: 'Arjun Mehta', tone: 'sage' }
];

const STUDY_ROOMS = [
  { slug: 'operating-systems', name: 'Operating Systems', members: 6, role: 'Owner', active: true },
  { slug: 'linear-algebra', name: 'Linear Algebra', members: 4, role: 'Joined', active: false },
  { slug: 'organic-chem', name: 'Organic Chemistry', members: 5, role: 'Joined', active: false },
  { slug: 'algorithms-301', name: 'Algorithms 301', members: 3, role: 'Owner', active: false }
];

const ROOM_ACTIVITY = [
  { name: 'Operating Systems', active: 4, capacity: 6, tone: 'sage' },
  { name: 'Linear Algebra', active: 3, capacity: 4, tone: 'indigo' },
  { name: 'Organic Chemistry', active: 2, capacity: 5, tone: 'rose' }
];

const SYNC_STAGES = [
  { label: 'Account verified', meta: 'Private session cookie', state: 'done' },
  { label: '4 students joined', meta: 'Polling every 2s', state: 'active' },
  { label: 'Invite link ready', meta: 'Share with classmates', state: 'next' }
];

const SYNC_HIGHLIGHTS = [
  { tag: 'Private', text: 'Only classmates with your invite link can see or join the room.' },
  { tag: 'Images', text: 'Paste screenshots or upload notes up to 3 MB right in the chat.' },
  { tag: 'Synced', text: 'New messages and active student counts update automatically.' }
];

function AvatarBadge({ initials, tone = 'sage', size = 'md' }) {
  return (
    <span className={`csr-avatar csr-avatar-${tone} csr-avatar-${size}`} aria-hidden="true">
      {initials}
    </span>
  );
}

function RoomsView() {
  return (
    <div className="csr-view">
      <div className="csr-view-head">
        <div>
          <p className="csr-view-title">Your study rooms</p>
          <p className="csr-view-sub">Private spaces isolated to your account</p>
        </div>
        <span className="csr-pill">
          <Lock className="csr-pill-icon" aria-hidden="true" />
          <span>Invite-only</span>
        </span>
      </div>

      <div className="csr-grid-split">
        <div>
          <p className="csr-section-label">
            Active rooms <span className="csr-muted-num">4 rooms</span>
          </p>
          <ul className="csr-room-list">
            {STUDY_ROOMS.map(item => (
              <li key={item.slug} className={`csr-room-row ${item.active ? 'is-active' : ''}`}>
                <Hash className="csr-row-icon" aria-hidden="true" />
                <span className="csr-row-name">{item.name}</span>
                <span className="csr-role-tag">{item.role}</span>
                <span className="csr-row-meta">{item.members} peers</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="csr-side-col">
          <p className="csr-section-label">Online now</p>
          <ul className="csr-capacity-list">
            {ROOM_ACTIVITY.map(group => (
              <li key={group.name} className="csr-capacity-item">
                <div className="csr-capacity-row">
                  <span className="csr-capacity-name">{group.name}</span>
                  <span className="csr-muted-num">
                    {group.active}/{group.capacity}
                  </span>
                </div>
                <span className="csr-meter-track">
                  <span
                    className="csr-meter-fill"
                    style={{ width: `${(group.active / group.capacity) * 100}%` }}
                  />
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function ShareView() {
  return (
    <div className="csr-view csr-share-layout">
      <div className="csr-share-main">
        <p className="csr-share-heading">Operating Systems — Lab 4 notes</p>
        <div className="csr-share-meta">
          <AvatarBadge initials="MC" tone="rose" size="sm" />
          <span>Maeve Callahan</span>
          <span aria-hidden="true">·</span>
          <span>Just now</span>
        </div>

        <p className="csr-section-label csr-mt-6">Shared message</p>
        <p className="csr-share-copy">
          Here is the page-table walk diagram from today&apos;s lecture. Keep the{' '}
          <span className="csr-highlight">TLB miss path</span> in mind when{' '}
          <span className="csr-mention">
            <AvatarBadge initials="KT" tone="indigo" size="xs" />
            <span>Kenji Takahashi</span>
          </span>{' '}
          tests the simulator tonight.
        </p>

        <p className="csr-section-label csr-mt-6">Attached image</p>
        <div className="csr-attachment-card">
          <ImagePlus className="csr-row-icon" aria-hidden="true" />
          <span className="csr-attachment-name">tlb-walk-diagram.png</span>
          <span className="csr-attachment-badge">Lightbox ready</span>
        </div>
      </div>

      <div className="csr-share-aside">
        <div className="csr-reply-card">
          <div className="csr-reply-head">
            <AvatarBadge initials="KT" tone="indigo" size="sm" />
            <span className="csr-reply-author">Kenji Takahashi</span>
            <span className="csr-reply-time">1m</span>
          </div>
          <p className="csr-reply-body">
            Got it — pasted the updated benchmark screenshot into the room feed.
          </p>
        </div>
      </div>
    </div>
  );
}

function SyncView() {
  return (
    <div className="csr-view">
      <div className="csr-view-head">
        <div>
          <p className="csr-view-title">Room #operating-systems</p>
          <p className="csr-view-sub">Connected with live presence &amp; invite sharing</p>
        </div>
        <span className="csr-live-pill">
          <span className="csr-live-dot" aria-hidden="true" />
          <span>Live</span>
        </span>
      </div>

      <div className="csr-grid-split">
        <div>
          <p className="csr-section-label">Built for study groups</p>
          <ul className="csr-notes-list">
            {SYNC_HIGHLIGHTS.map(item => (
              <li key={item.tag} className="csr-note-card">
                <span className="csr-note-tag">{item.tag}</span>
                <span className="csr-note-text">{item.text}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="csr-side-col">
          <p className="csr-section-label">Session status</p>
          <ol className="csr-timeline">
            {SYNC_STAGES.map((stage, index) => (
              <li key={stage.label} className="csr-timeline-item">
                {index < SYNC_STAGES.length - 1 && <span className="csr-timeline-line" aria-hidden="true" />}
                <span className={`csr-stage-marker is-${stage.state}`} aria-hidden="true">
                  {stage.state === 'done' && <Check className="csr-stage-check" strokeWidth={2.5} />}
                  {stage.state === 'active' && <span className="csr-stage-dot" />}
                </span>
                <div>
                  <p className={`csr-stage-label ${stage.state === 'next' ? 'is-muted' : ''}`}>
                    {stage.label}
                  </p>
                  <p className="csr-stage-meta">{stage.meta}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

const TABS = [
  {
    id: 'rooms',
    label: 'Rooms',
    description: 'Create private study rooms and invite classmates with a single link.',
    crumb: 'Operating Systems',
    View: RoomsView
  },
  {
    id: 'share',
    label: 'Share',
    description: 'Post notes, paste screenshots and inspect diagrams in an in-app lightbox.',
    crumb: 'Lab 4 notes',
    View: ShareView
  },
  {
    id: 'sync',
    label: 'Sync',
    description: 'See who is studying with you and stay in sync across every tab.',
    crumb: 'Live presence',
    View: SyncView
  }
];

function WindowSidebar({ current }) {
  return (
    <div className="csr-win-sidebar">
      <div className="csr-win-brand">
        <span className="csr-win-logo" aria-hidden="true">
          <Users className="csr-win-logo-icon" strokeWidth={2} />
        </span>
        <span className="csr-win-brand-name">Study Room</span>
      </div>
      <ul className="csr-win-nav">
        {NAV_ITEMS.map(({ label, icon: Icon, count, tab }) => (
          <li key={label} className={`csr-win-nav-item ${tab === current ? 'is-active' : ''}`}>
            <Icon className="csr-win-nav-icon" strokeWidth={1.75} aria-hidden="true" />
            <span className="csr-win-nav-label">{label}</span>
            {count ? <span className="csr-win-nav-count">{count}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function WindowTopBar({ crumb }) {
  return (
    <div className="csr-win-topbar">
      <p className="csr-win-crumbs">
        <span className="csr-win-crumb-parent">Campus Study Room</span>
        <span className="csr-win-crumb-sep">/</span>
        <span className="csr-win-crumb-current">{crumb}</span>
      </p>
      <div className="csr-win-viewers">
        {VIEWERS.map(viewer => (
          <AvatarBadge key={viewer.name} initials={viewer.initials} tone={viewer.tone} size="md" />
        ))}
      </div>
    </div>
  );
}

function ProductWindow({ active, reduce }) {
  const current = TABS[active];

  return (
    <div className="csr-window">
      <WindowSidebar current={current.id} />
      <div className="csr-win-main">
        <WindowTopBar crumb={current.crumb} />
        <div className="csr-win-body">
          {TABS.map(({ id, View }, index) => {
            const shown = index === active;
            return (
              <motion.div
                key={id}
                initial={false}
                animate={shown ? SHOWN : HIDDEN}
                transition={{ duration: reduce ? 0 : 0.45, ease: EASE, delay: shown && !reduce ? 0.08 : 0 }}
                aria-hidden={!shown}
                className={`csr-win-panel ${shown ? '' : 'is-hidden'}`}
              >
                <View />
              </motion.div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function tabForKey(key, active, last) {
  switch (key) {
    case 'ArrowRight':
      return active === last ? 0 : active + 1;
    case 'ArrowLeft':
      return active === 0 ? last : active - 1;
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

function useTimedTabs(count, playing) {
  const [active, setActive] = useState(0);
  const [manual, setManual] = useState(false);
  const progress = useMotionValue(0);

  useAnimationFrame((_, delta) => {
    if (!playing || manual) return;
    const next = progress.get() + Math.min(delta, MAX_FRAME_MS) / CYCLE_MS;
    if (next < 1) {
      progress.set(next);
      return;
    }
    progress.set(0);
    setActive(current => (current + 1) % count);
  });

  const select = index => {
    setManual(true);
    setActive(index);
    progress.set(1);
  };

  return { active, progress, select };
}

export default function FeaturesShowcase({ onOpenAuth }) {
  const id = useId();
  const reduce = useReducedMotion() ?? false;
  const [inView, setInView] = useState(false);
  const [paused, setPaused] = useState(false);
  const tabRefs = useRef([]);
  const { active, progress, select } = useTimedTabs(TABS.length, inView && !paused && !reduce);

  useEffect(() => {
    if (reduce) progress.set(1);
  }, [reduce, progress]);

  const onKeyDown = event => {
    const next = tabForKey(event.key, active, TABS.length - 1);
    if (next === null) return;
    event.preventDefault();
    select(next);
    tabRefs.current[next]?.focus();
  };

  const onBlur = event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false);
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="csr-showcase">
      <div className="csr-showcase-inner">
        <motion.div
          initial={{ opacity: 0, y: reduce ? 0 : 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-80px' }}
          transition={{ duration: 0.6, ease: EASE }}
          className="csr-showcase-hero"
        >
          <div className="csr-hero-copy">
            <h1 id={`${id}-heading`} className="csr-showcase-heading">
              Study, share and sync in one place.
            </h1>
            <p className="csr-showcase-lead">
              Campus Study Room keeps your private rooms, shared notes and live classmates in one focused thread.
            </p>
          </div>
          {onOpenAuth && (
            <div className="csr-hero-actions">
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={() => onOpenAuth('signup')}
              >
                Create account
              </motion.button>
              <motion.button
                type="button"
                className="secondary"
                whileTap={{ scale: 0.98 }}
                onClick={() => onOpenAuth('login')}
              >
                Sign in
              </motion.button>
            </div>
          )}
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: reduce ? 0 : 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-80px' }}
          transition={{ duration: 0.6, ease: EASE, delay: 0.06 }}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={onBlur}
          className="csr-showcase-stage"
        >
          <div role="tablist" aria-label="Campus Study Room workflow" className="csr-tablist">
            {TABS.map((tab, index) => {
              const selected = index === active;
              return (
                <button
                  key={tab.id}
                  ref={node => {
                    tabRefs.current[index] = node;
                  }}
                  type="button"
                  role="tab"
                  id={`${id}-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`${id}-panel`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => select(index)}
                  onKeyDown={onKeyDown}
                  className={`csr-tab ${selected ? 'is-selected' : ''}`}
                >
                  <span className="csr-tab-track" aria-hidden="true" />
                  {selected ? (
                    <motion.span
                      style={{ scaleX: progress }}
                      className="csr-tab-progress"
                      aria-hidden="true"
                    />
                  ) : null}
                  <span className="csr-tab-label">{tab.label}</span>
                  <span className="csr-tab-desc">{tab.description}</span>
                </button>
              );
            })}
          </div>

          <div className="csr-mobile-desc" aria-hidden="true">
            {TABS.map((tab, index) => (
              <motion.p
                key={tab.id}
                initial={false}
                animate={index === active ? SHOWN : HIDDEN}
                transition={{ duration: reduce ? 0 : 0.4, ease: EASE }}
                className="csr-mobile-desc-text"
              >
                {tab.description}
              </motion.p>
            ))}
          </div>

          <motion.div
            onViewportEnter={() => setInView(true)}
            onViewportLeave={() => setInView(false)}
            viewport={{ amount: 0.35 }}
            id={`${id}-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${TABS[active].id}`}
            className="csr-panel"
          >
            <div className="csr-backdrop" aria-hidden="true" />
            <ProductWindow active={active} reduce={reduce} />
          </motion.div>
        </motion.div>
      </div>
    </section>
  );
}
