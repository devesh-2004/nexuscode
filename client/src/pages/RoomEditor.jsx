import Editor from '@monaco-editor/react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Loader2,
  RefreshCw,
  Share2,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { MonacoBinding } from 'y-monaco';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import api, { getApiErrorMessage, WS_BASE_URL } from '../api/client.js';
import ShareModal from '../components/ShareModal.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { getLanguageMeta, SUPPORTED_LANGUAGES } from '../utils/roomHelpers.js';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const MAX_TRANSIENT_RETRIES = 2;

function getInitials(name) {
  const parts = String(name || '?')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getSafeColor(color) {
  return HEX_COLOR_RE.test(String(color || '')) ? color : '#06b6d4';
}

export default function RoomEditor() {
  const { roomId } = useParams();
  const { user } = useAuth();

  const [room, setRoom] = useState(null);
  const [roomLoading, setRoomLoading] = useState(true);
  const [roomError, setRoomError] = useState('');

  const [titleInput, setTitleInput] = useState('');
  const [fileNameInput, setFileNameInput] = useState('');
  const [language, setLanguage] = useState('javascript');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaSavedTick, setMetaSavedTick] = useState(false);

  const [collab, setCollab] = useState(null);
  const [editorInstance, setEditorInstance] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('connecting'); // synced | connecting | disconnected | auth-expired
  const [hasInitiallySynced, setHasInitiallySynced] = useState(false);
  const [reconnectEpoch, setReconnectEpoch] = useState(0);

  const [collaborators, setCollaborators] = useState([]);
  const [cursorPos, setCursorPos] = useState({ lineNumber: 1, column: 1 });
  const [showShareModal, setShowShareModal] = useState(false);

  const transientRetriesRef = useRef(0);
  const cursorListenerRef = useRef(null);

  // 1. Load room metadata from REST API
  useEffect(() => {
    let cancelled = false;
    setRoomLoading(true);
    setRoomError('');

    api
      .get(`/api/rooms/${roomId}`)
      .then((res) => {
        if (cancelled) return;
        const loaded = res.data.room;
        setRoom(loaded);
        setTitleInput(loaded.title);
        setFileNameInput(loaded.fileName);
        setLanguage(loaded.language);
      })
      .catch((err) => {
        if (cancelled) return;
        setRoomError(getApiErrorMessage(err, 'Unable to open collaborative room.'));
      })
      .finally(() => {
        if (!cancelled) {
          setRoomLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [roomId]);

  const currentUserId = String(user?._id || user?.id || '');

  // 2. Establish authenticated Yjs WebsocketProvider with single-use tickets (StrictMode-safe)
  useEffect(() => {
    if (!room || !user) return undefined;

    let cancelled = false;
    let ydoc = null;
    let provider = null;
    let retryTimer = null;
    transientRetriesRef.current = 0;

    setConnectionStatus('connecting');
    setHasInitiallySynced(false);
    setCollaborators([]);

    const updateCollaborators = (doc, awareness) => {
      if (cancelled) return;
      const list = [];
      awareness.getStates().forEach((state, clientId) => {
        if (!state?.user?.name) return;
        list.push({
          clientId,
          name: state.user.name,
          color: getSafeColor(state.user.color),
          userId: state.user.userId || '',
          isSelf: clientId === doc.clientID,
        });
      });

      list.sort((a, b) => Number(b.isSelf) - Number(a.isSelf));
      setCollaborators(list);
    };

    const connectCollab = async () => {
      let ticket;
      try {
        const ticketRes = await api.post(`/api/rooms/${roomId}/ws-ticket`);
        ticket = ticketRes.data.ticket;
      } catch (err) {
        if (!cancelled) {
          setConnectionStatus(err?.response?.status === 401 ? 'auth-expired' : 'disconnected');
        }
        return;
      }

      if (cancelled) return;

      ydoc = new Y.Doc();
      provider = new WebsocketProvider(WS_BASE_URL, roomId, ydoc, {
        params: { ticket },
        disableBc: true,
        shouldReconnect: (event) => !(event.code >= 4400 && event.code < 4500),
      });

      provider.awareness.setLocalStateField('user', {
        name: user.name,
        color: getSafeColor(user.cursorColor),
        userId: currentUserId,
      });

      const metaMap = ydoc.getMap('meta');
      const handleMetaChange = () => {
        if (cancelled) return;
        const nextLang = metaMap.get('language');
        const nextFile = metaMap.get('fileName');
        const nextTitle = metaMap.get('title');
        if (typeof nextLang === 'string') setLanguage(nextLang);
        if (typeof nextFile === 'string') setFileNameInput(nextFile);
        if (typeof nextTitle === 'string') setTitleInput(nextTitle);
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                ...(typeof nextLang === 'string' ? { language: nextLang } : {}),
                ...(typeof nextFile === 'string' ? { fileName: nextFile } : {}),
                ...(typeof nextTitle === 'string' ? { title: nextTitle } : {}),
              }
            : prev
        );
      };
      metaMap.observe(handleMetaChange);

      const handleAwarenessChange = () => updateCollaborators(ydoc, provider.awareness);
      provider.awareness.on('change', handleAwarenessChange);
      updateCollaborators(ydoc, provider.awareness);

      provider.on('status', ({ status }) => {
        if (cancelled) return;
        if (status === 'connected') {
          transientRetriesRef.current = 0;
          setConnectionStatus(provider.synced ? 'synced' : 'connecting');
        } else if (status === 'connecting') {
          setConnectionStatus('connecting');
        } else if (status === 'disconnected') {
          setConnectionStatus((prev) => (prev === 'auth-expired' ? 'auth-expired' : 'disconnected'));
        }
      });

      provider.on('sync', (isSynced) => {
        if (cancelled) return;
        if (isSynced) {
          setHasInitiallySynced(true);
          setConnectionStatus('synced');
        }
      });

      provider.on('closed', (event) => {
        if (cancelled) return;
        if (event?.code === 4401 || (event?.code >= 4400 && event?.code < 4500)) {
          setConnectionStatus('auth-expired');
        }
      });

      // Because WS tickets are single-use, intercept transient disconnects and fetch a fresh ticket
      // instead of letting y-websocket retry with the already-consumed ticket.
      provider.on('connection-close', (event) => {
        if (cancelled || !event) return;
        if (event.code === 1000 || (event.code >= 4400 && event.code < 4500)) {
          return;
        }

        provider.shouldConnect = false;
        if (transientRetriesRef.current >= MAX_TRANSIENT_RETRIES) {
          setConnectionStatus('disconnected');
          return;
        }

        transientRetriesRef.current += 1;
        setConnectionStatus('connecting');

        retryTimer = setTimeout(async () => {
          if (cancelled) return;
          try {
            const refreshRes = await api.post(`/api/rooms/${roomId}/ws-ticket`);
            if (cancelled) return;
            provider.params = { ticket: refreshRes.data.ticket };
            provider.connect();
          } catch {
            if (!cancelled) {
              setConnectionStatus('disconnected');
            }
          }
        }, 800);
      });

      setCollab({ ydoc, provider });
    };

    connectCollab();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      setCollab(null);
      if (provider) {
        provider.destroy();
      }
      if (ydoc) {
        ydoc.destroy();
      }
    };
  }, [room?.id, roomId, user, currentUserId, reconnectEpoch]);

  // 3. Bind Y.Text to Monaco editor once mounted AND provider has finished initial sync
  useEffect(() => {
    if (!collab || !editorInstance || !hasInitiallySynced) {
      return undefined;
    }

    const model = editorInstance.getModel();
    if (!model) {
      return undefined;
    }

    const binding = new MonacoBinding(
      collab.ydoc.getText('code'),
      model,
      new Set([editorInstance]),
      collab.provider.awareness
    );

    return () => {
      binding.destroy();
    };
  }, [collab, editorInstance, hasInitiallySynced]);

  // Dispose cursor position listener cleanly if editor unmounts
  useEffect(() => {
    return () => {
      cursorListenerRef.current?.dispose();
      cursorListenerRef.current = null;
    };
  }, []);

  const handleEditorMount = useCallback((editor) => {
    setEditorInstance(editor);
    cursorListenerRef.current?.dispose();
    const pos = editor.getPosition();
    if (pos) {
      setCursorPos({ lineNumber: pos.lineNumber, column: pos.column });
    }
    cursorListenerRef.current = editor.onDidChangeCursorPosition((e) => {
      setCursorPos({
        lineNumber: e.position.lineNumber,
        column: e.position.column,
      });
    });
  }, []);

  const handleManualReconnect = () => {
    setReconnectEpoch((prev) => prev + 1);
  };

  const persistMetadata = async (patchPayload) => {
    if (!room) return;
    setSavingMeta(true);
    try {
      const res = await api.patch(`/api/rooms/${roomId}`, patchPayload);
      setRoom(res.data.room);
      setMetaSavedTick(true);
      setTimeout(() => setMetaSavedTick(false), 1500);
    } catch (err) {
      setRoomError(getApiErrorMessage(err, 'Failed to save room settings.'));
      // Revert inputs to last known saved values on error
      setTitleInput(room.title);
      setFileNameInput(room.fileName);
      setLanguage(room.language);
    } finally {
      setSavingMeta(false);
    }
  };

  const handleTitleBlur = () => {
    const trimmed = titleInput.trim();
    if (!trimmed) {
      setTitleInput(room?.title || '');
      return;
    }
    if (trimmed !== room?.title) {
      persistMetadata({ title: trimmed });
    }
  };

  const handleFileNameBlur = () => {
    const trimmed = fileNameInput.trim();
    if (!trimmed) {
      setFileNameInput(room?.fileName || '');
      return;
    }
    if (trimmed !== room?.fileName) {
      persistMetadata({ fileName: trimmed });
    }
  };

  const handleLanguageChange = (nextLanguage) => {
    setLanguage(nextLanguage);
    if (collab?.ydoc) {
      collab.ydoc.getMap('meta').set('language', nextLanguage);
    }
    persistMetadata({ language: nextLanguage });
  };

  // Inject per-client remote cursor & selection CSS dynamically
  const remoteCursorCss = useMemo(() => {
    return collaborators
      .filter((peer) => !peer.isSelf)
      .map((peer) => {
        const color = getSafeColor(peer.color);
        const label = JSON.stringify(String(peer.name || 'Peer').slice(0, 24));
        return `
          .yRemoteSelection-${peer.clientId} {
            background-color: ${color}33;
          }
          .yRemoteSelectionHead-${peer.clientId} {
            border-left: 2px solid ${color};
            border-top: 2px solid ${color};
            border-bottom: 2px solid ${color};
          }
          .yRemoteSelectionHead-${peer.clientId}::after {
            content: ${label};
            position: absolute;
            top: -18px;
            left: -2px;
            background-color: ${color};
            color: #ffffff;
            font-family: var(--font-sans);
            font-size: 11px;
            font-weight: 600;
            line-height: 1.25;
            padding: 1px 6px;
            border-radius: 4px 4px 4px 0;
            white-space: nowrap;
            pointer-events: none;
            z-index: 30;
            box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
          }
        `;
      })
      .join('\n');
  }, [collaborators]);

  if (roomLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-zinc-300">
        <div className="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-5 py-3.5 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
          <span>Loading collaborative editor...</span>
        </div>
      </div>
    );
  }

  if (roomError && !room) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 text-zinc-100">
        <div className="max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 text-center shadow-2xl">
          <AlertCircle className="mx-auto h-8 w-8 text-rose-400" />
          <h1 className="mt-3 text-lg font-semibold">Cannot open room</h1>
          <p className="mt-1.5 text-sm text-zinc-400">{roomError}</p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-cyan-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Dashboard</span>
          </Link>
        </div>
      </div>
    );
  }

  const ownerId = String(room?.owner?._id || room?.owner?.id || room?.owner || '');
  const isOwner = ownerId === currentUserId;
  const langMeta = getLanguageMeta(language);

  const statusMeta = {
    synced: {
      label: 'Synced',
      badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      dot: 'bg-emerald-400',
    },
    connecting: {
      label: 'Connecting',
      badge: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
      dot: 'bg-cyan-400 animate-pulse',
    },
    disconnected: {
      label: 'Disconnected',
      badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      dot: 'bg-amber-400',
    },
    'auth-expired': {
      label: 'Auth expired',
      badge: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
      dot: 'bg-rose-400',
    },
  }[connectionStatus];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {remoteCursorCss && <style>{remoteCursorCss}</style>}

      {/* Top IDE Chrome Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-900/95 px-3 py-2 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
          <Link
            to="/"
            title="Back to Dashboard"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>

          <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
            <input
              type="text"
              aria-label="Room title"
              maxLength={80}
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              onBlur={handleTitleBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-36 truncate rounded border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-semibold text-zinc-100 outline-none transition hover:border-zinc-800 focus:border-cyan-500 focus:bg-zinc-950 sm:w-48"
            />

            <span className="hidden text-zinc-700 sm:inline">/</span>

            <input
              type="text"
              aria-label="File name"
              maxLength={120}
              value={fileNameInput}
              onChange={(e) => setFileNameInput(e.target.value)}
              onBlur={handleFileNameBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-28 truncate rounded border border-zinc-800/80 bg-zinc-950 px-2 py-0.5 font-mono text-xs text-zinc-300 outline-none transition focus:border-cyan-500 sm:w-36"
            />
          </div>

          <select
            aria-label="Editor language"
            value={language}
            onChange={(e) => handleLanguageChange(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-200 outline-none focus:border-cyan-500"
          >
            {SUPPORTED_LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>

          {savingMeta ? (
            <span className="hidden text-[11px] text-zinc-500 md:inline">Saving...</span>
          ) : metaSavedTick ? (
            <span className="hidden items-center gap-1 text-[11px] text-emerald-400 md:inline-flex">
              <Check className="h-3 w-3" />
              Saved
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2.5">
          {/* Active collaborator avatar stack */}
          <div className="hidden items-center -space-x-2 sm:flex" title="Active collaborators">
            {collaborators.slice(0, 6).map((peer) => (
              <div
                key={peer.clientId}
                title={peer.isSelf ? `${peer.name} (You)` : peer.name}
                className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-zinc-900 text-[10px] font-bold text-white shadow-sm"
                style={{ backgroundColor: peer.color }}
              >
                {getInitials(peer.name)}
              </div>
            ))}
            {collaborators.length > 6 && (
              <div className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-zinc-900 bg-zinc-800 text-[10px] font-semibold text-zinc-300">
                +{collaborators.length - 6}
              </div>
            )}
          </div>

          {/* Connection status badge */}
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${statusMeta.badge}`}
          >
            <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
            <span>{statusMeta.label}</span>
          </span>

          {(connectionStatus === 'auth-expired' || connectionStatus === 'disconnected') && (
            <button
              type="button"
              onClick={handleManualReconnect}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>
                {connectionStatus === 'auth-expired'
                  ? 'Session expired — Reconnect'
                  : 'Reconnect'}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowShareModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-cyan-400"
          >
            <Share2 className="h-3.5 w-3.5" />
            <span>Share</span>
          </button>
        </div>
      </header>

      {roomError && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-200"
        >
          <span>{roomError}</span>
          <button
            type="button"
            onClick={() => setRoomError('')}
            className="text-rose-300 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Monaco Workspace */}
      <main className="relative flex-1 overflow-hidden bg-[#1e1e1e]">
        {!hasInitiallySynced && (
          <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900/90 px-3.5 py-1.5 text-xs text-zinc-200 shadow-lg">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
              <span>Synchronizing collaborative state...</span>
            </div>
          </div>
        )}

        <Editor
          height="100%"
          language={language}
          theme="vs-dark"
          onMount={handleEditorMount}
          options={{
            automaticLayout: true,
            readOnly: !hasInitiallySynced,
            fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
            fontSize: 14,
            lineHeight: 22,
            minimap: { enabled: true },
            scrollBeyondLastLine: false,
            tabSize: 2,
            smoothScrolling: true,
            cursorBlinking: 'smooth',
            padding: { top: 12, bottom: 12 },
          }}
        />
      </main>

      {/* IDE Status Footer */}
      <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-zinc-800 bg-zinc-900 px-3 py-1.5 text-[11px] text-zinc-400 sm:px-4">
        <div className="flex min-w-0 items-center gap-3 overflow-x-auto">
          <span className="inline-flex shrink-0 items-center gap-1.5 text-zinc-300">
            <Users className="h-3.5 w-3.5 text-zinc-500" />
            <span>{collaborators.length} online:</span>
          </span>

          <div className="flex items-center gap-2.5">
            {collaborators.map((peer) => (
              <span key={peer.clientId} className="inline-flex shrink-0 items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: peer.color }}
                />
                <span className="text-zinc-300">
                  {peer.name}
                  {peer.isSelf ? ' (you)' : ''}
                </span>
              </span>
            ))}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-4 font-mono">
          <span>
            Ln {cursorPos.lineNumber}, Col {cursorPos.column}
          </span>
          <span className="hidden text-zinc-300 sm:inline">{langMeta.label}</span>
          <span className="inline-flex items-center gap-1 text-zinc-300">
            {connectionStatus === 'synced' ? (
              <Wifi className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <WifiOff className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span>{statusMeta.label}</span>
          </span>
        </div>
      </footer>

      {showShareModal && (
        <ShareModal
          room={room}
          isOwner={isOwner}
          onClose={() => setShowShareModal(false)}
          onRoomUpdated={(updatedRoom) => setRoom(updatedRoom)}
        />
      )}
    </div>
  );
}
