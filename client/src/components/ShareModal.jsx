import { Check, Copy, Link2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { useState } from 'react';
import api, { getApiErrorMessage } from '../api/client.js';

export default function ShareModal({ room, isOwner, onClose, onRoomUpdated }) {
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState('');

  if (!room) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(room.shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Failed to copy link to clipboard.');
    }
  };

  const handleRegenerate = async () => {
    setError('');
    setRegenerating(true);
    try {
      const res = await api.post(`/api/rooms/${room.id}/regenerate-link`);
      onRoomUpdated(res.data.room);
      setCopied(false);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to regenerate invite link.'));
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
              <Link2 className="h-4 w-4" />
            </div>
            <div>
              <h2 id="share-modal-title" className="text-base font-semibold text-zinc-100">
                Share Collaborative File
              </h2>
              <p className="text-xs text-zinc-400">
                Authenticated teammates with this link can join and edit live.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            aria-label="Close share modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4">
          <label
            htmlFor="share-link-input"
            className="mb-1.5 block text-xs font-medium text-zinc-300"
          >
            Invite URL
          </label>
          <div className="flex items-center gap-2">
            <input
              id="share-link-input"
              type="text"
              readOnly
              value={room.shareUrl || ''}
              onFocus={(e) => e.target.select()}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-cyan-500"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-cyan-400"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Link</span>
                </>
              )}
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        {isOwner && (
          <div className="mt-5 flex items-center justify-between gap-4 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3.5 py-3">
            <div className="flex items-start gap-2.5 text-xs text-zinc-400">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>Regenerating invalidates the previous invite link for new visitors.</span>
            </div>
            <button
              type="button"
              disabled={regenerating}
              onClick={handleRegenerate}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-700 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} />
              <span>{regenerating ? 'Rotating...' : 'Regenerate'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
