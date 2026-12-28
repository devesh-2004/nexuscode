import {
  AlertCircle,
  ArrowRight,
  Check,
  Clock,
  Copy,
  FileCode2,
  Link2,
  Loader2,
  LogOut,
  Plus,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { getApiErrorMessage } from '../api/client.js';
import BrandLogo from '../components/BrandLogo.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import {
  extractShareToken,
  formatRelativeTime,
  getLanguageMeta,
  SUPPORTED_LANGUAGES,
} from '../utils/roomHelpers.js';

export default function Dashboard() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [rooms, setRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [joinInput, setJoinInput] = useState('');
  const [joinError, setJoinError] = useState('');

  const [copiedId, setCopiedId] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newFileName, setNewFileName] = useState('main.js');
  const [fileNameEdited, setFileNameEdited] = useState(false);
  const [newLanguage, setNewLanguage] = useState('javascript');
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);

  const loadRooms = useCallback(async () => {
    setError('');
    try {
      const res = await api.get('/api/rooms');
      setRooms(res.data.rooms || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load collaborative rooms.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  const handleLanguageChange = (nextLang) => {
    setNewLanguage(nextLang);
    if (!fileNameEdited) {
      const meta = getLanguageMeta(nextLang);
      const base = (newFileName.split('.')[0] || 'main').trim() || 'main';
      setNewFileName(`${base}.${meta.extension}`);
    }
  };

  const openCreateModal = () => {
    setNewTitle('');
    setNewLanguage('javascript');
    setNewFileName('main.js');
    setFileNameEdited(false);
    setCreateError('');
    setShowCreateModal(true);
  };

  const handleCreateRoom = async (e) => {
    e.preventDefault();
    setCreateError('');

    const trimmedTitle = newTitle.trim();
    const trimmedFile = newFileName.trim();
    if (!trimmedTitle) {
      setCreateError('Please enter a room title.');
      return;
    }
    if (!trimmedFile) {
      setCreateError('Please enter a file name.');
      return;
    }

    setCreating(true);
    try {
      const res = await api.post('/api/rooms', {
        title: trimmedTitle,
        fileName: trimmedFile,
        language: newLanguage,
      });
      setShowCreateModal(false);
      navigate(`/room/${res.data.room.id}`);
    } catch (err) {
      setCreateError(getApiErrorMessage(err, 'Could not create collaborative file.'));
    } finally {
      setCreating(false);
    }
  };

  const handleJoinByToken = (e) => {
    e.preventDefault();
    setJoinError('');
    const token = extractShareToken(joinInput);
    if (!token) {
      setJoinError('Paste an invite URL or share token.');
      return;
    }
    navigate(`/join/${encodeURIComponent(token)}`);
  };

  const handleCopyShareUrl = async (room) => {
    try {
      await navigator.clipboard.writeText(room.shareUrl);
      setCopiedId(room.id);
      setTimeout(() => {
        setCopiedId((current) => (current === room.id ? '' : current));
      }, 2000);
    } catch {
      setError('Could not copy invite link to clipboard.');
    }
  };

  const handleDeleteRoom = async (roomId) => {
    setDeletingId(roomId);
    try {
      await api.delete(`/api/rooms/${roomId}`);
      setRooms((prev) => prev.filter((room) => room.id !== roomId));
      setConfirmDeleteId('');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to delete room.'));
    } finally {
      setDeletingId('');
    }
  };

  const currentUserId = String(user?._id || user?.id || '');

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="sticky top-0 z-20 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <BrandLogo />
            <span className="hidden rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-300 sm:inline-flex">
              Workspace
            </span>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs">
              <span
                className="h-2.5 w-2.5 rounded-full ring-2 ring-zinc-950"
                style={{ backgroundColor: user?.cursorColor || '#06b6d4' }}
              />
              <span className="font-medium text-zinc-200">{user?.name}</span>
            </div>

            <button
              type="button"
              onClick={logout}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="mb-8 flex flex-col justify-between gap-4 border-b border-zinc-800/80 pb-6 lg:flex-row lg:items-end">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
              Collaborative Files
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              Create a real-time coding session or join a teammate via invite link.
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <form onSubmit={handleJoinByToken} className="flex items-center gap-2">
              <div className="relative">
                <Link2 className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={joinInput}
                  onChange={(e) => {
                    setJoinInput(e.target.value);
                    if (joinError) setJoinError('');
                  }}
                  placeholder="Paste share link or token..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-cyan-500 sm:w-64"
                />
              </div>
              <button
                type="submit"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/90 px-3.5 py-2 text-xs font-medium text-zinc-100 transition hover:border-zinc-600 hover:bg-zinc-800"
              >
                <span>Join</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </form>

            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-cyan-400"
            >
              <Plus className="h-4 w-4" />
              <span>New Collaborative File</span>
            </button>
          </div>
        </div>

        {(joinError || error) && (
          <div
            role="alert"
            className="mb-6 flex items-center gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{joinError || error}</span>
          </div>
        )}

        {loading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((item) => (
              <div
                key={item}
                className="h-44 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/60 p-5"
              />
            ))}
          </div>
        ) : rooms.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-6 py-16 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-cyan-400">
              <FileCode2 className="h-6 w-6" />
            </div>
            <h2 className="text-base font-medium text-zinc-200">No collaborative files yet</h2>
            <p className="mt-1 max-w-sm text-sm text-zinc-400">
              Start a new file and share its invite link to code together with live cursors.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-cyan-400"
            >
              <Plus className="h-4 w-4" />
              <span>Create First File</span>
            </button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {rooms.map((room) => {
              const langMeta = getLanguageMeta(room.language);
              const ownerId = String(room.owner?._id || room.owner?.id || room.owner || '');
              const isOwner = ownerId === currentUserId;
              const isCopied = copiedId === room.id;
              const isConfirmingDelete = confirmDeleteId === room.id;

              return (
                <div
                  key={room.id}
                  className="group flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/75 p-5 transition hover:border-zinc-700 hover:bg-zinc-900"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="truncate text-base font-semibold text-zinc-100">
                          {room.title}
                        </h3>
                        <p className="mt-1 truncate font-mono text-xs text-zinc-400">
                          {room.fileName}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${langMeta.badgeClass}`}
                      >
                        {langMeta.label}
                      </span>
                    </div>

                    {room.content ? (
                      <pre className="mt-3.5 line-clamp-2 overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-950/80 px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-400">
                        {room.content}
                      </pre>
                    ) : (
                      <div className="mt-3.5 rounded-lg border border-zinc-800/60 bg-zinc-950/40 px-3 py-2 font-mono text-[11px] italic text-zinc-600">
                        Empty file — ready to code
                      </div>
                    )}
                  </div>

                  <div className="mt-4 pt-3 border-t border-zinc-800/80">
                    <div className="mb-3 flex items-center justify-between text-xs text-zinc-400">
                      <div className="flex items-center gap-2">
                        <Users className="h-3.5 w-3.5 text-zinc-500" />
                        <span>
                          {room.memberCount} {room.memberCount === 1 ? 'member' : 'members'}
                        </span>
                        <div className="flex -space-x-1">
                          {(room.members || []).slice(0, 4).map((member, idx) => {
                            const memberUser = member.user;
                            const color =
                              typeof memberUser === 'object' ? memberUser.cursorColor : '#06b6d4';
                            const key =
                              typeof memberUser === 'object'
                                ? memberUser.id || memberUser._id
                                : `${room.id}-m-${idx}`;
                            return (
                              <span
                                key={key}
                                className="h-2.5 w-2.5 rounded-full ring-2 ring-zinc-900"
                                style={{ backgroundColor: color || '#06b6d4' }}
                              />
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 text-zinc-500">
                        <Clock className="h-3 w-3" />
                        <span>{formatRelativeTime(room.updatedAt)}</span>
                      </div>
                    </div>

                    {isConfirmingDelete ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5">
                        <span className="text-xs font-medium text-rose-200">Delete file?</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId('')}
                            className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === room.id}
                            onClick={() => handleDeleteRoom(room.id)}
                            className="rounded bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
                          >
                            {deletingId === room.id ? 'Deleting...' : 'Confirm'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopyShareUrl(room)}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
                        >
                          {isCopied ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                              <span className="text-emerald-300">Copied!</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy Link</span>
                            </>
                          )}
                        </button>

                        <Link
                          to={`/room/${room.id}`}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-cyan-400"
                        >
                          <span>Open</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Link>

                        {isOwner && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(room.id)}
                            title="Delete file"
                            aria-label={`Delete ${room.title}`}
                            className="inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-room-heading"
        >
          <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl">
            <div className="mb-5 flex items-center justify-between">
              <h2 id="create-room-heading" className="text-lg font-semibold text-zinc-100">
                New Collaborative File
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {createError && (
              <div
                role="alert"
                className="mb-4 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{createError}</span>
              </div>
            )}

            <form onSubmit={handleCreateRoom} className="space-y-4">
              <div>
                <label
                  htmlFor="new-room-title"
                  className="mb-1.5 block text-xs font-medium text-zinc-300"
                >
                  Room Title
                </label>
                <input
                  id="new-room-title"
                  type="text"
                  maxLength={80}
                  autoFocus
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="API Rate Limiter Pair Session"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-cyan-500"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="new-room-file"
                    className="mb-1.5 block text-xs font-medium text-zinc-300"
                  >
                    File Name
                  </label>
                  <input
                    id="new-room-file"
                    type="text"
                    maxLength={120}
                    value={newFileName}
                    onChange={(e) => {
                      setNewFileName(e.target.value);
                      setFileNameEdited(true);
                    }}
                    placeholder="main.js"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-cyan-500"
                    required
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-room-lang"
                    className="mb-1.5 block text-xs font-medium text-zinc-300"
                  >
                    Language
                  </label>
                  <select
                    id="new-room-lang"
                    value={newLanguage}
                    onChange={(e) => handleLanguageChange(e.target.value)}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-cyan-500"
                  >
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang.value} value={lang.value}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-cyan-400 disabled:opacity-60"
                >
                  {creating ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Creating...</span>
                    </>
                  ) : (
                    <span>Create &amp; Open</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
